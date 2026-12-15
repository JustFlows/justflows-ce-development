// SPDX-License-Identifier: MIT

/** A site that can receive an inbound message, with the addresses it answers. */
export interface InboundSiteAddress {
  id: string;
  addresses: string[];
}

export function normalizeMailAddress(value: string): string {
  return value.trim().toLowerCase();
}

/**
 * The site a polled message belongs to.
 * One site claiming the reply token wins, including the mailbox owner.
 * Otherwise one other site's address in the recipients wins. Two matches,
 * or none, stay on the mailbox owner.
 */
export function chooseInboundSite(input: {
  mailboxSiteId: string;
  claimedSiteId?: string;
  recipients: string[];
  sites: InboundSiteAddress[];
}): string {
  const known = new Set(input.sites.map((site) => site.id));
  known.add(input.mailboxSiteId);
  const claimed = (input.claimedSiteId ?? "").trim();
  if (claimed && known.has(claimed)) return claimed;
  const recipients = new Set(
    input.recipients.map(normalizeMailAddress).filter((value) => value.includes("@")),
  );
  const hits = [
    ...new Set(
      input.sites
        .filter(
          (site) =>
            site.id !== input.mailboxSiteId &&
            site.addresses.some((address) => recipients.has(normalizeMailAddress(address))),
        )
        .map((site) => site.id),
    ),
  ];
  if (hits.length === 1) return hits[0]!;
  return input.mailboxSiteId;
}

/** A subsite without its own mail settings does not open a mailbox. The main site does. */
export function shouldPollMailbox(
  scope: { root: boolean; ownAllowed: boolean },
  config: { imapEnabled?: boolean; imapHost?: string; imapUser?: string },
): boolean {
  if (!scope.root && !scope.ownAllowed) return false;
  return config.imapEnabled === true && Boolean(config.imapHost?.trim()) && Boolean(config.imapUser?.trim());
}

/** Folder name safe to send to an IMAP server. Anything else is INBOX. */
export function imapMailboxName(value: string | undefined): string {
  const name = (value ?? "").trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,79}$/.test(name)) return "INBOX";
  return name;
}

export function remembersMessage(seen: readonly string[], id: string): boolean {
  return Boolean(id) && seen.includes(id);
}

export function rememberMessage(seen: readonly string[], id: string, limit = 500): string[] {
  if (!id || seen.includes(id)) return [...seen];
  return [...seen, id].slice(-limit);
}

/**
 * An RFC 5322 message id, `<left@right>`: no spaces, angle brackets, control
 * characters or second `@`, so it is safe in a header and in a lookup.
 */
const MESSAGE_ID = /^<[^\s<>@\x00-\x1f\x7f]{1,250}@[^\s<>@\x00-\x1f\x7f]{1,250}>$/;
const MAX_REFERENCES = 20;

export function isMessageId(value: string): boolean {
  return MESSAGE_ID.test(value);
}

/** Message ids from a header value or list, valid ones only, the newest {@link MAX_REFERENCES}. */
export function messageIdList(value: string | readonly string[] | undefined): string[] {
  const raw = Array.isArray(value) ? value.join(" ") : typeof value === "string" ? value : "";
  const ids = raw.match(/<[^<>]*>/g) ?? [];
  return [...new Set(ids.map((id) => id.trim()).filter(isMessageId))].slice(-MAX_REFERENCES);
}

/** The fields an inbox needs to thread a received message, checked and bounded. */
export interface InboundThreadFields {
  fromName?: string;
  cc?: string[];
  messageId?: string;
  inReplyTo?: string;
  references?: string[];
  date?: string;
  /** Set (true) only when {@link isAutomatedMail} says the message was sent by a machine. */
  automated?: boolean;
}

/** A raw header line as the mail parser gives it: the lower-case name and the whole line. */
export interface InboundHeaderLine {
  key: string;
  line: string;
}

/** Senders that only machines use: bounces and no-reply addresses. */
const MACHINE_SENDER = /^(mailer-daemon|postmaster|no[-_.]?reply|do[-_.]?not[-_.]?reply|bounces?)([+-][^@]*)?@/i;

function headerValue(lines: readonly InboundHeaderLine[], name: string): string | null {
  const found = lines.find((item) => item.key.toLowerCase() === name);
  if (!found) return null;
  const colon = found.line.indexOf(":");
  return (colon >= 0 ? found.line.slice(colon + 1) : found.line).replace(/\s+/g, " ").trim().toLowerCase();
}

/**
 * Whether a received message was sent by a machine rather than a person:
 * auto-replies (out of office), bounces, mailing lists, newsletters and
 * notifications. Uses the RFC 3834 `Auto-Submitted` header, `Precedence`,
 * the auto-reply headers mail servers add, list headers (`List-Id`,
 * `List-Unsubscribe`), delivery reports, an empty `Return-Path`, and
 * no-reply or mailer-daemon senders. Plugins use it to keep such mail out
 * of places that answer people, such as ticket replies.
 */
