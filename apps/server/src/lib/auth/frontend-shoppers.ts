// SPDX-License-Identifier: MIT

import { AsyncLocalStorage } from "node:async_hooks";
import { isIP } from "node:net";
import { createSessionToken, verifySessionToken, type SessionPayload } from "./session.js";

/**
 * Shopper sessions for server-side headless frontends.
 *
 * A frontend client is an API key with `frontendShoppers` set (see
 * api-keys.ts). Its server signs a shopper in through `POST /api/auth/login`
 * with `Authorization: Bearer jfk_…` and gets a shopper token back instead of
 * the `jf_session` cookie. On later calls it sends the key again plus
 * `X-Justflows-Shopper: jfs_…`, and the request then runs as that shopper
 * everywhere a cookie session works: core account routes and plugin routes
 * such as the Shop basket, checkout, orders, returns and account.
 *
 * The token is the same signed session payload as the cookie, bound to a
 * normal device session (so the shopper sees and revokes it like any other
 * device) and to the key that signed it in (`fc`). It is refused as a cookie,
 * refused with any other key, and refused for an account that is staff, so a
 * frontend client can never act with staff rights. The one exception only
 * identifies: when the key allows it, a token from the session handoff
 * (frontend-handoff.ts) names a signed-in staff account on STAFF_TOKEN_ROUTES.
 */

export const SHOPPER_TOKEN_PREFIX = "jfs_";
/** The shopper token a frontend client sends for a signed-in shopper. */
export const SHOPPER_TOKEN_HEADER = "x-justflows-shopper";
/** The shopper's own address, so per-address limits and audit see the shopper, not the frontend server. */
export const SHOPPER_IP_HEADER = "x-justflows-shopper-ip";
/** The shopper's browser, recorded on the device session. */
export const SHOPPER_AGENT_HEADER = "x-justflows-shopper-agent";

/** The shopper's language as a BCP 47 tag, for the emails sent during the request and their links (#417). */
export const SHOPPER_LOCALE_HEADER = "x-justflows-shopper-locale";
/**
 * Request headers that belong to the frontend client exchange and never reach plugin code as the
 * caller sent them. Plugin routes do get the language of an admitted frontend client, once checked.
 */
export const FRONTEND_CLIENT_HEADERS: readonly string[] = [SHOPPER_TOKEN_HEADER, SHOPPER_IP_HEADER, SHOPPER_AGENT_HEADER, SHOPPER_LOCALE_HEADER];

/**
 * The only routes a staff token works on: who is signed in, and signing out.
 * Everywhere else its request is a guest's, so no admin, management or plugin
 * route ever runs with staff rights for a frontend.
 */
const STAFF_TOKEN_ROUTES: ReadonlySet<string> = new Set(["GET /api/auth/me", "POST /api/auth/logout"]);

/**
 * Whether a staff token may name its account on this request.
 * @param method the request method
 * @param url the request's original URL, whose query is ignored
 */
export function staffTokenAllowed(method: string, url: string): boolean {
  return STAFF_TOKEN_ROUTES.has(`${method.toUpperCase()} ${url.split("?", 1)[0]}`);
}

/**
 * Issue a shopper token for a device session of frontend client `keyId`.
 * `issuedAt` (seconds) is the age of a session that already existed.
 */
export function createShopperToken(payload: Omit<SessionPayload, "iat" | "fc">, keyId: string, issuedAt?: number): string {
  return `${SHOPPER_TOKEN_PREFIX}${createSessionToken({ ...payload, fc: keyId }, issuedAt)}`;
}

/**
 * The session a shopper token carries, or null when it is malformed, expired,
 * or was issued to another frontend client. Revocation and the staff check
 * happen later, in resolveSession, against the database.
 */
export function verifyShopperToken(token: string, keyId: string): SessionPayload | null {
  if (!token.startsWith(SHOPPER_TOKEN_PREFIX)) return null;
  const payload = verifySessionToken(token.slice(SHOPPER_TOKEN_PREFIX.length));
  if (payload?.fc !== keyId) return null;
  return payload;
}

/** How long a token works, in seconds: the same lifetime as the session cookie. */
const TOKEN_TTL_SECONDS = 14 * 24 * 60 * 60;

/** How long after it began a session can still be renewed, in seconds. */
export const MAX_SESSION_SECONDS = 90 * 24 * 60 * 60;

/** When a token issued now stops working. */
export function shopperTokenExpiry(issuedAtMs = Date.now()): string {
  return new Date(issuedAtMs + TOKEN_TTL_SECONDS * 1000).toISOString();
}

