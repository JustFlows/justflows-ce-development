import nodemailer from "nodemailer";
import { createHash, randomUUID } from "node:crypto";
import { getControlDb, getDb } from "../database/db.js";
import { sqlTimestamp } from "../database/sql-time.js";
import { getGeneralSettings } from "../settings/general-settings.js";
import {
  buildTransportOptions,
  DEFAULT_MAIL_CONFIG,
  formatFromHeader,
  isMailTransport,
  isSmtpSecure,
  wrapMailHtml,
  type MailConfig,
  type MailTransport,
  type SmtpSecure,
} from "./mail-config.js";
import { getSiteId, getSiteSetting, parseSettingValue, setSiteSetting, settingsKeyColumn } from "../settings/site-settings.js";
import { decryptSecret, encryptSecret } from "../security/secret-box.js";
import { getRegisteredMailTransport, listRegisteredMailTransports } from "./mail-transports.js";
import { isMessageId, type InboundThreadFields } from "./inbound-route.js";
import { sanitizeHtmlBlock, sanitizePlainText } from "@justflows/blocks";
import { currentRequestId } from "../runtime/diagnostics.js";
import type { EmailDeliveryContext, EmailDeliveryEvent, EmailSender } from "@justflows/sdk";

let activeDeliveries = 0;
const recentDeliveries: number[] = [];

async function withDeliverySlot<T>(config: MailConfig, send: () => Promise<T>): Promise<T> {
  const cutoff = Date.now() - 60_000;
  while (recentDeliveries.length && recentDeliveries[0]! < cutoff) recentDeliveries.shift();
  if (recentDeliveries.length >= config.rateLimitPerMinute)
    throw new Error("Mail rate limit temporarily exceeded");
  if (activeDeliveries >= config.concurrency)
    throw new Error("Mail concurrency limit temporarily exceeded");
  activeDeliveries++;
  recentDeliveries.push(Date.now());
  try {
    return await send();
  } finally {
    activeDeliveries--;
  }
}

export type { MailConfig, MailTransport, SmtpSecure };

export interface PublicMailSettings {
  transport: MailTransport;
  fromName: string;
  fromAddress: string;
  replyTo: string;
  envelopeSender: string;
  smtpHost: string;
  smtpPort: number;
  smtpSecure: SmtpSecure;
  smtpUser: string;
  smtpPassSet: boolean;
  imapEnabled: boolean;
  imapHost: string;
  imapPort: number;
  imapSecure: SmtpSecure;
  imapUser: string;
  imapPassSet: boolean;
  imapMailbox: string;
  rateLimitPerMinute: number;
  concurrency: number;
  transports: Array<{ id: string; label: string }>;
}

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html?: string;
  replyTo?: string;
  /** Template-only identity overrides, validated by the template service. */
  fromName?: string;
  disableReplyTo?: boolean;
  /** Stable identity attached by sendTemplateMail; callers should not forge these fields. */
  templateKey?: string;
  templateVersion?: number;
  locale?: string;
  type?: string;
  transactional?: boolean;
  /** Internal retry counter; callers should omit it. */
  retryAttempt?: number;
  /** Files sent with the message. Checked by the caller (see `checkMailAttachments`); never written to the delivery log. */
  attachments?: MailAttachment[];
  /** List headers such as `List-Unsubscribe`. Checked by the caller (see `checkMailHeaders`). */
  headers?: Record<string, string>;
}

export type MailAttachment = { filename: string; content: Buffer; contentType: string };

/**
 * Headers a plugin may set, with their canonical spelling. Everything else
 * (From, To, Subject, Reply-To, routing headers) stays under host control.
 */
const ALLOWED_HEADERS = new Map([
  ["list-unsubscribe", "List-Unsubscribe"],
  ["list-unsubscribe-post", "List-Unsubscribe-Post"],
  ["list-id", "List-Id"],
  ["message-id", "Message-ID"],
  ["in-reply-to", "In-Reply-To"],
  ["references", "References"],
]);

/**
 * List and thread headers from an untrusted caller (a plugin), checked and
 * spelled the standard way. `List-Unsubscribe` holds `<https:…>` or
 * `<mailto:…>` links. `List-Unsubscribe-Post` must be RFC 8058 one-click and
 * needs an https link. `Message-ID` and `In-Reply-To` hold one `<id@domain>`
 * message id, `References` up to 20.
 * Throws when a header is not allowed or a value is unsafe.
 */
