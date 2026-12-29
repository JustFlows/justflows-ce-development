// SPDX-License-Identifier: MIT

import type { NextFunction, Request, Response } from "express";

/**
 * Keeps the client's address on the request for as long as it runs.
 *
 * Express works out `req.ip` from the socket each time it is read, and a closed
 * socket has no address. When a browser drops a request while an earlier step
 * is still waiting (a session check, for example), a rate limiter after it gets
 * no key and throws. Mounted first, while the connection is still open.
 *
 * The property stays configurable: a frontend client replaces it with its
 * shopper's address (see frontend-client.ts).
 */
export function keepClientAddress(req: Request, _res: Response, next: NextFunction): void {
  const ip = req.ip;
  if (ip) Object.defineProperty(req, "ip", { value: ip, configurable: true, enumerable: true });
  next();
}
