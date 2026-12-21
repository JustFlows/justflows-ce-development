// SPDX-License-Identifier: MIT
import express from "express";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { PluginHttpRouter } from "@justflows/plugin-api";
import type { PluginHttpRequest } from "@justflows/sdk";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  router: null as unknown,
  permissions: new Map<string, string[]>(),
  held: new Map<string, { pluginId: string; reason: string | null; actionPath: string | null }>(),
  operator: false,
  rootRequest: false,
  seen: [] as Array<{ site: PluginHttpRequest["site"]; ranAs: string | undefined; operator: boolean | undefined }>,
  mainSiteRuns: 0,
}));

vi.mock("../../../src/lib/plugins/plugin-runtime.js", () => ({
  ensurePluginRuntime: async () => undefined,
  getPluginLoader: () => ({
    httpRouter: mocks.router,
    getPlugin: (id: string) => ({ manifest: { permissions: mocks.permissions.get(id) ?? [] } }),
  }),
}));
vi.mock("../../../src/lib/auth/auth-session.js", () => ({
  resolveSession: async () => ({ userId: "u-1", siteId: "site-a", role: "administrator", email: "a@example.com" }),
}));
vi.mock("../../../src/lib/i18n/languages-db.js", () => ({ getActiveLocaleCodes: async () => ["en"], getDefaultLocale: async () => "en" }));
vi.mock("../../../src/lib/tenancy/access.js", () => ({
  sessionMatchesRequestSite: () => true,
  isInstallationRootRequest: () => mocks.rootRequest,
  isPlatformOperator: async () => mocks.operator,
}));
vi.mock("../../../src/lib/auth/access-policy.js", () => ({
  getEffectiveAccess: async () => ({ roles: ["administrator"], capabilities: [], policy: { scopes: {} } }),
}));
vi.mock("../../../src/lib/tenancy/quotas.js", () => ({ enforceQuota: async () => null, listMeterDefinitions: () => [] }));
vi.mock("../../../src/lib/tenancy/plugin-holds.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/lib/tenancy/plugin-holds.js")>()),
  pluginHoldForSite: async (_siteId: string, pluginId: string) => mocks.held.get(pluginId) ?? null,
}));
vi.mock("../../../src/lib/plugins/plugin-call-site.js", () => ({
  runAsMainSite: async <T>(fn: () => Promise<T>) => {
    mocks.mainSiteRuns++;
    const { runWithTenant, getTenantContext } = await import("../../../src/lib/tenancy/context.js");
    return runWithTenant({ ...getTenantContext()!, siteId: "root-site", tenantId: "ws-root", rootSite: true }, fn);
  },
}));

import { dispatchPluginHttp } from "../../../src/lib/plugins/plugin-http.js";
import { getTenantContext, runWithTenant, type TenantRequestContext } from "../../../src/lib/tenancy/context.js";

let context: TenantRequestContext;
let server: Server;
let base: string;

beforeAll(async () => {
  const router = new PluginHttpRouter();
  mocks.router = router;
  const handler = async (req: PluginHttpRequest) => {
    mocks.seen.push({ site: req.site, ranAs: getTenantContext()?.siteId, operator: req.session?.platformOperator });
    return { body: { ok: true } };
  };
  router.register("justflows.store", "GET", "catalog", handler);
  router.register("justflows.review", "GET", "form", handler, { network: true });
  router.register("justflows.review", "GET", "queue", handler);
  router.register("justflows.store", "GET", "out", async () => ({ externalRedirect: "https://shop.example/p/1?ref=mk" }));
  router.register("justflows.store", "GET", "out-moved", async () => ({ externalRedirect: "https://shop.example/p/1", status: 307 }));
  router.register("justflows.store", "GET", "out-bad", async () => ({ externalRedirect: "javascript:alert(1)" }));
  router.register("justflows.store", "GET", "out-both", async () => ({ redirect: "/thanks", externalRedirect: "https://shop.example/" }));
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => runWithTenant(context, () => dispatchPluginHttp(req, res, next)));
  app.use((_req, res) => res.status(404).json({ error: "not found" }));
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve()))));

