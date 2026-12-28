// SPDX-License-Identifier: MIT

import type { NextFunction, Request, Response } from "express";
import { rateLimit } from "express-rate-limit";
import { API_KEY_TOKEN_PREFIX, recordApiKeyUse } from "../lib/auth/api-keys.js";
import {
  SHOPPER_AGENT_HEADER,
  SHOPPER_LOCALE_HEADER,
  SHOPPER_IP_HEADER,
  SHOPPER_TOKEN_HEADER,
  forwardedShopperAgent,
  forwardedShopperLocale,
  forwardedShopperIp,
  runWithFrontendLinks,
  staffTokenAllowed,
  verifyShopperToken,
} from "../lib/auth/frontend-shoppers.js";
import { getManageApiRateLimit } from "../lib/http/manage-api-settings.js";
import { auditLog } from "../lib/security/audit-log.js";
import { logSafe } from "../lib/security/log-safe.js";
import { clientIp } from "../lib/security/rate-limit.js";
import { sessionMatchesRequestSite } from "../lib/tenancy/access.js";
import { enforceQuota } from "../lib/tenancy/quotas.js";
import { bearerToken, ipAllowed, verifyRequestApiKey } from "./api-key-auth.js";

/**
 * Frontend clients: server-side headless frontends acting for shoppers.
 *
 * A request with `Authorization: Bearer jfk_…` whose key is a frontend client
 * (`frontendShoppers`) is checked here, once, before any route: the key must
 * be live, belong to this site, be called from one of its allowed addresses,
 * and come from a server (a browser `Origin` is refused, since the key is a
 * server secret). The request then runs as the shopper named by
 * `X-Justflows-Shopper`, or as a guest without it (see getSession). It sends
 * no cookie, so CSRF does not apply.
 *
 * `X-Justflows-Shopper-IP` replaces the frontend server's address for the
 * rest of the request, so per-address limits and the audit log see each
 * shopper rather than one server. The key's own allowlist still checks the
 * server's address (`keyCallerIp`), and the key's rate limit bounds the whole
 * frontend.
 *
 * Any other request, including a management key, passes through untouched.
 */

/** Requests this middleware refused, counted by frontendClientRefusalLimit. */
const refused = new WeakSet<Request>();

/** One answer for every refused key, so nothing tells a caller why. */
function deny(req: Request, res: Response): void {
  refused.add(req);
  res.status(401).json({ error: "Unauthorized" });
}

async function auditFailure(req: Request, siteId: string, keyId: string | null, reason: string): Promise<void> {
  if (!siteId) return;
  await auditLog({
    siteId,
    action: "apikey.auth_failed",
    outcome: "failure",
    target: keyId,
    ip: clientIp(req),
    userAgent: req.get("user-agent") ?? null,
    detail: `frontend client (${reason}): ${req.method} ${req.path.replace(/[\r\n]/g, "")}`.slice(0, 200),
  }).catch(() => undefined);
}

/** Runs from here on with the shopper's address as the request address. */
function useShopperAddress(req: Request, ip: string): void {
  Object.defineProperty(req, "ip", { value: ip, configurable: true, enumerable: true });
}