export function checkMailHeaders(raw: unknown): Record<string, string> | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "object" || Array.isArray(raw)) throw new Error("headers must be an object");
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(raw as Record<string, unknown>)) {
    const canonical = ALLOWED_HEADERS.get(name.trim().toLowerCase());
    if (!canonical) throw new Error(`Header ${name.slice(0, 60)} is not allowed`);
    if (typeof value !== "string" || !value.trim()) throw new Error(`Header ${canonical} needs a value`);
    if (/[\r\n\0]/.test(value) || value.length > 1_000) throw new Error(`Header ${canonical} has an unsafe value`);
    out[canonical] = value.trim();
  }
  const links = out["List-Unsubscribe"];
  if (links !== undefined) {
    const parts = links.split(",").map((part) => part.trim());
    const valid = parts.every((part) => /^<(?:https:\/\/[^\s<>]+|mailto:[^\s<>]+)>$/i.test(part));
    if (!valid) throw new Error("List-Unsubscribe takes <https:…> or <mailto:…> links");
  }
  const post = out["List-Unsubscribe-Post"];
  if (post !== undefined) {
    if (post !== "List-Unsubscribe=One-Click") throw new Error("List-Unsubscribe-Post must be List-Unsubscribe=One-Click");
    if (!links || !/<https:\/\//i.test(links)) throw new Error("List-Unsubscribe-Post needs an https List-Unsubscribe link");
  }
  if (out["List-Id"] !== undefined && out["List-Id"].length > 255) throw new Error("List-Id is too long");
  /** Thread headers hold message ids only, so a reply threads in the recipient's mail app. */
  for (const name of ["Message-ID", "In-Reply-To"] as const) {
    if (out[name] !== undefined && !isMessageId(out[name])) throw new Error(`${name} takes one <id@domain> message id`);
  }
  const references = out["References"];
  if (references !== undefined) {
    const ids = references.split(/\s+/).filter(Boolean);
    if (ids.length === 0 || ids.length > 20 || !ids.every(isMessageId)) throw new Error("References takes up to 20 <id@domain> message ids");
    out["References"] = ids.join(" ");
  }
  return Object.keys(out).length ? out : undefined;
}

/** A message that offers List-Unsubscribe is bulk mail, so the site's suppression list applies. */
export function isBulkMail(headers: Record<string, string> | undefined): boolean {
  return Boolean(headers?.["List-Unsubscribe"]);
}

const ATTACHMENT_TYPES = new Set(["application/pdf", "image/png", "image/jpeg", "text/csv", "text/plain", "text/calendar"]);
const MAX_ATTACHMENTS = 5;
const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
const MAX_ATTACHMENTS_BYTES = 15 * 1024 * 1024;

/**
 * Attachments from an untrusted caller (a plugin), cleaned: allowed types,
 * size limits, and a plain file name. Throws when they break a limit.
 */
export function checkMailAttachments(raw: unknown): MailAttachment[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) throw new Error("attachments must be a list");
  if (raw.length > MAX_ATTACHMENTS) throw new Error(`At most ${MAX_ATTACHMENTS} attachments per email`);
  let total = 0;
  const out = raw.map((item: unknown) => {
    const record = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
    const content = record["content"];
    const contentType = typeof record["contentType"] === "string" ? record["contentType"].toLowerCase().split(";")[0]!.trim() : "";
    if (!Buffer.isBuffer(content) || content.length === 0) throw new Error("An attachment has no content");
    if (!ATTACHMENT_TYPES.has(contentType)) throw new Error(`Attachment type ${contentType || "(none)"} is not allowed`);
    if (content.length > MAX_ATTACHMENT_BYTES) throw new Error("An attachment is larger than 10 MB");
    total += content.length;
    const name = typeof record["filename"] === "string" ? record["filename"] : "";
    const filename = name.replace(/[\\/\u0000-\u001f"<>:|?*]+/g, "_").trim().slice(0, 120) || "attachment";
    return { filename, content, contentType };
  });
  if (total > MAX_ATTACHMENTS_BYTES) throw new Error("Attachments are larger than 15 MB together");
  return out;
}

export type MailResult =
  | { ok: true; response: string; messageId?: string; logId?: string }
  | { ok: false; error: string; logId?: string };

function asString(value: unknown, fallback: string): string {
  return typeof value === "string" ? value : fallback;
}

function asInt(value: unknown, fallback: number): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() && Number.isFinite(Number(value))) {
    return Number(value);
  }
  return fallback;
}

async function siteName(): Promise<string> {
  try {
    const siteId = await getSiteId();
    if (!siteId) return "Justflows";
    const db = await getDb();
    const rows = await db.query<{ name: string }>(
      "SELECT name FROM sites WHERE id = ? LIMIT 1",
      [siteId],
    );
    return rows[0]?.name?.trim() || "Justflows";
  } catch {
    return "Justflows";
  }
}

function envFallback(): Partial<MailConfig> {
  const out: Partial<MailConfig> = {};
  const transport = process.env.MAIL_TRANSPORT;
  if (transport && isMailTransport(transport)) out.transport = transport;
  if (process.env.SMTP_HOST) out.smtpHost = process.env.SMTP_HOST;
  if (process.env.SMTP_PORT && Number.isFinite(Number(process.env.SMTP_PORT))) {
    out.smtpPort = Number(process.env.SMTP_PORT);
  }
  const secure = process.env.SMTP_SECURE;
  if (secure && isSmtpSecure(secure)) out.smtpSecure = secure;
  if (process.env.SMTP_USER) out.smtpUser = process.env.SMTP_USER;
  if (process.env.SMTP_PASS) out.smtpPass = process.env.SMTP_PASS;
  return out;
}

interface ResolvedMailConfig {
  config: MailConfig;
  /** The password came from the installation environment, not this site's record. */
  passwordFromEnv: boolean;
  /** Mail goes to the operator-configured relay (SMTP_HOST / SMTP_PORT). */
  usesInstallationRelay: boolean;
  /** A sub-site sending through the installation root site's mail settings. */
  viaPlatform?: boolean;
}

/** What a site may do with its own outgoing mail settings. */
export interface SiteMailScope {
  /** The installation root site (or a single-site install) keeps every transport. */
  root: boolean;
  /** The plan allows this sub-site its own SMTP or plugin transport (`feature.ownMail`). */
  ownAllowed: boolean;
  rootId: string | null;
}

