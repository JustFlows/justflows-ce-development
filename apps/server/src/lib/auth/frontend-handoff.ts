// SPDX-License-Identifier: MIT

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { getDb } from "../database/db.js";
import { sqlTimestamp } from "../database/sql-time.js";
import { getApiKey, type ApiKeyRecord } from "./api-keys.js";
import { createShopperToken, shopperTokenExpiry } from "./frontend-shoppers.js";
import type { SessionPayload } from "./session.js";

/**
 * The session handoff for frontend clients (justflows-ce#435): a headless
 * frontend recognises someone who is already signed in to this site.
 *
 * 1. The frontend's server pushes a request with its key and a PKCE challenge,
 *    and gets the address to send the browser to.
 * 2. That address recognises the browser's session and returns to the frontend
 *    with a one-time code, or with `error=login_required`.
 * 3. The frontend's server swaps the code and its PKCE verifier for a token.
 *
 * The token belongs to the same device session, so signing out on either side
 * ends both. Requests and codes are random, stored as hashes, single use and
 * short-lived, and a code works only with the key that asked for it.
 */

export const HANDOFF_REQUEST_TTL_SECONDS = 5 * 60;
export const HANDOFF_CODE_TTL_SECONDS = 60;

/** A SHA-256 PKCE challenge, base64url without padding. */
const CHALLENGE = /^[A-Za-z0-9_-]{43}$/;
/** A PKCE verifier (RFC 7636 §4.1). */
const VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/;

type Kind = "request" | "code";

interface HandoffRow {
  site_id: string;
  api_key_id: string;
  return_url: string;
  code_challenge: string;
  user_id: string | null;
  session_id: string | null;
  session_issued_at: number | string | null;
}

function hash(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/** Whether this key may hand a signed-in session to its frontend. */
export function canHandOff(record: Pick<ApiKeyRecord, "frontendShoppers" | "frontendAccountUrl">): boolean {
  return record.frontendShoppers && Boolean(record.frontendAccountUrl);
}

/**
 * The address the browser returns to: on the origin of the key's account
 * page, which an administrator set, so a code is never sent anywhere else.
 * @param value what the frontend asked for
 * @param accountUrl the key's account page
 */
export function handoffReturnUrl(value: unknown, accountUrl: string | null): string | null {
  if (typeof value !== "string" || !accountUrl || value.length > 1500) return null;
  try {
    const url = new URL(value);
    if (url.origin !== new URL(accountUrl).origin || url.username || url.password || url.hash) return null;
    return url.toString();
  } catch {
    return null;
  }
}

async function store(kind: Kind, ttlSeconds: number, row: HandoffRow): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  const db = await getDb();
  await db.run("DELETE FROM frontend_handoffs WHERE expires_at < ?", [sqlTimestamp()]);
  await db.run(
    `INSERT INTO frontend_handoffs
       (token_hash, kind, site_id, api_key_id, return_url, code_challenge, user_id, session_id, session_issued_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      hash(token), kind, row.site_id, row.api_key_id, row.return_url, row.code_challenge,
      row.user_id, row.session_id, row.session_issued_at,
      sqlTimestamp(new Date(Date.now() + ttlSeconds * 1000)),
    ],
  );
  return token;
}

/** Take a live request or code. Deleting it decides who gets it, so it works once. */
async function take(kind: Kind, token: unknown, siteId: string): Promise<HandoffRow | null> {
  if (typeof token !== "string" || !CHALLENGE.test(token)) return null;
  const db = await getDb();
  const key = hash(token);
  const rows = await db.query<HandoffRow>(
    `SELECT site_id, api_key_id, return_url, code_challenge, user_id, session_id, session_issued_at
       FROM frontend_handoffs WHERE token_hash = ? AND kind = ? AND site_id = ? AND expires_at > ?`,
    [key, kind, siteId, sqlTimestamp()],
  );
  if (!rows[0]) return null;
  const deleted = await db.execute("DELETE FROM frontend_handoffs WHERE token_hash = ?", [key]);
  return deleted === 1 ? rows[0] : null;
}

/** Store a frontend's request. Returns null when the return address or challenge is not acceptable. */
export async function startHandoff(record: ApiKeyRecord, returnUrl: unknown, codeChallenge: unknown): Promise<string | null> {
  const target = canHandOff(record) ? handoffReturnUrl(returnUrl, record.frontendAccountUrl) : null;
  if (!target || typeof codeChallenge !== "string" || !CHALLENGE.test(codeChallenge)) return null;
  return store("request", HANDOFF_REQUEST_TTL_SECONDS, {
    site_id: record.siteId,
    api_key_id: record.id,
    return_url: target,
    code_challenge: codeChallenge,
    user_id: null,
    session_id: null,
    session_issued_at: null,
  });
}

/**
 * The address to send the browser back to, with a one-time code for its
 * session, or with `error=login_required` when there is none this key may
 * use. That answer is the same for a guest and for a staff account the key
 * does not allow. Null when the request is unknown, used or expired.
 */
export async function continueHandoff(
  siteId: string,
  request: unknown,
  session: SessionPayload | null,
  isStaff: (session: SessionPayload) => Promise<boolean>,
): Promise<string | null> {
  const row = await take("request", request, siteId);
  if (!row) return null;
  const record = await getApiKey(siteId, row.api_key_id);
  if (!record || record.revokedAt || !canHandOff(record)) return null;
  const url = new URL(row.return_url);
  const usable = session?.sid && session.siteId === siteId && (record.frontendStaff || !(await isStaff(session)));
  if (!usable) {
    url.searchParams.set("error", "login_required");
    return url.toString();
  }
  const code = await store("code", HANDOFF_CODE_TTL_SECONDS, {
    ...row,
    user_id: session.userId,
    session_id: session.sid!,
    session_issued_at: session.iat,
  });
  url.searchParams.set("code", code);
  return url.toString();
}

function verifierMatches(verifier: unknown, challenge: string): boolean {
  if (typeof verifier !== "string" || !VERIFIER.test(verifier)) return false;
  const actual = Buffer.from(createHash("sha256").update(verifier).digest("base64url"));
  const expected = Buffer.from(challenge);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/** Who a code was issued for, once its key and verifier are checked. A wrong try uses the code up. */
export async function takeHandoffCode(
  siteId: string,
  keyId: string,
  code: unknown,
  verifier: unknown,
): Promise<{ userId: string; sessionId: string; issuedAt: number } | null> {
  const row = await take("code", code, siteId);
  if (!row || row.api_key_id !== keyId || !row.user_id || !row.session_id) return null;
  if (!verifierMatches(verifier, row.code_challenge)) return null;
  return { userId: String(row.user_id), sessionId: String(row.session_id), issuedAt: Number(row.session_issued_at) };
}

/** A shopper token on an existing device session, ending when that session does. */
export function handoffToken(
  account: Omit<SessionPayload, "iat" | "fc" | "st">,
  keyId: string,
  issuedAt: number,
  staff: boolean,
): { shopperToken: string; expiresAt: string } {
  return {
    shopperToken: createShopperToken({ ...account, ...(staff ? { st: true } : {}) }, keyId, issuedAt),
    expiresAt: shopperTokenExpiry(issuedAt * 1000),
  };
}
