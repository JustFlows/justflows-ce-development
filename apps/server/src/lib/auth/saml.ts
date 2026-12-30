// SPDX-License-Identifier: MIT

import { X509Certificate, randomBytes } from "node:crypto";
import { SAML, ValidateInResponseTo, type CacheProvider, type Profile } from "@node-saml/node-saml";
import { generate as generateCertificate } from "selfsigned";
import { z } from "zod";
import { getDb } from "../database/db.js";
import { isUniqueViolation } from "../database/unique-violation.js";
import { sqlTimestamp } from "../database/sql-time.js";
import { pinnedFetch } from "../security/pinned-fetch.js";
import { decryptSecret, encryptSecret } from "../security/secret-box.js";
import { getSiteSetting, setSiteSetting } from "../settings/site-settings.js";

/**
 * Staff sign-in through a SAML 2.0 identity provider (justflows-ce#338).
 * Providers only sign people in to accounts that already exist: matched by the
 * provider's NameID once linked, or the first time by the email in the signed
 * assertion. Nobody is created. Local password sign-in stays available.
 */

export const SAML_SETTING_KEY = "security.saml";
const MAX_PROVIDERS = 5;
const FLOW_MS = 10 * 60 * 1000;
const CLOCK_SKEW_MS = 5_000;
const MAX_XML = 200_000;
const MAX_METADATA = 256_000;

/** AuthnContextClassRef values that mean the provider checked more than one factor. */
export const DEFAULT_MFA_CONTEXTS = [
  "https://refeds.org/profile/mfa",
  "urn:oasis:names:tc:SAML:2.0:ac:classes:MobileTwoFactorContract",
  "urn:oasis:names:tc:SAML:2.0:ac:classes:TimeSyncToken",
];

const ProviderInputSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,57}$/),
  name: z.string().trim().min(1).max(60),
  enabled: z.boolean().default(true),
  metadataXml: z.string().max(MAX_METADATA).optional(),
  metadataUrl: z.string().max(512).optional(),
  idpEntityId: z.string().trim().max(512).optional(),
  ssoUrl: z.string().trim().max(512).optional(),
  /** Write-only PEM. Blank keeps the stored certificate. */
  certificate: z.string().max(20_000).optional(),
  allowedDomains: z.array(z.string().trim().toLowerCase().regex(/^[a-z0-9.-]{1,253}$/)).max(50).default([]),
  mfaContexts: z.array(z.string().trim().max(255)).max(20).default(DEFAULT_MFA_CONTEXTS),
});

export interface SamlProvider {
  id: string;
  name: string;
  enabled: boolean;
  idpEntityId: string;
  ssoUrl: string;
  /** PEM certificates the identity provider signs with. */
  certificates: string[];
  allowedDomains: string[];
  mfaContexts: string[];
  /** Encrypted with APP_SECRET. The private key of this site's signing certificate. */
  spKeyCipher: string;
  spCert: string;
}

export interface SamlProviderView {
  id: string;
  name: string;
  enabled: boolean;
  idpEntityId: string;
  ssoUrl: string;
  certificateSet: boolean;
  allowedDomains: string[];
  mfaContexts: string[];
}

export interface SamlIdentity {
  subject: string;
  email: string | null;
  /** A signed assertion is the provider vouching for the address it contains. */
  emailVerified: boolean;
  /** AuthnContextClassRef proved more than one factor. */
  mfa: boolean;
}

interface ParsedAssertion {
  $?: { ID?: string };
  AuthnStatement?: Array<{
    AuthnContext?: Array<{
      AuthnContextClassRef?: Array<string | { _?: string }>;
    }>;
  }>;
}

function asProviders(raw: unknown): SamlProvider[] {
  const list = (raw as { providers?: unknown } | null)?.providers;
  if (!Array.isArray(list)) return [];
  return list.filter((item): item is SamlProvider => Boolean(item) && typeof (item as SamlProvider).id === "string");
}

export async function getSamlProviders(siteId: string): Promise<SamlProvider[]> {
  return asProviders(await getSiteSetting(siteId, SAML_SETTING_KEY));
}

export function providerView(provider: SamlProvider): SamlProviderView {
  return {
    id: provider.id,
    name: provider.name,
    enabled: provider.enabled,
    idpEntityId: provider.idpEntityId,
    ssoUrl: provider.ssoUrl,
    certificateSet: provider.certificates.length > 0,
    allowedDomains: provider.allowedDomains,
    mfaContexts: provider.mfaContexts,
  };
}