export async function resolveFrontendClient(req: Request, res: Response): Promise<boolean> {
  const token = bearerToken(req);
  if (!token?.startsWith(API_KEY_TOKEN_PREFIX)) return true;

  let verified;
  try {
    verified = await verifyRequestApiKey(req, token);
  } catch (err) {
    console.error("[justflows] frontend client verification error", JSON.stringify(logSafe(String(err))));
    deny(req, res);
    return false;
  }
  /** Unknown keys and management keys are for the routes' own checks. */
  if (!verified?.record.frontendShoppers) return true;

  const { record, owner, rejection } = verified;
  const connectionIp = clientIp(req);
  let reason: string | null = null;
  if (rejection) reason = rejection;
  else if (!sessionMatchesRequestSite(owner.siteId)) reason = "other site";
  else if (!ipAllowed(record, connectionIp)) reason = "address not allowed";
  else if (req.get("origin")) reason = "browser origin";
  else if (await enforceQuota("feature.api", owner.siteId, 0)) reason = "plan without API";
  if (reason) {
    await auditFailure(req, owner.siteId, record.id, reason);
    deny(req, res);
    return false;
  }

  /** Always verified: an empty or missing header never names a shopper. */
  const shopperHeader = req.get(SHOPPER_TOKEN_HEADER)?.trim() ?? "";
  const verifiedShopper = verifyShopperToken(shopperHeader, record.id);
  if (shopperHeader !== "" && (!verifiedShopper || (verifiedShopper.st && !record.frontendStaff))) {
    /** The frontend should forget this token and treat the shopper as signed out. */
    refused.add(req);
    res.status(401).json({ error: "Shopper session expired", code: "shopper_token_invalid" });
    return false;
  }

  /** A staff token only says who is signed in; any other request with it runs as a guest. */
  const shopper = verifiedShopper?.st && !staffTokenAllowed(req.method, req.originalUrl) ? null : verifiedShopper;

  req.frontendClient = {
    keyId: record.id,
    name: record.name,
    siteId: owner.siteId,
    accountUrl: record.frontendAccountUrl,
    rateLimitPerMin: record.rateLimitPerMin,
    connectionIp,
    shopperAgent: forwardedShopperAgent(req.get(SHOPPER_AGENT_HEADER)),
    staff: record.frontendStaff,
    shopper,
  };
  const shopperIp = forwardedShopperIp(req.get(SHOPPER_IP_HEADER));
  if (shopperIp) useShopperAddress(req, shopperIp);
  await recordApiKeyUse(record.id, connectionIp);
  return true;
}

/**
 * Everything after this runs with the frontend's account page as the target
 * of email links (frontendAccountLink), including mail a plugin sends while
 * handling the request, and with the shopper's language
 * (`X-Justflows-Shopper-Locale`) for the emails to them (#417).
 */
export function frontendClientAuth(req: Request, res: Response, next: NextFunction): void {
  resolveFrontendClient(req, res)
    .then((proceed) => {
      if (!proceed) return;
      const locale = req.frontendClient ? forwardedShopperLocale(req.get(SHOPPER_LOCALE_HEADER)) : null;
      runWithFrontendLinks(req.frontendClient?.accountUrl ?? null, () => { next(); }, locale);
    })
    .catch(next);
}

/**
 * The key's own ceiling per minute, or the site's management API default.
 * `express-rate-limit` so CodeQL recognises the limiter.
 */
/**
 * Refused frontend client requests per address, counted before the key is
 * looked up: a caller trying keys or shopper tokens is stopped after 60
 * refusals a minute. Accepted requests are not counted, so a busy frontend
 * server is bounded only by its key's own limit (frontendClientRateLimit).
 */
export const frontendClientRefusalLimit = rateLimit({
  windowMs: 60_000,
  limit: 60,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  skip: (req: Request) => !bearerToken(req)?.startsWith(API_KEY_TOKEN_PREFIX),
  skipSuccessfulRequests: true,
  requestWasSuccessful: (req: Request) => !refused.has(req),
  handler: (_req: Request, res: Response) => {
    if (!res.getHeader("Retry-After")) res.setHeader("Retry-After", "60");
    res.status(429).json({ error: "Too many requests" });
  },
});

export const frontendClientRateLimit = rateLimit({
  windowMs: 60_000,
  limit: async (req: Request) => {
    const own = req.frontendClient?.rateLimitPerMin;
    return typeof own === "number" && own > 0 ? own : getManageApiRateLimit();
  },
  standardHeaders: "draft-8",
  legacyHeaders: false,
  skip: (req: Request) => !req.frontendClient,
  keyGenerator: (req: Request) => `frontend-client:${req.frontendClient?.keyId ?? "none"}`,
  handler: (_req: Request, res: Response) => {
    if (!res.getHeader("Retry-After")) res.setHeader("Retry-After", "60");
    res.status(429).json({ error: "Too many requests" });
  },
});
