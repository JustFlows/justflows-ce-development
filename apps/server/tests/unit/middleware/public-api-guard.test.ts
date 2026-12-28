// SPDX-License-Identifier: MIT
import express from "express";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const VALID = "jfk_valid";
const mocks = vi.hoisted(() => ({
  settings: new Map<string, unknown>(),
  staff: false,
  keys: new Map<string, { record: Record<string, unknown>; owner: { userId: string; siteId: string; role: string }; rejection: string | null }>(),
  canRead: true,
  quotaBlock: false,
  sameSite: true,
  audits: [] as Array<{ action: string; target: string | null }>,
  used: [] as string[],
}));
vi.mock("../../../src/lib/settings/site-settings.js", () => ({
  getSiteId: async () => "site-a",
  getSiteSetting: async (_site: string, key: string) => mocks.settings.get(key) ?? null,
  getSiteSettings: async (_site: string, keys: string[]) => Object.fromEntries(keys.filter((key) => mocks.settings.has(key)).map((key) => [key, mocks.settings.get(key)])),
  setSiteSetting: async () => undefined,
}));
vi.mock("../../../src/lib/auth/auth-session.js", () => ({
  resolveSession: async () => (mocks.staff ? { userId: "u-1", siteId: "site-a", role: "editor", email: "e@example.test" } : null),
}));
vi.mock("../../../src/lib/auth/api-keys.js", () => ({
  API_KEY_TOKEN_PREFIX: "jfk_",
  verifyApiKey: async (token: string) => mocks.keys.get(token) ?? null,
  keyCan: async () => mocks.canRead,
  recordApiKeyUse: async (id: string) => void mocks.used.push(id),
}));
vi.mock("../../../src/lib/tenancy/access.js", () => ({ sessionMatchesRequestSite: () => mocks.sameSite }));
vi.mock("../../../src/lib/tenancy/quotas.js", () => ({ enforceQuota: async () => (mocks.quotaBlock ? { status: 403, error: "no", code: "x" } : null) }));
vi.mock("../../../src/lib/security/audit-log.js", () => ({
  auditLog: async (entry: { action: string; target: string | null }) => void mocks.audits.push({ action: entry.action, target: entry.target }),
}));

import { publicApiGuard } from "../../../src/middleware/public-api.js";
import { publicApiCors } from "../../../src/middleware/public-api-cors.js";
import { publicApiRateLimit } from "../../../src/middleware/public-api-rate-limit.js";
import { resetRateLimits } from "../../../src/lib/security/rate-limit.js";

let server: Server;
let base: string;

function key(overrides: Record<string, unknown> = {}, rejection: string | null = null) {
  return {
    record: { id: "key-1", allowedIps: [], allowedOrigins: [], rateLimitPerMin: null, scope: {}, ...overrides },
    owner: { userId: "u-2", siteId: "site-a", role: "administrator" },
    rejection,
  };
}

const get = (path = "/menus", headers: Record<string, string> = {}) => fetch(`${base}/api/v1${path}`, { headers });
const withToken = (headers: Record<string, string> = {}) => get("/menus", { authorization: `Bearer ${VALID}`, ...headers });

beforeAll(async () => {
  const app = express();
  app.set("trust proxy", true);
  /** Stands in for the frontend client middleware: the server's own address, kept apart from the shopper's. */
  app.use((req, _res, next) => {
    const connection = req.get("x-test-frontend-connection");
    if (connection) {
      req.frontendClient = { keyId: "key-1", name: "Storefront", siteId: "site-a", accountUrl: null, rateLimitPerMin: null, connectionIp: connection, shopperAgent: null, staff: false, shopper: null };
    }
    next();
  });
  app.use("/api/v1", publicApiGuard, publicApiCors, publicApiRateLimit);
  app.get("/api/v1/menus", (req, res) => res.json({ ok: true, token: req.publicApiKey?.id ?? null }));
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve()))));

beforeEach(() => {
  resetRateLimits();
  mocks.settings = new Map();
  mocks.staff = false;
  mocks.keys = new Map([[VALID, key()]]);
  mocks.canRead = true;
  mocks.quotaBlock = false;
  mocks.sameSite = true;
  mocks.audits = [];
  mocks.used = [];
});

describe("public API off", () => {
  it("answers 404 to anonymous callers and serves staff", async () => {
    expect((await get()).status).toBe(404);
    expect((await withToken()).status).toBe(404);
    mocks.staff = true;
    expect((await get()).status).toBe(200);
  });

  it("answers a preflight with 404 too", async () => {
    expect((await fetch(`${base}/api/v1/menus`, { method: "OPTIONS" })).status).toBe(404);
  });
});