/** API alias for a sub-site's stored "sendmail": send through the platform's mail settings. */
export const PLATFORM_MAIL_TRANSPORT = "platform";

export async function siteMailScope(siteId: string): Promise<SiteMailScope> {
  const { installationRootSiteId } = await import("../tenancy/registry.js");
  const rootId = await installationRootSiteId().catch(() => null);
  if (!rootId || rootId === siteId) return { root: true, ownAllowed: true, rootId };
  const { checkQuota } = await import("../tenancy/quotas.js");
  const ownAllowed = await checkQuota("feature.ownMail", siteId, { delta: 0 })
    .then((decision) => decision.ok)
    .catch(() => false);
  return { root: false, ownAllowed, rootId };
}

/**
 * SMTP_USER / SMTP_PASS belong to the installation's mail relay. They are only
 * ever paired with that relay (SMTP_HOST / SMTP_PORT): a site that points mail
 * at any other server must bring its own credentials, so installation secrets
 * are never offered to a destination a site administrator chose.
 */
async function resolveMailConfig(siteId?: string | null): Promise<ResolvedMailConfig> {
  const id = siteId ?? (await getSiteId());
  const stored = id ? await getSiteSetting<Partial<MailConfig>>(id, "mail") : null;
  return resolveStoredMailConfig(stored);
}

function resolveStoredMailConfig(stored: Partial<MailConfig> | null): ResolvedMailConfig {
  const env = envFallback();
  const raw = stored && typeof stored === "object" ? stored : {};

  const transportRaw = asString(raw.transport ?? env.transport, DEFAULT_MAIL_CONFIG.transport);
  const secureRaw = asString(raw.smtpSecure ?? env.smtpSecure, DEFAULT_MAIL_CONFIG.smtpSecure);
  const smtpHost = asString(raw.smtpHost ?? env.smtpHost, DEFAULT_MAIL_CONFIG.smtpHost);
  const smtpPort = asInt(raw.smtpPort ?? env.smtpPort, DEFAULT_MAIL_CONFIG.smtpPort);
  const envHost = asString(env.smtpHost, DEFAULT_MAIL_CONFIG.smtpHost);
  const envPort = asInt(env.smtpPort, DEFAULT_MAIL_CONFIG.smtpPort);
  const envUser = asString(env.smtpUser, DEFAULT_MAIL_CONFIG.smtpUser);
  const storedUser = typeof raw.smtpUser === "string" ? raw.smtpUser : undefined;
  const isEnvRelay =
    smtpHost.trim().toLowerCase() === envHost.trim().toLowerCase() &&
    smtpPort === envPort &&
    (env.smtpSecure === undefined || secureRaw === env.smtpSecure) &&
    (storedUser === undefined || storedUser === "" || storedUser === envUser);
  const passwordFromEnv = !raw.smtpPass && isEnvRelay && Boolean(env.smtpPass);

  const config: MailConfig = {
    transport: isMailTransport(transportRaw) ? transportRaw : DEFAULT_MAIL_CONFIG.transport,
    fromName: asString(raw.fromName, DEFAULT_MAIL_CONFIG.fromName),
    fromAddress: asString(raw.fromAddress, DEFAULT_MAIL_CONFIG.fromAddress),
    replyTo: asString(raw.replyTo, DEFAULT_MAIL_CONFIG.replyTo),
    envelopeSender: asString(raw.envelopeSender, DEFAULT_MAIL_CONFIG.envelopeSender),
    smtpHost,
    smtpPort,
    smtpSecure: isSmtpSecure(secureRaw) ? secureRaw : DEFAULT_MAIL_CONFIG.smtpSecure,
    smtpUser: storedUser || (isEnvRelay ? envUser : DEFAULT_MAIL_CONFIG.smtpUser),
    // Stored encrypted since 0.1.2; decryptSecret passes plaintext through so
    // configs written by an older release keep working until the next save.
    smtpPass: raw.smtpPass
      ? decryptSecret(raw.smtpPass)
      : passwordFromEnv
        ? asString(env.smtpPass, DEFAULT_MAIL_CONFIG.smtpPass)
        : DEFAULT_MAIL_CONFIG.smtpPass,
    imapEnabled: raw.imapEnabled === true,
    imapHost: asString(raw.imapHost, ""),
    imapPort: Math.max(1, asInt(raw.imapPort, DEFAULT_MAIL_CONFIG.imapPort ?? 993)),
    imapSecure: isSmtpSecure(asString(raw.imapSecure, "ssl")) ? (asString(raw.imapSecure, "ssl") as MailConfig["imapSecure"]) : "ssl",
    imapUser: asString(raw.imapUser, ""),
    imapPass: raw.imapPass ? decryptSecret(raw.imapPass) : "",
    imapMailbox: asString(raw.imapMailbox, "INBOX"),
    rateLimitPerMinute: Math.max(
      1,
      asInt(raw.rateLimitPerMinute, DEFAULT_MAIL_CONFIG.rateLimitPerMinute),
    ),
    concurrency: Math.max(1, asInt(raw.concurrency, DEFAULT_MAIL_CONFIG.concurrency)),
  };
  return { config, passwordFromEnv, usesInstallationRelay: isEnvRelay };
}