/** Plain-http identity providers are only for local development and tests. */
export function allowInsecureSaml(): boolean {
  return process.env.NODE_ENV !== "production" && process.env.JF_SAML_ALLOW_HTTP === "1";
}

/** The id stored beside OpenID Connect subjects, which share the same table. */
export function identityProviderId(providerId: string): string {
  return `saml:${providerId}`;
}

export function entityIdFor(origin: string, providerId: string): string {
  return `${origin}/api/auth/saml/${providerId}/metadata`;
}

export function acsUrlFor(origin: string, providerId: string): string {
  return `${origin}/api/auth/saml/${providerId}/acs`;
}

/** Refuse a document that tries to declare its own entities. SAML needs neither. */
export function rejectUnsafeXml(xml: string, max = MAX_XML): void {
  if (xml.length > max) throw new Error("The document is too large");
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Error("The document is not accepted");
}

/** One PEM certificate, or throw. Whitespace and a missing header are filled in. */
export function normalizeCertificate(raw: string): string {
  const body = raw.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "");
  if (!/^[A-Za-z0-9+/=]+$/.test(body) || body.length < 128) throw new Error("The certificate is not valid");
  const lines = body.match(/.{1,64}/g) ?? [];
  const pem = `-----BEGIN CERTIFICATE-----\n${lines.join("\n")}\n-----END CERTIFICATE-----\n`;
  const parsed = new X509Certificate(pem);
  if (parsed.publicKey.asymmetricKeyType !== "rsa" && parsed.publicKey.asymmetricKeyType !== "ec") {
    throw new Error("The certificate is not valid");
  }
  return pem;
}

function isXmlNameChar(char: string): boolean {
  const code = char.charCodeAt(0);
  return (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || char === "." || char === "-" || char === "_";
}

/** True when `nameAt` is the local name of an opening tag, not a closing tag. */
function opensTag(xml: string, nameAt: number): boolean {
  let index = nameAt - 1;
  while (index >= 0 && isXmlNameChar(xml[index] ?? "")) index -= 1;
  if (xml[index] === ":") {
    index -= 1;
    while (index >= 0 && isXmlNameChar(xml[index] ?? "")) index -= 1;
  }
  return xml[index] === "<";
}

/**
 * Base64 bodies of `X509Certificate` elements. A scan, not a quantified
 * expression: a metadata document is attacker-controlled and must not be able
 * to stall the parser.
 */
function certificateBodies(xml: string): string[] {
  const bodies: string[] = [];
  const needle = "X509Certificate";
  let from = 0;
  while (from < xml.length) {
    const at = xml.indexOf(needle, from);
    if (at < 0) break;
    from = at + needle.length;
    if (!opensTag(xml, at)) continue;
    const openEnd = xml.indexOf(">", at);
    if (openEnd < 0) break;
    const close = xml.indexOf("</", openEnd + 1);
    if (close < 0) break;
    const closeEnd = xml.indexOf(">", close + 2);
    if (closeEnd < 0) break;
    const closeTag = xml.slice(close + 2, closeEnd).trim();
    const colon = closeTag.lastIndexOf(":");
    const closeName = colon >= 0 ? closeTag.slice(colon + 1).trim() : closeTag;
    if (closeName === needle) bodies.push(xml.slice(openEnd + 1, close));
    from = closeEnd + 1;
  }
  return bodies;
}

/**
 * Entity id, HTTP sign-in URL, and signing certificates from an IdP metadata
 * document. Redirect binding is preferred. A document with a doctype is refused.
 */
export function parseIdpMetadata(xml: string): { entityId: string; ssoUrl: string; certificates: string[] } {
  rejectUnsafeXml(xml, MAX_METADATA);
  const entityId = /<(?:[\w.-]+:)?EntityDescriptor\b[^>]*\bentityID="([^"]+)"/.exec(xml)?.[1];
  const services = [...xml.matchAll(/<(?:[\w.-]+:)?SingleSignOnService\b([^>]*)\/?>/g)];
  let ssoUrl = "";
  for (const binding of ["HTTP-Redirect", "HTTP-POST"]) {
    const tag = services.find((match) => match[1]?.includes(binding));
    const location = tag?.[1] ? /\bLocation="([^"]+)"/.exec(tag[1])?.[1] : undefined;
    if (location) {
      ssoUrl = location;
      break;
    }
  }
  const certificates = certificateBodies(xml).map((body) => normalizeCertificate(body));
  if (!entityId || !ssoUrl || certificates.length === 0) {
    throw new Error("The metadata is missing the entity id, sign-in URL, or certificate");
  }
  return { entityId, ssoUrl, certificates: [...new Set(certificates)] };
}