describe("public API public", () => {
  beforeEach(() => mocks.settings.set("public_api_mode", "public"));

  it("serves everyone with CORS for any origin, as before", async () => {
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
  });

  it("limits anonymous callers per address to 120 a minute", async () => {
    for (let i = 0; i < 120; i++) expect((await get()).status).toBe(200);
    const limited = await get();
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBe("60");
  });

  it("echoes only allowed origins once a list is set", async () => {
    mocks.settings.set("public_api_allowed_origins", ["https://shop.example.com"]);
    const allowed = await get("/menus", { origin: "https://shop.example.com" });
    expect(allowed.headers.get("access-control-allow-origin")).toBe("https://shop.example.com");
    expect(allowed.headers.get("vary")).toContain("Origin");
    const other = await get("/menus", { origin: "https://evil.example" });
    expect(other.status).toBe(200);
    expect(other.headers.get("access-control-allow-origin")).toBeNull();
  });
});

describe("public API restricted (justflows-ce#406)", () => {
  beforeEach(() => mocks.settings.set("public_api_mode", "restricted"));

  it("refuses anonymous callers and unknown tokens with the same 404 as off", async () => {
    const anonymous = await get();
    expect(anonymous.status).toBe(404);
    expect(await anonymous.json()).toEqual({ error: "Not found" });
    expect((await get("/menus", { authorization: "Bearer jfk_unknown" })).status).toBe(404);
  });

  it("serves a valid read token and counts its use", async () => {
    const res = await withToken();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, token: "key-1" });
    expect(mocks.used).toEqual(["key-1"]);
  });

  it("still serves staff sessions, for preview", async () => {
    mocks.staff = true;
    expect((await get()).status).toBe(200);
  });

  it.each([
    ["revoked", () => mocks.keys.set(VALID, key({}, "revoked"))],
    ["without content:read", () => { mocks.canRead = false; }],
    ["of another site", () => { mocks.sameSite = false; }],
    ["on a plan without API access", () => { mocks.quotaBlock = true; }],
    ["with a content type scope", () => mocks.keys.set(VALID, key({ scope: { contentTypes: ["page"] } }))],
    ["with an owner scope", () => mocks.keys.set(VALID, key({ scope: { ownership: "self" } }))],
    ["from an address its key does not allow", () => mocks.keys.set(VALID, key({ allowedIps: ["203.0.113.7"] }))],
    ["from an origin its key does not allow", () => mocks.keys.set(VALID, key({ allowedOrigins: ["https://shop.example.com"] }))],
  ])("refuses a token %s, and audits it", async (_label, arrange) => {
    arrange();
    const res = await withToken({ origin: "https://evil.example" });
    expect(res.status).toBe(404);
    expect(mocks.audits).toEqual([{ action: "apikey.auth_failed", target: "key-1" }]);
    expect(mocks.used).toEqual([]);
  });

  it("accepts a site-scoped key, which keyCan checks", async () => {
    mocks.keys.set(VALID, key({ scope: { siteIds: ["site-a"] } }));
    expect((await withToken()).status).toBe(200);
  });

  it("applies the site's IP allowlist, CIDR ranges included", async () => {
    mocks.settings.set("public_api_allowed_ips", ["198.51.100.0/24"]);
    expect((await withToken({ "x-forwarded-for": "198.51.100.20" })).status).toBe(200);
    expect((await withToken({ "x-forwarded-for": "203.0.113.9" })).status).toBe(404);
  });

  it("matches a key's own address list by range too", async () => {
    mocks.keys.set(VALID, key({ allowedIps: ["198.51.100.0/24"] }));
    expect((await withToken({ "x-forwarded-for": "198.51.100.20" })).status).toBe(200);
  });

  it("limits per token, not per address, with the key's or the site's ceiling", async () => {
    mocks.keys.set(VALID, key({ rateLimitPerMin: 3 }));
    for (let i = 0; i < 3; i++) expect((await withToken()).status).toBe(200);
    expect((await withToken()).status).toBe(429);
    resetRateLimits();
    mocks.keys.set(VALID, key());
    mocks.settings.set("public_api_token_rate_limit", 2);
    for (let i = 0; i < 2; i++) expect((await withToken()).status).toBe(200);
    expect((await withToken()).status).toBe(429);
  });

  it("answers a preflight so browsers can send the token", async () => {
    const res = await fetch(`${base}/api/v1/menus`, { method: "OPTIONS", headers: { origin: "https://shop.example.com" } });
    expect(res.status).toBe(204);
    expect(res.headers.get("access-control-allow-headers")).toContain("Authorization");
  });
});

describe("a frontend client's read token", () => {
  it("checks the key's allowlist against the frontend server, never the forwarded shopper address", async () => {
    mocks.settings.set("public_api_mode", "restricted");
    mocks.keys = new Map([[VALID, key({ allowedIps: ["10.0.0.5"] })]]);
    const fromServer = await withToken({ "x-forwarded-for": "203.0.113.9", "x-test-frontend-connection": "10.0.0.5" });
    expect(fromServer.status).toBe(200);
    const shopperAddress = await withToken({ "x-forwarded-for": "10.0.0.5", "x-test-frontend-connection": "203.0.113.9" });
    expect(shopperAddress.status).toBe(404);
  });
});