async function readRootSetting<T>(rootId: string, key: string): Promise<T | null> {
  const db = await getControlDb();
  const rows = await db.query<{ value: unknown }>(
    `SELECT value FROM site_settings WHERE site_id = ? AND ${settingsKeyColumn()} = ? LIMIT 1`,
    [rootId, key],
  );
  return parseSettingValue<T>(rows.length > 0, rows[0]?.value);
}

/**
 * The settings a send uses. A sub-site never uses the host's sendmail: unless
 * its plan allows its own SMTP or plugin transport and one is chosen, it sends
 * through the root site's transport and sender address, under its own name,
 * with replies going to its own address.
 */
export async function deliveryMailConfig(siteId: string): Promise<ResolvedMailConfig> {
  const own = await resolveMailConfig(siteId);
  const scope = await siteMailScope(siteId);
  if (scope.root || (scope.ownAllowed && own.config.transport !== "sendmail")) return own;
  if (!scope.rootId) throw new Error("No platform mail settings found");
  const rootId = scope.rootId;
  const [rootStored, rootAdminEmail] = await Promise.all([
    readRootSetting<Partial<MailConfig>>(rootId, "mail"),
    readRootSetting<string>(rootId, "admin_email"),
  ]);
  const platform = resolveStoredMailConfig(rootStored);
  const general = await getGeneralSettings(siteId);
  const inbox = platform.config.imapEnabled === true && Boolean(platform.config.imapHost?.trim()) && Boolean(platform.config.imapUser?.trim());
  return {
    ...platform,
    viaPlatform: true,
    config: {
      ...platform.config,
      fromName: own.config.fromName,
      fromAddress: platform.config.fromAddress.trim() || (typeof rootAdminEmail === "string" ? rootAdminEmail.trim() : ""),
      replyTo: inbox
        ? platform.config.replyTo || platform.config.fromAddress || own.config.replyTo || general.adminEmail
        : own.config.replyTo || general.adminEmail,
    },
  };
}

const SITE_SMTP_PORTS = new Set([25, 465, 587, 2525]);

/**
 * Transport options for this send. The installation site and the operator's
 * own relay are trusted as configured. Any other site's SMTP server is a
 * destination a site administrator chose, so it must be a public address on a
 * standard SMTP port, and the connection is pinned to the address that was
 * checked (TLS still verifies the configured hostname).
 */
async function transportOptionsFor(siteId: string, resolved: ResolvedMailConfig): Promise<Record<string, unknown>> {
  const options = buildTransportOptions(resolved.config);
  if (resolved.config.transport !== "smtp" || resolved.usesInstallationRelay || resolved.viaPlatform) return options;
  const { isInstallationRootSite } = await import("../tenancy/registry.js");
  if (await isInstallationRootSite(siteId)) return options;
  const host = String(options.host);
  if (!SITE_SMTP_PORTS.has(Number(options.port))) {
    throw new Error("SMTP port must be 25, 465, 587 or 2525");
  }
  const { lookup } = await import("node:dns/promises");
  const { isIP } = await import("node:net");
  const { isBlockedWebhookAddress, isLocalHostName } = await import("../security/webhook-url.js");
  if (isLocalHostName(host)) throw new Error("Private SMTP servers are not allowed");
  const answers = isIP(host) ? [{ address: host }] : await lookup(host, { all: true, verbatim: true });
  if (answers.length === 0 || answers.some(({ address }) => isBlockedWebhookAddress(address))) {
    throw new Error("Private SMTP servers are not allowed");
  }
  return isIP(host) ? options : { ...options, host: answers[0]!.address, tls: { servername: host } };
}

export async function getMailConfig(siteId?: string | null): Promise<MailConfig> {
  return (await resolveMailConfig(siteId)).config;
}

/** `scope` given for a sub-site: sendmail is shown as platform mail, and only offered as that. */
export function toPublicMailSettings(config: MailConfig, scope?: SiteMailScope): PublicMailSettings {
  const subSite = scope !== undefined && !scope.root;
  return {
    transport: subSite && config.transport === "sendmail" ? (PLATFORM_MAIL_TRANSPORT as MailTransport) : config.transport,
    fromName: config.fromName,
    fromAddress: config.fromAddress,
    replyTo: config.replyTo,
    envelopeSender: config.envelopeSender,
    smtpHost: config.smtpHost,
    smtpPort: config.smtpPort,
    smtpSecure: config.smtpSecure,
    smtpUser: config.smtpUser,
    smtpPassSet: Boolean(config.smtpPass),
    imapEnabled: config.imapEnabled === true,
    imapHost: config.imapHost ?? "",
    imapPort: config.imapPort ?? 993,
    imapSecure: config.imapSecure ?? "ssl",
    imapUser: config.imapUser ?? "",
    imapPassSet: Boolean(config.imapPass),
    imapMailbox: config.imapMailbox || "INBOX",
    rateLimitPerMinute: config.rateLimitPerMinute,
    concurrency: config.concurrency,
    transports: [
      subSite ? { id: PLATFORM_MAIL_TRANSPORT, label: "Platform mail" } : { id: "sendmail", label: "Sendmail (local)" },
      { id: "smtp", label: "SMTP" },
      ...listRegisteredMailTransports(),
    ],
  };
}

