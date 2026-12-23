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
 * frontend client can never act with staff rights.
 */

export const SHOPPER_TOKEN_PREFIX = "jfs_";
/** The shopper token a frontend client sends for a signed-in shopper. */
export const SHOPPER_TOKEN_HEADER = "x-justflows-shopper";
/** The shopper's own address, so per-address limits and audit see the shopper, not the frontend server. */
export const SHOPPER_IP_HEADER = "x-justflows-shopper-ip";
/** The shopper's browser, recorded on the device session. */
export const SHOPPER_AGENT_HEADER = "x-justflows-shopper-agent";

/** Request headers that belong to the frontend client exchange and never reach plugin code. */
export const FRONTEND_CLIENT_HEADERS: readonly string[] = [SHOPPER_TOKEN_HEADER, SHOPPER_IP_HEADER, SHOPPER_AGENT_HEADER];

/** Issue a shopper token for a device session opened by frontend client `keyId`. */
export function createShopperToken(payload: Omit<SessionPayload, "iat" | "fc">, keyId: string): string {
  return `${SHOPPER_TOKEN_PREFIX}${createSessionToken({ ...payload, fc: keyId })}`;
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

/** When a token issued now stops working: the same lifetime as the session cookie. */
export function shopperTokenExpiry(issuedAtMs = Date.now()): string {
  return new Date(issuedAtMs + 14 * 24 * 60 * 60 * 1000).toISOString();
}

/** A forwarded shopper address, only when it is a well-formed IP address. */
export function forwardedShopperIp(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const ip = value.trim();
  return ip.length <= 64 && isIP(ip) ? ip : null;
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

const frontendLinks = new AsyncLocalStorage<{ accountUrl: string }>();

/** Run the rest of a frontend client's request with its account page as the target of email links. */
export function runWithFrontendLinks<T>(accountUrl: string | null, fn: () => T): T {
  return accountUrl ? frontendLinks.run({ accountUrl }, fn) : fn();
}

/** The account page of the frontend client that made this request, or null outside such a request. */
export function frontendAccountUrl(): string | null {
  return frontendLinks.getStore()?.accountUrl ?? null;
}

/**
 * The link an email sent during this request uses for a member, when a
 * frontend client made the request: its account page with `action` and, for a
 * password or confirm link, `token`. Null outside such a request.
 */
export function frontendAccountLink(action: FrontendAccountAction, token?: string): string | null {
  const store = frontendLinks.getStore();
  if (!store) return null;
  const url = new URL(store.accountUrl);
  url.searchParams.set("action", action);
  if (token) url.searchParams.set("token", token);
  return url.toString();
}