export function isAutomatedMail(lines: readonly InboundHeaderLine[], from: string): boolean {
  const autoSubmitted = headerValue(lines, "auto-submitted");
  if (autoSubmitted !== null && autoSubmitted !== "" && !autoSubmitted.startsWith("no")) return true;
  const precedence = headerValue(lines, "precedence");
  if (precedence !== null && /^(bulk|junk|list|auto[_-]reply)\b/.test(precedence)) return true;
  for (const name of ["x-autoreply", "x-autorespond", "x-auto-reply", "list-id", "list-unsubscribe"]) {
    if (headerValue(lines, name) !== null) return true;
  }
  const returnPath = headerValue(lines, "return-path");
  if (returnPath !== null && /^<\s*>$/.test(returnPath)) return true;
  const contentType = headerValue(lines, "content-type");
  if (contentType !== null && contentType.startsWith("multipart/report")) return true;
  return MACHINE_SENDER.test(normalizeMailAddress(from));
}

export function inboundThreadFields(input: {
  fromName?: string | undefined;
  cc?: readonly string[] | undefined;
  messageId?: string | undefined;
  inReplyTo?: string | undefined;
  references?: string | readonly string[] | undefined;
  date?: Date | undefined;
  /** The raw header lines and sender, to tell automated mail apart. */
  headerLines?: readonly InboundHeaderLine[] | undefined;
  from?: string | undefined;
}): InboundThreadFields {
  const out: InboundThreadFields = {};
  const name = (input.fromName ?? "").replace(/[\r\n\0]/g, " ").trim().slice(0, 200);
  if (name) out.fromName = name;
  const cc = [...new Set((input.cc ?? []).map(normalizeMailAddress).filter((item) => item.includes("@")))].slice(0, 50);
  if (cc.length) out.cc = cc;
  const messageId = (input.messageId ?? "").trim();
  if (isMessageId(messageId)) out.messageId = messageId;
  const inReplyTo = messageIdList(input.inReplyTo)[0];
  if (inReplyTo) out.inReplyTo = inReplyTo;
  const references = messageIdList(input.references);
  if (references.length) out.references = references;
  if (input.date instanceof Date && Number.isFinite(input.date.getTime())) out.date = input.date.toISOString();
  if (input.headerLines && isAutomatedMail(input.headerLines, input.from ?? "")) out.automated = true;
  return out;
}

/**
 * Where a site's incoming mail is read. `own`: its own mailbox. `main`: the
 * main site's mailbox, which files mail addressed to this site here. `none`.
 */
export function inboundSource(input: { ownPolls: boolean; root: boolean; hasRoot: boolean; rootPolls: boolean }): "own" | "main" | "none" {
  if (input.ownPolls) return "own";
  if (input.root || !input.hasRoot) return "none";
  return input.rootPolls ? "main" : "none";
}

/**
 * Choose one page of an import from the mailbox's message ids: the newest
 * `limit` ids below `before` (all ids when it is missing). `next` is the
 * oldest id of the page while older mail remains, otherwise null.
 */
export function importPage(uids: number[], before: number | undefined, limit: number): { page: number[]; next: number | null } {
  const size = Math.min(Math.max(Math.floor(Number.isFinite(limit) ? limit : 1), 1), 25);
  const limitId = Number.isSafeInteger(before) && (before ?? 0) > 0 ? before! : Number.MAX_SAFE_INTEGER;
  const older = [...new Set(uids.filter((uid) => Number.isSafeInteger(uid) && uid > 0 && uid < limitId))].sort((a, b) => b - a);
  const page = older.slice(0, size);
  const last = page[page.length - 1];
  return { page, next: older.length > page.length && last !== undefined ? last : null };
}

/**
 * Where the mailbox reader is in a mailbox: the last message id it handled.
 * `mailbox` names the server, user and folder, and `validity` is the folder's
 * UIDVALIDITY, so a different mailbox, or a folder whose ids were reset,
 * starts again instead of skipping or repeating mail.
 */
export interface InboundCursor {
  mailbox: string;
  validity: string;
  lastUid: number;
}

/** Read a stored cursor, or null when it is missing or malformed. */
export function readCursor(value: unknown): InboundCursor | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  const lastUid = Number(raw["lastUid"]);
  if (typeof raw["mailbox"] !== "string" || typeof raw["validity"] !== "string" || !Number.isSafeInteger(lastUid) || lastUid < 0) return null;
  return { mailbox: raw["mailbox"], validity: raw["validity"], lastUid };
}

/**
 * The cursor to read from. A stored cursor for the same mailbox and validity
 * is kept. Otherwise reading starts at new mail, except unread mail from the
 * last day (`recentUnread`), so nothing that arrived while the reader was
 * changed or reconnected is lost. Older mail is left for an import.
 */
export function cursorFor(input: {
  stored: InboundCursor | null;
  mailbox: string;
  validity: string;
  uidNext: number;
  recentUnread: number[];
}): InboundCursor {
  const { stored, mailbox, validity } = input;
  if (stored && stored.mailbox === mailbox && stored.validity === validity) return stored;
  const unread = input.recentUnread.filter((uid) => Number.isSafeInteger(uid) && uid > 0);
  const newest = Math.max(0, (Number.isSafeInteger(input.uidNext) ? input.uidNext : 1) - 1);
  const lastUid = unread.length ? Math.min(...unread) - 1 : newest;
  return { mailbox, validity, lastUid: Math.max(0, Math.min(lastUid, newest)) };
}

/** The next message ids to read after the cursor, oldest first. */
export function uidsAfter(found: number[], lastUid: number, limit: number): number[] {
  return [...new Set(found.filter((uid) => Number.isSafeInteger(uid) && uid > lastUid))].sort((a, b) => a - b).slice(0, Math.max(1, limit));
}