export async function saveMailConfig(
  siteId: string,
  patch: Partial<MailConfig> & { smtpPass?: string },
): Promise<void> {
  const { config: current, passwordFromEnv } = await resolveMailConfig(siteId);
  const next: MailConfig = { ...current, ...patch };
  // A blank password keeps the site's own saved password, but only while the
  // server and account stay the same. Changing where mail goes (or as whom)
  // requires entering the password again, and an installation password is
  // never copied into a site's record.
  const sameAccount =
    next.transport === current.transport &&
    next.smtpHost.trim().toLowerCase() === current.smtpHost.trim().toLowerCase() &&
    next.smtpPort === current.smtpPort &&
    next.smtpUser.trim() === current.smtpUser.trim();
  const keepPassword = (patch.smtpPass === undefined || patch.smtpPass === "") && sameAccount;
  next.smtpPass = keepPassword ? (passwordFromEnv ? "" : current.smtpPass) : (patch.smtpPass ?? "");
  const sameImap =
    (next.imapHost ?? "").trim().toLowerCase() === (current.imapHost ?? "").trim().toLowerCase() &&
    (next.imapPort ?? 993) === (current.imapPort ?? 993) &&
    (next.imapUser ?? "").trim() === (current.imapUser ?? "").trim();
  const keepImap = (patch.imapPass === undefined || patch.imapPass === "") && sameImap;
  next.imapPass = keepImap ? (current.imapPass ?? "") : (patch.imapPass ?? "");
  if (next.imapMailbox && !/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,79}$/.test(next.imapMailbox)) next.imapMailbox = "INBOX";
  // Keep an inherited relay account inherited rather than pinning it here.
  if (passwordFromEnv && keepPassword && next.smtpUser === current.smtpUser) next.smtpUser = "";
  await setSiteSetting(siteId, "mail", {
    ...next,
    smtpPass: next.smtpPass ? encryptSecret(next.smtpPass) : "",
    imapPass: next.imapPass ? encryptSecret(next.imapPass) : "",
  });
}

async function fromHeader(config: MailConfig, nameOverride?: string): Promise<string | null> {
  const general = await getGeneralSettings();
  const address = config.fromAddress.trim() || general.adminEmail;
  if (!address) return null;
  const name = nameOverride?.trim() || config.fromName.trim() || (await siteName());
  return formatFromHeader(name, address);
}

function recipientHash(email: string): string {
  return createHash("sha256").update(email.trim().toLowerCase()).digest("hex");
}

function maskRecipient(email: string): string {
  const [local = "", domain = ""] = email.split("@");
  return `${local.slice(0, 1)}***@${domain}`;
}

function redactMailDetail(value: string, config?: MailConfig): string {
  let safe = value.replace(/\r|\n/g, " ");
  for (const secret of [config?.smtpPass, config?.smtpUser]) {
    if (secret && secret.length >= 3) safe = safe.replaceAll(secret, "[redacted]");
  }
  return safe.slice(0, 4_000);
}