beforeEach(() => {
  context = {
    tenantId: "ws-a",
    siteId: "site-a",
    hostname: "a.example.test",
    userMode: "isolated",
    databaseMode: "current",
    rootSite: false,
    activePluginIds: new Set(["justflows.store"]),
    networkPluginIds: new Set(["justflows.review"]),
  };
  mocks.permissions = new Map([["justflows.review", ["platform:network", "platform:tenancy"]]]);
  mocks.held = new Map();
  mocks.operator = false;
  mocks.rootRequest = false;
  mocks.seen = [];
  mocks.mainSiteRuns = 0;
});

describe("workspace plugin holds on plugin routes", () => {
  it("serves an active plugin with no hold", async () => {
    expect((await fetch(`${base}/ext/justflows.store/catalog`)).status).toBe(200);
  });

  it("refuses a held plugin's routes with plugin_held and never reaches the handler", async () => {
    mocks.held.set("justflows.store", { pluginId: "justflows.store", reason: "Verify first", actionPath: "/admin/plugins/justflows.review" });
    const res = await fetch(`${base}/ext/justflows.store/catalog`);
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: "plugin_held", actionPath: "/admin/plugins/justflows.review", error: "Verify first" });
    expect(mocks.seen).toHaveLength(0);
  });
});

describe("network routes", () => {
  it("serve a main-site plugin on a site that has not activated it, with the main site's storage", async () => {
    const res = await fetch(`${base}/ext/justflows.review/form`);
    expect(res.status).toBe(200);
    expect(mocks.mainSiteRuns).toBe(1);
    expect(mocks.seen[0]).toEqual({ site: { siteId: "site-a", tenantId: "ws-a", rootSite: false }, ranAs: "root-site", operator: undefined });
  });

  it("keep the plugin's other routes off that site", async () => {
    expect((await fetch(`${base}/ext/justflows.review/queue`)).status).toBe(404);
    expect(mocks.seen).toHaveLength(0);
  });

  it("need platform:network", async () => {
    mocks.permissions.set("justflows.review", ["platform:tenancy"]);
    expect((await fetch(`${base}/ext/justflows.review/form`)).status).toBe(404);
  });

  it("need the plugin active on the main site", async () => {
    context.networkPluginIds = new Set();
    expect((await fetch(`${base}/ext/justflows.review/form`)).status).toBe(404);
  });
});

describe("platformOperator on the session", () => {
  it("is set only for an operator on the main site", async () => {
    mocks.operator = true;
    await fetch(`${base}/ext/justflows.store/catalog`);
    mocks.rootRequest = true;
    await fetch(`${base}/ext/justflows.store/catalog`);
    mocks.operator = false;
    await fetch(`${base}/ext/justflows.store/catalog`);
    expect(mocks.seen.map((entry) => entry.operator)).toEqual([undefined, true, undefined]);
  });
});

describe("external redirects (SDK 1.12.0)", () => {
  it("send the browser to the shop with 302 and no-store", async () => {
    const res = await fetch(`${base}/ext/justflows.store/out`, { redirect: "manual" });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("https://shop.example/p/1?ref=mk");
    expect(res.headers.get("cache-control")).toBe("private, no-store");
  });

  it("keep a redirect status the plugin asked for", async () => {
    const res = await fetch(`${base}/ext/justflows.store/out-moved`, { redirect: "manual" });
    expect(res.status).toBe(307);
  });

  it("answer not found for an address the host refuses", async () => {
    const res = await fetch(`${base}/ext/justflows.store/out-bad`, { redirect: "manual" });
    expect(res.status).toBe(404);
    expect(res.headers.get("location")).toBeNull();
  });

  it("lose to a same-site redirect", async () => {
    const res = await fetch(`${base}/ext/justflows.store/out-both`, { redirect: "manual" });
    expect(res.headers.get("location")).toBe("/thanks");
  });
});