function requireHttps(value: string, label: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${label} is not a URL`);
  }
  if (url.protocol !== "https:" && !(allowInsecureSaml() && url.protocol === "http:")) {
    throw new Error(`${label} must use https`);
  }
  return url.toString();
}

async function readMetadataUrl(metadataUrl: string): Promise<string> {
  const url = requireHttps(metadataUrl, "The metadata address");
  /**
   * The address is typed by an administrator, but it is still remote data.
   * pinnedFetch refuses private and loopback targets. A local provider is
   * pasted as XML instead.
   */
  const response = await pinnedFetch(url, { redirect: "manual", signal: AbortSignal.timeout(8_000) });
  if (response.status >= 300 && response.status < 400) throw new Error("The metadata address must not redirect");
  if (!response.ok) throw new Error("The metadata address could not be read");
  const text = await response.text();
  if (text.length > MAX_METADATA) throw new Error("The metadata is too large");
  return text;
}

async function signingMaterial(existing: SamlProvider | undefined): Promise<{ spKeyCipher: string; spCert: string }> {
  if (existing?.spKeyCipher && existing.spCert) return { spKeyCipher: existing.spKeyCipher, spCert: existing.spCert };
  const generated = await generateCertificate([{ name: "commonName", value: "Justflows" }], { algorithm: "sha256", keySize: 2048 });
  return { spKeyCipher: encryptSecret(generated.private), spCert: generated.cert };
}

/** Validate and store providers. An https sign-in URL is required outside development. */
export async function saveSamlProviders(siteId: string, raw: unknown): Promise<SamlProvider[]> {
  const parsed = z.array(ProviderInputSchema).max(MAX_PROVIDERS).safeParse(raw);
  if (!parsed.success) throw new Error(parsed.error.issues[0] ? `${parsed.error.issues[0].path.join(".")}: ${parsed.error.issues[0].message}` : "Invalid providers");
  const existing = new Map((await getSamlProviders(siteId)).map((provider) => [provider.id, provider]));
  const ids = new Set<string>();
  const providers: SamlProvider[] = [];
  for (const input of parsed.data) {
    if (ids.has(input.id)) throw new Error(`Provider id "${input.id}" is used twice`);
    ids.add(input.id);
    const prior = existing.get(input.id);
    let idpEntityId = input.idpEntityId?.trim() ?? "";
    let ssoUrl = input.ssoUrl?.trim() ?? "";
    let certificates = prior?.certificates ?? [];
    const xml = input.metadataXml?.trim()
      ? input.metadataXml
      : input.metadataUrl?.trim()
        ? await readMetadataUrl(input.metadataUrl.trim())
        : "";
    if (xml) {
      const metadata = parseIdpMetadata(xml);
      idpEntityId = metadata.entityId;
      ssoUrl = metadata.ssoUrl;
      certificates = metadata.certificates;
    } else if (input.certificate?.trim()) {
      certificates = [normalizeCertificate(input.certificate)];
    }
    if (!idpEntityId || !ssoUrl || certificates.length === 0) throw new Error(`${input.name}: the identity provider metadata is incomplete`);
    const material = await signingMaterial(prior);
    providers.push({
      id: input.id,
      name: input.name,
      enabled: input.enabled,
      idpEntityId,
      ssoUrl: requireHttps(ssoUrl, `${input.name}: the sign-in URL`),
      certificates,
      allowedDomains: [...new Set(input.allowedDomains.map((domain) => domain.toLowerCase()))],
      mfaContexts: input.mfaContexts.length > 0 ? input.mfaContexts : DEFAULT_MFA_CONTEXTS,
      ...material,
    });
  }
  await setSiteSetting(siteId, SAML_SETTING_KEY, { providers });
  return providers;
}

function expiresAt(ms: number): string {
  return sqlTimestamp(new Date(ms));
}

function stillCurrent(value: unknown): boolean {
  const time = value instanceof Date ? value.getTime() : Date.parse(String(value).replace(" ", "T") + (String(value).includes("Z") ? "" : "Z"));
  return Number.isFinite(time) && time > Date.now();
}

async function forgetExpired(siteId: string): Promise<void> {
  const db = await getDb();
  await db.execute("DELETE FROM saml_replay WHERE site_id = ? AND expires_at < ?", [siteId, sqlTimestamp()]);
}

async function putReplay(siteId: string, kind: string, token: string, value: string, expMs: number): Promise<void> {
  if (token.length > 255 || value.length > 512) throw new Error("The sign-in request could not be stored");
  await forgetExpired(siteId);
  const db = await getDb();
  await db.execute(
    "INSERT INTO saml_replay (site_id, kind, token, value, expires_at) VALUES (?, ?, ?, ?, ?)",
    [siteId, kind, token, value, expiresAt(expMs)],
  );
}

async function readReplay(siteId: string, kind: string, token: string): Promise<string | null> {
  const db = await getDb();
  const rows = await db.query<{ value: string; expires_at: unknown }>(
    "SELECT value, expires_at FROM saml_replay WHERE site_id = ? AND kind = ? AND token = ? LIMIT 1",
    [siteId, kind, token],
  );
  const row = rows[0];
  if (!row || !stillCurrent(row.expires_at)) return null;
  return String(row.value);
}

async function takeReplay(siteId: string, kind: string, token: string): Promise<string | null> {
  const value = await readReplay(siteId, kind, token);
  if (value === null) return null;
  const db = await getDb();
  await db.execute("DELETE FROM saml_replay WHERE site_id = ? AND kind = ? AND token = ?", [siteId, kind, token]);
  return value;
}

/** Record an assertion id once. A second attempt is a replay. */
async function claimAssertion(siteId: string, assertionId: string): Promise<boolean> {
  try {
    await putReplay(siteId, "assertion", assertionId, "", Date.now() + FLOW_MS);
    return true;
  } catch (error) {
    if (isUniqueViolation(error)) return false;
    throw error;
  }
}

function replayCache(siteId: string): CacheProvider {
  return {
    async saveAsync(key, value) {
      await putReplay(siteId, "request", key, value, Date.now() + FLOW_MS);
      return { value, createdAt: Date.now() };
    },
    async getAsync(key) {
      return readReplay(siteId, "request", key);
    },
    async removeAsync(key) {
      if (!key) return null;
      return takeReplay(siteId, "request", key);
    },
  };
}

function clientFor(provider: SamlProvider, siteId: string, acsUrl: string, entityId: string): SAML {
  return new SAML({
    callbackUrl: acsUrl,
    entryPoint: provider.ssoUrl,
    issuer: entityId,
    idpIssuer: provider.idpEntityId,
    idpCert: provider.certificates,
    audience: entityId,
    privateKey: decryptSecret(provider.spKeyCipher),
    publicCert: provider.spCert,
    signatureAlgorithm: "sha256",
    digestAlgorithm: "sha256",
    /**
     * A signature on the response covers the assertion. A signature on the
     * assertion covers it when the response itself is not signed. Neither
     * signed is refused by the library.
     */
    wantAssertionsSigned: false,
    wantAuthnResponseSigned: false,
    validateInResponseTo: ValidateInResponseTo.always,
    requestIdExpirationPeriodMs: FLOW_MS,
    acceptedClockSkewMs: CLOCK_SKEW_MS,
    maxAssertionAgeMs: FLOW_MS,
    disableRequestedAuthnContext: true,
    identifierFormat: "urn:oasis:names:tc:SAML:2.0:nameid-format:persistent",
    allowCreate: false,
    cacheProvider: replayCache(siteId),
  });
}

/** Build the signed redirect to the identity provider and remember the request. */
export async function startSamlFlow(provider: SamlProvider, siteId: string, acsUrl: string, entityId: string): Promise<string> {
  const relay = randomBytes(24).toString("base64url");
  const exp = Date.now() + FLOW_MS;
  await putReplay(siteId, "flow", relay, JSON.stringify({ p: provider.id, exp }), exp);
  return clientFor(provider, siteId, acsUrl, entityId).getAuthorizeUrlAsync(relay, undefined, {});
}

/** SP metadata for the identity provider: entity id, ACS URL, and signing certificate. */
export function serviceProviderMetadata(provider: SamlProvider, acsUrl: string, entityId: string): string {
  return clientFor(provider, provider.id, acsUrl, entityId).generateServiceProviderMetadata(null, provider.spCert);
}

function attributeText(value: unknown): string | null {
  if (typeof value === "string" && value.includes("@")) return value;
  return null;
}

function recipientOf(assertion: ParsedAssertion): string | null {
  const subject = (assertion as { Subject?: Array<{ SubjectConfirmation?: Array<{ SubjectConfirmationData?: Array<{ $?: { Recipient?: string } }> }> }> }).Subject;
  for (const item of subject ?? []) {
    for (const confirmation of item.SubjectConfirmation ?? []) {
      for (const data of confirmation.SubjectConfirmationData ?? []) {
        if (data.$?.Recipient) return data.$.Recipient;
      }
    }
  }
  return null;
}

/**
 * node-saml returns the parsed document, whose root is `Assertion`. The id,
 * subject and authentication context all live on that element.
 */
function readAssertion(profile: Profile): ParsedAssertion {
  const raw = profile.getAssertion?.() as ({ Assertion?: ParsedAssertion } & ParsedAssertion) | undefined;
  const assertion = raw?.Assertion ?? raw;
  const id = assertion?.$?.ID?.trim() ?? "";
  if (!assertion || !id || id.length > 255) throw new Error("The assertion has no id");
  return assertion;
}

function assertionContexts(assertion: ParsedAssertion): string[] {
  const contexts: string[] = [];
  for (const statement of assertion?.AuthnStatement ?? []) {
    for (const context of statement.AuthnContext ?? []) {
      for (const ref of context.AuthnContextClassRef ?? []) {
        const text = typeof ref === "string" ? ref : ref._;
        if (text) contexts.push(text);
      }
    }
  }
  return contexts;
}

/**
 * Check one posted response: a single-use request, a signature on the assertion
 * or the response, audience, recipient, time, and a single-use assertion id.
 * A forged, replayed, expired, or wrapped assertion throws.
 */
export async function finishSamlResponse(
  provider: SamlProvider,
  siteId: string,
  samlResponse: string,
  relayState: string,
  acsUrl: string,
  entityId: string,
): Promise<SamlIdentity> {
  if (!relayState || samlResponse.length > MAX_XML) throw new Error("The response is not a SAML document");
  let xml: string;
  try {
    xml = Buffer.from(samlResponse, "base64").toString("utf8");
  } catch {
    throw new Error("The response is not a SAML document");
  }
  rejectUnsafeXml(xml);
  const stored = await takeReplay(siteId, "flow", relayState);
  if (!stored) throw new Error("The sign-in request is missing or was already used");
  const pending = JSON.parse(stored) as { p?: string; exp?: number };
  if (pending.p !== provider.id || typeof pending.exp !== "number" || pending.exp < Date.now()) {
    throw new Error("The sign-in request has expired");
  }
  const { profile } = await clientFor(provider, siteId, acsUrl, entityId).validatePostResponseAsync({ SAMLResponse: samlResponse });
  if (!profile?.nameID?.trim()) throw new Error("The provider sent no subject");
  if (profile.issuer !== provider.idpEntityId) throw new Error("The assertion issuer is not this provider");
  const destination = /<(?:[\w.-]+:)?Response\b[^>]*\bDestination="([^"]+)"/.exec(xml)?.[1];
  if (destination && destination !== acsUrl) throw new Error("The response was sent to a different address");
  const assertion = readAssertion(profile);
  if (recipientOf(assertion) !== acsUrl) throw new Error("The assertion was not issued for this site");
  const assertionId = assertion.$?.ID?.trim() ?? "";
  if (!(await claimAssertion(siteId, assertionId))) throw new Error("This assertion was already used");
  const email = (profile.nameID.includes("@") ? profile.nameID : attributeText(profile.email) ?? attributeText(profile.mail))
    ?.toLowerCase()
    .trim() ?? null;
  return {
    subject: profile.nameID.trim().slice(0, 255),
    email,
    emailVerified: email !== null,
    mfa: assertionContexts(assertion).some((context) => provider.mfaContexts.includes(context)),
  };
}

export function emailDomainAllowed(provider: SamlProvider, email: string): boolean {
  if (provider.allowedDomains.length === 0) return true;
  const domain = email.split("@")[1] ?? "";
  return provider.allowedDomains.includes(domain);
}