async function createDeliveryLog(
  siteId: string,
  message: MailMessage,
  transport: string,
): Promise<string | undefined> {
  try {
    const id = randomUUID();
    const now = sqlTimestamp();
    await (
      await getDb()
    ).run(
      `INSERT INTO email_deliveries (id, site_id, message_type, recipient_masked, recipient_hash, recipient_encrypted, message_encrypted, subject, status, transport, attempts, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        siteId,
        message.type ?? "transactional",
        maskRecipient(message.to),
        recipientHash(message.to),
        encryptSecret(message.to.trim()),
        // Attachments stay out of the log: only their names, types, and sizes are kept.
        encryptSecret(JSON.stringify({
          ...message,
          attachments: message.attachments?.map((item) => ({ filename: item.filename, contentType: item.contentType, size: item.content.length })),
        })),
        message.subject,
        "queued",
        transport,
        0,
        now,
        now,
      ],
    );
    return id;
  } catch {
    return undefined;
  }
}

async function updateDeliveryLog(
  id: string | undefined,
  status: string,
  detail: { response?: string; error?: string; nextAttemptAt?: string } = {},
): Promise<void> {
  if (!id) return;
  try {
    const now = sqlTimestamp();
    await (
      await getDb()
    ).run(
      `UPDATE email_deliveries SET status = ?, attempts = attempts + 1, provider_response = ?, error_detail = ?, updated_at = ?, sent_at = ?, next_attempt_at = ? WHERE id = ?`,
      [
        status,
        detail.response ?? null,
        detail.error ?? null,
        now,
        status === "sent" ? now : null,
        detail.nextAttemptAt ?? null,
        id,
      ],
    );
  } catch {
    /* Logging must never turn a successful delivery into a failure. */
  }
}

async function isSuppressed(siteId: string, message: MailMessage): Promise<boolean> {
  if (message.transactional !== false) return false;
  const rows = await (
    await getDb()
  ).query<{ id: string }>(
    `SELECT id FROM email_suppressions WHERE site_id = ? AND email_hash = ? AND (message_type = ? OR message_type = '*') LIMIT 1`,
    [siteId, recipientHash(message.to), message.type ?? "non-transactional"],
  );
  return rows.length > 0;
}

function validateFilteredHeader(value: string | undefined, label: string, max = 500): void {
  if (value === undefined) return;
  if (!value.trim() || value.length > max || /[\r\n\0]/.test(value)) {
    throw new Error(`Email ${label} filter returned an invalid value`);
  }
}

async function mailHooks() {
  try {
    return (await import("../plugins/plugin-runtime.js")).getRuntimeHooks();
  } catch {
    return null;
  }
}

/** Accept one inbound message and tell plugins that listen for `email.received`. */
/**
 * Thread headers go through nodemailer's own options, so it does not also
 * write a Message-ID of its own. List headers stay plain headers.
 */
function outgoingHeaders(headers: Record<string, string> | undefined): { headers?: Record<string, string>; messageId?: string; inReplyTo?: string; references?: string } {
  if (!headers) return {};
  const { "Message-ID": messageId, "In-Reply-To": inReplyTo, References: references, ...rest } = headers;
  return {
    ...(Object.keys(rest).length ? { headers: rest } : {}),
    ...(messageId ? { messageId } : {}),
    ...(inReplyTo ? { inReplyTo } : {}),
    ...(references ? { references } : {}),
  };
}

export async function acceptInboundMessage(message: {
  from: string;
  to: string;
  subject: string;
  text: string;
  siteId?: string;
} & InboundThreadFields): Promise<void> {
  const hooks = await mailHooks();
  if (!hooks) return;
  const { getSiteId } = await import("../settings/site-settings.js");
  const { getTenantContext } = await import("../tenancy/context.js");
  const siteId = message.siteId || getTenantContext()?.siteId || (await getSiteId()) || "";
  const { siteId: _site, from, to, subject, text, ...thread } = message;
  await hooks.dispatchAction("email.received", { from, to, subject, text, ...thread }, {
    siteId,
    source: "http",
  });
}

async function dispatchMailAction(
  hook: "email.queued" | "email.sent" | "email.failed",
  event: EmailDeliveryEvent,
  siteId: string,
): Promise<void> {
  const hooks = await mailHooks();
  if (!hooks) return;
  await hooks.dispatchAction(hook, event, {
    siteId,
    requestId: event.correlationId,
    source: "system",
  });
}

export async function sendMail(message: MailMessage): Promise<MailResult> {
  const to = message.to.trim();
  if (!to || !to.includes("@")) {
    return { ok: false, error: "No recipient address" };
  }

  let logId: string | undefined;
  let config: MailConfig | undefined;
  let siteId: string | null = null;
  let deliveryContext: EmailDeliveryContext | null = null;
  const attempt = (message.retryAttempt ?? 0) + 1;
  try {
    siteId = await getSiteId();
    if (!siteId) return { ok: false, error: "No site found" };
    const active = await (await getControlDb()).query<{ id: string }>(
      "SELECT s.id FROM sites s JOIN tenants t ON t.id = s.tenant_id WHERE s.id = ? AND s.status = 'active' AND t.status = 'active' LIMIT 1", [siteId],
    );
    if (!active[0]) return { ok: false, error: "The workspace is inactive" };
    if (await isSuppressed(siteId, message))
      return { ok: false, error: "Recipient is suppressed for this email type" };
    const resolved = await deliveryMailConfig(siteId);
    config = resolved.config;
    const from = await fromHeader(config, message.fromName);
    if (!from) {
      const error = "Set an administration email address first";
      return { ok: false, error, logId };
    }

    const name = await siteName();
    deliveryContext = {
      templateKey: message.templateKey,
      templateVersion: message.templateVersion,
      locale: message.locale,
      messageType: message.type ?? "transactional",
      recipient: to,
      transport: config.transport,
      correlationId: currentRequestId() ?? undefined,
    };
    const hooks = await mailHooks();
    if (hooks) {
      await hooks.dispatchGate("email.beforeSend", deliveryContext, {
        siteId,
        requestId: deliveryContext.correlationId,
        source: "system",
      });
    }

    let sender: EmailSender = {
      from,
      replyTo: message.disableReplyTo ? undefined : (message.replyTo ?? (config.replyTo || undefined)),
      envelopeSender: config.envelopeSender || undefined,
    };
    let subject = message.subject;
    let text = message.text;
    let html = message.html ?? wrapMailHtml(message.text, `Sent by ${name}`);
    if (hooks) {
      sender = await hooks.applyFilter("email.sender", sender, deliveryContext, { siteId, requestId: deliveryContext.correlationId, source: "system" });
      subject = await hooks.applyFilter("email.subject", subject, deliveryContext, { siteId, requestId: deliveryContext.correlationId, source: "system" });
      const filteredHtml = await hooks.applyFilter("email.html", html, deliveryContext, { siteId, requestId: deliveryContext.correlationId, source: "system" });
      const filteredText = await hooks.applyFilter("email.text", text, deliveryContext, { siteId, requestId: deliveryContext.correlationId, source: "system" });
      if (filteredHtml !== html) html = sanitizeHtmlBlock(filteredHtml);
      if (filteredText !== text) text = sanitizePlainText(filteredText);
    }
    validateFilteredHeader(sender.from, "sender", 500);
    if (!sender.from.includes("@")) throw new Error("Email sender filter returned an invalid address");
    validateFilteredHeader(sender.replyTo, "reply-to", 320);
    validateFilteredHeader(sender.envelopeSender, "envelope sender", 320);
    validateFilteredHeader(subject, "subject", 500);
    if (html.length > 200_000 || text.length > 100_000) throw new Error("Filtered email content is too large");

    const filteredMessage: MailMessage = { ...message, subject, html, text };
    logId = await createDeliveryLog(siteId, filteredMessage, config.transport);
    deliveryContext = { ...deliveryContext, deliveryId: logId };
    await dispatchMailAction("email.queued", { ...deliveryContext, status: "queued", attempt }, siteId);

    const outgoing = {
      from: sender.from,
      to,
      subject,
      text,
      html,
      replyTo: sender.replyTo,
      envelope: sender.envelopeSender ? { from: sender.envelopeSender, to: [to] } : undefined,
      ...(message.attachments?.length ? { attachments: message.attachments.map((item) => ({ ...item })) } : {}),
      ...outgoingHeaders(message.headers),
    };
    if (config.transport.startsWith("plugin:")) {
      const plugin = getRegisteredMailTransport(config.transport);
      if (!plugin) throw new Error(`Mail transport ${config.transport} is not available`);
      const envelopeSender = sender.envelopeSender;
      const result = await withDeliverySlot(config, () =>
        plugin.send({ ...outgoing, envelopeSender }),
      );
      const status = result.status ?? "sent";
      await updateDeliveryLog(logId, status, { response: result.response });
      if (status === "deferred") throw new Error(result.response);
      if (status !== "sent") {
        await dispatchMailAction("email.failed", { ...deliveryContext, status, attempt, detail: redactMailDetail(result.response, config) }, siteId);
        return { ok: false, error: result.response, logId };
      }
      await dispatchMailAction("email.sent", { ...deliveryContext, status: "sent", attempt, detail: redactMailDetail(result.response, config) }, siteId);
      return { ok: true, response: result.response, messageId: result.messageId, logId };
    }
    const transporter = nodemailer.createTransport(
      (await transportOptionsFor(siteId, resolved)) as Parameters<typeof nodemailer.createTransport>[0],
    );
    const result = await withDeliverySlot(config, () => transporter.sendMail(outgoing));
    const response = String(result.response ?? result.messageId ?? "Accepted");
    await updateDeliveryLog(logId, "sent", { response });
    await dispatchMailAction("email.sent", { ...deliveryContext, status: "sent", attempt, detail: redactMailDetail(response, config) }, siteId);
    return { ok: true, response, messageId: result.messageId, logId };
  } catch (err) {
    const detail = redactMailDetail(err instanceof Error ? err.message : String(err), config);
    console.error("Mail send failed:", detail);
    const transient = /timeout|temporar|rate|4\d\d|ECONN|ETIMEDOUT|EAI_AGAIN/i.test(detail);
    if (transient && attempt <= 3) {
      const delay = [60_000, 300_000, 900_000][attempt - 1]!;
      await updateDeliveryLog(logId, "deferred", {
        error: detail,
        nextAttemptAt: sqlTimestamp(new Date(Date.now() + delay)),
      });
      const { getPluginJobScheduler } = await import("../plugins/plugin-jobs.js");
      const scheduler = getPluginJobScheduler();
      const jobName = `mail:retry:${logId ?? randomUUID()}`;
      scheduler.register({
        name: jobName,
        maxAttempts: 1,
        handler: async () => {
          const result = await sendMail({ ...message, retryAttempt: attempt });
          if (!result.ok) throw new Error(result.error);
          scheduler.unregister(jobName);
          return { success: true, message: result.response };
        },
      });
      scheduler.enqueue(jobName, delay);
      if (siteId && deliveryContext) await dispatchMailAction("email.failed", { ...deliveryContext, status: "deferred", attempt, detail }, siteId);
    } else {
      await updateDeliveryLog(logId, "failed", { error: detail });
      if (siteId && deliveryContext) await dispatchMailAction("email.failed", { ...deliveryContext, status: "failed", attempt, detail }, siteId);
    }
    return { ok: false, error: detail, logId };
  }
}

type TemplateMailContent = { subject?: string; preheader?: string; html?: string; text?: string; design?: unknown };

/** Keep a one-off template inside the same limits as a saved template. */
function clampTemplateContent(content?: TemplateMailContent): TemplateMailContent | undefined {
  if (!content) return undefined;
  const next: TemplateMailContent = {};
  if (typeof content.subject === "string") next.subject = content.subject.replace(/[\r\n]/g, " ").slice(0, 500);
  if (typeof content.preheader === "string") next.preheader = content.preheader.replace(/[\r\n]/g, " ").slice(0, 500);
  if (typeof content.html === "string") next.html = content.html.slice(0, 200_000);
  if (typeof content.text === "string") next.text = content.text.slice(0, 100_000);
  return next.subject !== undefined || next.preheader !== undefined || next.html !== undefined || next.text !== undefined
    ? next
    : undefined;
}

/** Render and send a registered system template, with a built-in fallback on invalid customization. */
export async function sendTemplateMail(input: {
  to: string;
  key: string;
  values: Record<string, string>;
  /** Durations in minutes, written in the email's language (see `formatDuration`). */
  durations?: Record<string, number>;
  /** The email's language. Without it, an email to a member during a frontend client's request uses the shopper's language (#417), else the site default. */
  locale?: string;
  replyTo?: string;
  /** Replaces the saved template for this send. Still wrapped in the site design. */
  content?: TemplateMailContent;
  /** Checked list headers (see `checkMailHeaders`). */
  headers?: Record<string, string>;
}): Promise<MailResult> {
  const siteId = await getSiteId();
  if (!siteId) return { ok: false, error: "No site found" };
  const general = await getGeneralSettings();
  const content = clampTemplateContent(input.content);
  const { checkEmailDesignOverride, renderEmailTemplate, templateMailLocale } = await import("./email-templates.js");
  const locale = templateMailLocale(input.key, input.locale);
  let design: ReturnType<typeof checkEmailDesignOverride>;
  try {
    design = checkEmailDesignOverride(input.content?.design);
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
  const rendered = await renderEmailTemplate({
    siteId,
    key: input.key,
    locale,
    ...(input.durations ? { durations: input.durations } : {}),
    values: {
      site_name: await siteName(),
      support_email: general.adminEmail,
      ...input.values,
    },
    mode: "published",
    absoluteAssets: true,
    ...(content ? { source: content } : {}),
    ...(design ? { design } : {}),
  });
  if (content && rendered.errors.length) return { ok: false, error: rendered.errors.join(" ") };
  if (!rendered.enabled) return { ok: false, error: "This email template is disabled" };
  return sendMail({
    to: input.to,
    subject: rendered.subject,
    html: rendered.html,
    text: rendered.text,
    replyTo: input.replyTo,
    fromName: rendered.senderName || undefined,
    disableReplyTo: rendered.replyToPolicy === "none",
    type: `${input.key}@${rendered.version}`,
    templateKey: input.key,
    templateVersion: rendered.version,
    locale: rendered.locale,
    ...(input.headers ? { headers: input.headers } : {}),
    ...(isBulkMail(input.headers) ? { transactional: false } : {}),
  });
}

/** Fire-and-forget admin notification. Failures are logged, never thrown. */
export async function notifyAdmin(
  subject: string,
  text: string,
  replyTo?: string,
): Promise<MailResult> {
  const general = await getGeneralSettings();
  if (!general.adminEmail) {
    return { ok: false, error: "No administration email address" };
  }
  return sendMail({ to: general.adminEmail, subject, text, replyTo });
}

export async function sendTestMail(): Promise<MailResult> {
  const general = await getGeneralSettings();
  const name = await siteName();
  return sendMail({
    to: general.adminEmail,
    subject: `[${name}] Test email`,
    text: `This is a test email from ${name}. If you received it, outgoing mail is working.`,
    type: "test",
  });
}

export interface EmailDeliveryRow {
  id: string;
  message_type: string;
  recipient_masked: string;
  subject: string;
  status: string;
  transport: string;
  attempts: number;
  provider_response: string | null;
  error_detail: string | null;
  created_at: string;
  updated_at: string;
  sent_at: string | null;
  next_attempt_at: string | null;
}

export async function listEmailDeliveries(
  siteId: string,
  status?: string,
): Promise<EmailDeliveryRow[]> {
  const params: string[] = [siteId];
  const where = status ? " AND status = ?" : "";
  if (status) params.push(status);
  return (await getDb()).query<EmailDeliveryRow>(
    `SELECT id, message_type, recipient_masked, subject, status, transport, attempts, provider_response, error_detail, created_at, updated_at, sent_at, next_attempt_at
     FROM email_deliveries WHERE site_id = ?${where} ORDER BY created_at DESC LIMIT 200`,
    params,
  );
}

export async function retryEmailDelivery(siteId: string, id: string): Promise<MailResult> {
  const rows = await (
    await getDb()
  ).query<{ message_encrypted: string }>(
    "SELECT message_encrypted FROM email_deliveries WHERE id = ? AND site_id = ? LIMIT 1",
    [id, siteId],
  );
  if (!rows[0]) return { ok: false, error: "Email delivery not found" };
  const message = JSON.parse(decryptSecret(rows[0].message_encrypted)) as MailMessage;
  // The log has no attachment content; the retry goes out without them.
  const { attachments: _logged, ...rest } = message;
  return sendMail(rest);
}

export async function addEmailSuppression(
  siteId: string,
  email: string,
  messageType: string,
  reason = "Unsubscribed",
): Promise<void> {
  const db = await getDb();
  const hash = recipientHash(email);
  const existing = await db.query<{ id: string }>(
    "SELECT id FROM email_suppressions WHERE site_id = ? AND email_hash = ? AND message_type = ? LIMIT 1",
    [siteId, hash, messageType],
  );
  if (existing.length) return;
  await db.run(
    "INSERT INTO email_suppressions (id, site_id, email_hash, email_masked, message_type, reason, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    [
      randomUUID(),
      siteId,
      hash,
      maskRecipient(email),
      messageType,
      reason,
      sqlTimestamp(),
    ],
  );
}

export async function listEmailSuppressions(
  siteId: string,
): Promise<
  Array<{
    id: string;
    email_masked: string;
    message_type: string;
    reason: string | null;
    created_at: string;
  }>
> {
  return (await getDb()).query(
    "SELECT id, email_masked, message_type, reason, created_at FROM email_suppressions WHERE site_id = ? ORDER BY created_at DESC LIMIT 200",
    [siteId],
  );
}

export async function removeEmailSuppression(siteId: string, id: string): Promise<void> {
  await (
    await getDb()
  ).run("DELETE FROM email_suppressions WHERE id = ? AND site_id = ?", [id, siteId]);
}
