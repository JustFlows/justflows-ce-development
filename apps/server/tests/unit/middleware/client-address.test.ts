// SPDX-License-Identifier: MIT
import { readFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { rateLimit } from "express-rate-limit";
import { describe, expect, it } from "vitest";
import { keepClientAddress } from "../../../src/middleware/client-address.js";

/** Drops a request while a step before the rate limiter still waits, and gives what the limiter did. */
async function dropped(keep: boolean): Promise<{ error: unknown; ip: string | undefined }> {
  const app = express();
  if (keep) app.use(keepClientAddress);
  let arrived = (): void => undefined;
  const waiting = new Promise<void>((resolve) => { arrived = resolve; });
  app.use((_req, res, next) => {
    res.once("close", () => setImmediate(() => next()));
    arrived();
  });
  app.use(rateLimit({ windowMs: 60_000, limit: 10, standardHeaders: "draft-8", legacyHeaders: false, validate: false }));
  const outcome = new Promise<{ error: unknown; ip: string | undefined }>((resolve) => {
    app.use((req: express.Request) => resolve({ error: null, ip: req.ip }));
    app.use((error: unknown, req: express.Request, _res: express.Response, _next: express.NextFunction) => resolve({ error, ip: req.ip }));
  });
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const request = http.get({ host: "127.0.0.1", port: (server.address() as AddressInfo).port });
  request.on("error", () => undefined);
  await waiting;
  request.destroy();
  try {
    return await outcome;
  } finally {
    server.close();
  }
}

describe("keepClientAddress", () => {
  it("lets a rate limiter count a request its browser dropped", async () => {
    expect(await dropped(true)).toEqual({ error: null, ip: "127.0.0.1" });
  });

  it("is needed: without it the limiter throws on a dropped request", async () => {
    expect((await dropped(false)).error).toMatchObject({ code: "ERR_INVALID_ARG_TYPE" });
  });

  it("leaves the address replaceable, and unset when there is none", () => {
    const req = { ip: "203.0.113.7" } as express.Request;
    keepClientAddress(req, {} as express.Response, () => undefined);
    Object.defineProperty(req, "ip", { value: "198.51.100.4", configurable: true });
    expect(req.ip).toBe("198.51.100.4");
    const none = {} as express.Request;
    keepClientAddress(none, {} as express.Response, () => undefined);
    expect("ip" in none).toBe(false);
  });

  it("is mounted first in server.ts, after trust proxy is set", () => {
    const source = readFileSync(new URL("../../../src/server.ts", import.meta.url), "utf8").split("export function createApp()")[1] ?? "";
    const mounted = source.indexOf("app.use(keepClientAddress)");
    expect(mounted).toBeGreaterThan(source.indexOf('app.set("trust proxy"'));
    expect(mounted).toBe(source.indexOf("app.use("));
  });
});