/**
 * A fresh token on the same device session, for a shopper who is still
 * active: it works for the full lifetime again, but never past
 * MAX_SESSION_SECONDS after the session began.
 * @param session the current token's session, already checked against the database
 * @param now the current time in milliseconds; for tests
 */
export function renewShopperToken(session: SessionPayload, keyId: string, now = Date.now()): { shopperToken: string; expiresAt: string } {
  const { iat, fc: _fc, ...payload } = session;
  const since = session.since ?? iat;
  /** A token's age decides when it ends, so near the limit it is issued as an older one. */
  const issuedAt = Math.max(iat, Math.min(Math.floor(now / 1000), since + MAX_SESSION_SECONDS - TOKEN_TTL_SECONDS));
  return { shopperToken: createShopperToken({ ...payload, since }, keyId, issuedAt), expiresAt: shopperTokenExpiry(issuedAt * 1000) };
}

/** A forwarded shopper address, only when it is a well-formed IP address. */
export function forwardedShopperIp(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const ip = value.trim();
  return ip.length <= 64 && isIP(ip) ? ip : null;
}

/**
 * A forwarded shopper language: a well-formed BCP 47 tag such as `en-NL`, in
 * its canonical case, or null for anything else.
 */
export function forwardedShopperLocale(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const tag = value.trim();
  if (tag.length > 35 || !/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8}){0,3}$/.test(tag)) return null;
  try {
    return Intl.getCanonicalLocales(tag)[0] ?? null;
  } catch {
    return null;
  }
}

/** A forwarded shopper user agent, trimmed to what the device session stores. */
export function forwardedShopperAgent(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const agent = value.replace(/[\r\n]/g, " ").trim();
  return agent ? agent.slice(0, 255) : null;
}

/**
 * The frontend's account page, where every email sent for a frontend client's
 * request links instead of a page on this site, so shoppers never see the
 * backend's address. `https`, or `http` for a loopback host; no user name,
 * password or fragment. Null when the value is not such an address.
 */
export function normalizeFrontendAccountUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 500) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  const loopback = url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) return null;
  if (url.username || url.password || url.hash) return null;
  return url.toString();
}

/** What a link from an email asks the frontend's account page to do. */
export type FrontendAccountAction = "reset-password" | "set-password" | "sign-in" | "confirm-email";

const frontendLinks = new AsyncLocalStorage<{ accountUrl: string | null; locale: string | null }>();

/**
 * Run the rest of a frontend client's request with its account page as the
 * target of email links, and the shopper's language for the emails to them.
 * @param accountUrl the client's account page, or null when it has none
 * @param fn the rest of the request
 * @param locale the shopper's language (`X-Justflows-Shopper-Locale`), or null
 */
export function runWithFrontendLinks<T>(accountUrl: string | null, fn: () => T, locale: string | null = null): T {
  return accountUrl || locale ? frontendLinks.run({ accountUrl, locale }, fn) : fn();
}

/** The shopper's language for this frontend client request, or null (#417). */
export function frontendShopperLocale(): string | null {
  return frontendLinks.getStore()?.locale ?? null;
}

/** The account page of the frontend client that made this request, or null outside such a request. */
export function frontendAccountUrl(): string | null {
  return frontendLinks.getStore()?.accountUrl ?? null;
}

/**
 * The link an email sent during this request uses for a member, when a
 * frontend client made the request: its account page with `action`, for a
 * password or confirm link `token`, and the shopper's `locale` when the client
 * sent one. Null outside such a request.
 */
export function frontendAccountLink(action: FrontendAccountAction, token?: string): string | null {
  const store = frontendLinks.getStore();
  if (!store?.accountUrl) return null;
  const url = new URL(store.accountUrl);
  url.searchParams.set("action", action);
  if (token) url.searchParams.set("token", token);
  /** The shopper's language, so the frontend opens its account page in it (#417). */
  if (store.locale) url.searchParams.set("locale", store.locale);
  return url.toString();
}

/**
 * The name and username a member email shows. A frontend client makes up
 * the username and its members never see it, so for its requests the email
 * leaves the username out, and the name too unless the member gave one (#417).
 * @param user the account's stored name and username
 * @param frontend whether a frontend client made the request
 */
export function memberMailNames(user: { display_name?: unknown; username?: unknown }, frontend: boolean): { displayName: string; username: string } {
  const username = typeof user.username === "string" ? user.username : "";
  const name = typeof user.display_name === "string" ? user.display_name.trim() : "";
  if (frontend) return { displayName: name === username ? "" : name, username: "" };
  return { displayName: name || username, username };
}
