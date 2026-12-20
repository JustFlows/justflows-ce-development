// SPDX-License-Identifier: MIT
import express from "express";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { PluginHttpRouter } from "@justflows/plugin-api";
import type { PluginHttpRequest } from "@justflows/sdk";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  router: null as unknown,
  settings: new Map<string, unknown>(),
  staff: false,
  validToken: true,
  seen: [] as Array<{ session: unknown; authorization: string | undefined }>,
}));

vi.mock("../../../src/lib/plugins/plugin-runtime.js", () => ({
  ensurePluginRuntime: async () => undefined,
  getPluginLoader: () => ({ httpRouter: mocks.router, getPlugin: () => ({ manifest: { permissions: [] } }) }),
}));
vi.mock("../../../src/lib/auth/auth-session.js", () => ({
  resolveSession: async () => (mocks.staff ? { userId: "u-1", siteId: "site-a", role: "administrator", email: "a@example.test" } : null),
}));
vi.mock("../../../src/lib/i18n/languages-db.js", () => ({ getActiveLocaleCodes: async () => ["en"], getDefaultLocale: async () => "en" }));
vi.mock("../../../src/lib/tenancy/access.js", () => ({
  sessionMatchesRequestSite: () => true,
  isInstallationRootRequest: () => false,
  isPlatformOperator: async () => false,
}));
vi.mock("../../../src/lib/auth/access-policy.js", () => ({
  getEffectiveAccess: async () => ({ roles: ["administrator"], capabilities: [], policy: { scopes: {} } }),
}));
vi.mock("../../../src/lib/tenancy/quotas.js", () => ({ enforceQuota: async () => null, listMeterDefinitions: () => [] }));
vi.mock("../../../src/lib/tenancy/plugin-holds.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/lib/tenancy/plugin-holds.js")>()),
  pluginHoldForSite: async () => null,
}));
vi.mock("../../../src/lib/settings/site-settings.js", () => ({
  getSiteId: async () => "site-a",
  getSiteSetting: async (_site: string, key: string) => mocks.settings.get(key) ?? null,
  getSiteSettings: async (_site: string, keys: string[]) => Object.fromEntries(keys.filter((key) => mocks.settings.has(key)).map((key) => [key, mocks.settings.get(key)])),
  setSiteSetting: async () => undefined,
}));
vi.mock("../../../src/lib/auth/api-keys.js", () => ({
  API_KEY_TOKEN_PREFIX: "jfk_",
  verifyApiKey: async (token: string) =>
    token === "jfk_read" && mocks.validToken
      ? { record: { id: "key-1", allowedIps: [], allowedOrigins: [], rateLimitPerMin: 2, scope: {}, capabilities: ["content:read"] }, owner: { userId: "u-2", siteId: "site-a", role: "administrator" }, rejection: null }
      : null,
  keyCan: async () => true,
  recordApiKeyUse: async () => undefined,
}));
vi.mock("../../../src/lib/security/audit-log.js", () => ({ auditLog: async () => undefined }));

import { dispatchPluginHttp } from "../../../src/lib/plugins/plugin-http.js";
import { resetRateLimits } from "../../../src/lib/security/rate-limit.js";
import { runWithTenant, type TenantRequestContext } from "../../../src/lib/tenancy/context.js";

const context: TenantRequestContext = {
  tenantId: "ws-a",
  siteId: "site-a",
  hostname: "a.example.test",
  userMode: "isolated",
  databaseMode: "current",
  rootSite: false,
  activePluginIds: new Set(["justflows.shop"]),
  networkPluginIds: new Set(),
};
let server: Server;
let base: string;

beforeAll(async () => {
  const router = new PluginHttpRouter();
  mocks.router = router;
  const handler = async (req: PluginHttpRequest) => {
    mocks.seen.push({ session: req.session, authorization: req.headers["authorization"] });
    return { body: { ok: true } };
  };
  router.register("justflows.shop", "GET", "v1/catalog", handler, { publicApi: true, structuredErrors: true });
  router.register("justflows.shop", "GET", "open", handler);
  const app = express();
  app.use((req, res, next) => runWithTenant(context, () => dispatchPluginHttp(req, res, next)));
  app.use((_req, res) => res.status(404).json({ error: "fallthrough" }));
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve()))));

beforeEach(() => {
  resetRateLimits();
  mocks.settings = new Map();
  mocks.staff = false;
  mocks.validToken = true;
  mocks.seen = [];
});

const catalog = (headers: Record<string, string> = {}) => fetch(`${base}/ext/justflows.shop/v1/catalog`, { headers });

describe("plugin routes behind the public API (justflows-ce#406)", () => {
  it("answers 404 in the plugin's error shape while the public API is off, without reaching the handler", async () => {
    const res = await catalog();
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: { code: "not_found", message: "Not found" } });
    expect(mocks.seen).toEqual([]);
  });

  it("leaves routes without the option alone", async () => {
    expect((await fetch(`${base}/ext/justflows.shop/open`)).status).toBe(200);
  });

  it("serves everyone when the public API is public, with its CORS headers", async () => {
    mocks.settings.set("public_api_mode", "public");
    const res = await catalog();
    expect(res.status).toBe(200);
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
  });

  it("serves only a read token when restricted, as an anonymous caller", async () => {
    mocks.settings.set("public_api_mode", "restricted");
    expect((await catalog()).status).toBe(404);
    expect((await catalog({ authorization: "Bearer jfk_other" })).status).toBe(404);
    const res = await catalog({ authorization: "Bearer jfk_read" });
    expect(res.status).toBe(200);
    expect(mocks.seen).toEqual([{ session: null, authorization: undefined }]);
  });

  it("serves staff sessions in every mode", async () => {
    mocks.staff = true;
    expect((await catalog()).status).toBe(200);
  });

  it("applies the token's rate limit, answered in the plugin's error shape", async () => {
    mocks.settings.set("public_api_mode", "restricted");
    const headers = { authorization: "Bearer jfk_read" };
    expect((await catalog(headers)).status).toBe(200);
    expect((await catalog(headers)).status).toBe(200);
    const limited = await catalog(headers);
    expect(limited.status).toBe(429);
    expect(await limited.json()).toEqual({ error: { code: "rate_limited", message: "Too many requests" } });
  });
});
