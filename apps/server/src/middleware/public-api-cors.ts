// SPDX-License-Identifier: MIT

import type { NextFunction, Request, Response } from "express";
import type { PublicApiPolicy } from "../lib/http/public-api-access.js";

/**
 * CORS headers of the public API. With no allowed origins configured, any
 * origin may read (`*`, no credentials), as before justflows-ce#406. With a
 * list, only those origins get `Access-Control-Allow-Origin`, echoed with
 * `Vary: Origin`. This is browser hygiene only: CORS never stops a server or
 * a script from calling, so access control is the restricted mode's token.
 */
export function setPublicApiCorsHeaders(req: Request, res: Response, allowedOrigins: readonly string[]): void {
  if (allowedOrigins.length === 0) {
    res.setHeader("Access-Control-Allow-Origin", "*");
  } else {
    res.append("Vary", "Origin");
    const origin = req.get("origin");
    if (origin && allowedOrigins.includes(origin)) res.setHeader("Access-Control-Allow-Origin", origin);
  }
  res.setHeader("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
  res.setHeader("Access-Control-Max-Age", "86400");
  res.setHeader("Access-Control-Expose-Headers", "X-RateLimit-Remaining");
}

/**
 * Public `/api/v1` is consumed by separate frontends. Runs after the guard,
 * which put the site's policy on the request. Preview (`?preview=1`) still
 * uses the session cookie on the same origin.
 */
export function publicApiCors(req: Request, res: Response, next: NextFunction): void {
  setPublicApiCorsHeaders(req, res, (req.publicApiPolicy as PublicApiPolicy | undefined)?.allowedOrigins ?? []);
  if (req.method === "OPTIONS") {
    res.status(204).end();
    return;
  }
  next();
}
