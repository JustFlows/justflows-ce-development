// SPDX-License-Identifier: MIT

import type { NextFunction, Request, Response } from "express";
import { PUBLIC_API_DEFAULT_TOKEN_RATE_LIMIT } from "../lib/http/public-api-access.js";
import { clientIp, consumeRateLimit } from "../lib/security/rate-limit.js";

const WINDOW_MS = 60_000;
const MAX_REQUESTS = 120;

/**
 * The counter and ceiling of one public API request. A request admitted with
 * a read token (justflows-ce#406) counts against that token: a frontend server
 * sends all its visitors' requests from one address, so a per-address limit
 * would throttle the whole site. Its ceiling is the key's own limit, else the
 * site's per-token default. Everyone else counts per address.
 */
export function publicApiRateBucket(req: Request): { key: string; limit: number } {
  const token = req.publicApiKey;
  if (token) {
    return { key: `v1:key:${token.id}`, limit: token.rateLimitPerMin ?? req.publicApiPolicy?.tokenRateLimitPerMin ?? PUBLIC_API_DEFAULT_TOKEN_RATE_LIMIT };
  }
  return { key: `v1:${clientIp(req)}`, limit: MAX_REQUESTS };
}

/** Whether the request fits its ceiling; answers 429 itself when it does not. */
export function consumePublicApiRate(req: Request, res: Response, errorBody: unknown = { error: "Too many requests" }): boolean {
  const bucket = publicApiRateBucket(req);
  if (consumeRateLimit(bucket.key, bucket.limit, WINDOW_MS)) return true;
  res.setHeader("Retry-After", "60");
  res.status(429).json(errorBody);
  return false;
}

/** Cheap ceiling so a public catalog crawl cannot flood the origin. */
export function publicApiRateLimit(req: Request, res: Response, next: NextFunction): void {
  if (req.method === "OPTIONS") {
    next();
    return;
  }
  if (consumePublicApiRate(req, res)) next();
}
