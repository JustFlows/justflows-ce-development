import { describe, expect, it } from "vitest";
import { App, type AppConfig } from "@justflows/core";
import type { PluginBridgeApi, PluginContext, PluginHttpResponse, PluginModule } from "@justflows/sdk";
import { PluginLoader, type PluginCallingSite, type PluginSiteCall } from "../../src/loader.js";

const CONFIG = {
  env: "test",
  url: "http://localhost:3000",
  logLevel: "error",
} as unknown as AppConfig;

const SITE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

function plugin(id: string, permissions: string[], activate: (ctx: PluginContext) => void): PluginModule {
  return {
    manifest: {
      id,
      name: id,
      version: "1.0.0",
      license: "GPL-2.0-or-later",
      permissions,
      main: "index.js",
    } as PluginModule["manifest"],
    activate,
    deleteData: async () => undefined,
  };
}

async function load(options?: {
  runForSite?: (siteId: string, fn: () => Promise<PluginHttpResponse>, call?: PluginSiteCall) => Promise<PluginHttpResponse>;
  callerPermissions?: string[];
}): Promise<PluginBridgeApi> {
  const app = new App(CONFIG);
  const loader = new PluginLoader(app, options?.runForSite ? { runForSite: options.runForSite } : {});
  let bridge: PluginBridgeApi | undefined;
  loader.register(plugin("justflows.store", [], (ctx) => {
    ctx.http.get("orders", async () => ({ status: 200, body: { orders: [{ id: "1" }] } }));
  }));
  loader.register(plugin("justflows.desk", options?.callerPermissions ?? ["platform:tenancy"], (ctx) => {
    bridge = ctx.plugins;
  }));
  await loader.activate("justflows.store", "site-1");
  await loader.activate("justflows.desk", "site-1");
  if (!bridge) throw new Error("missing bridge");
  return bridge;
}

describe("plugin calls on another site", () => {
  it("refuses a caller that cannot open another site", async () => {
    const bridge = await load({ callerPermissions: [] });
    const result = await bridge.call("justflows.store", { method: "GET", path: "orders", siteId: SITE });
    expect(result.status).toBe(403);
  });

  it("asks the host to run the call on the named site", async () => {
    const seen: string[] = [];
    const bridge = await load({
      runForSite: async (siteId, fn) => {
        seen.push(siteId);
        return fn();
      },
    });
    const result = await bridge.call("justflows.store", { method: "GET", path: "orders", siteId: SITE });
    expect(seen).toEqual([SITE]);
    expect(result.status).toBe(200);
  });

  it("names the caller, the called plugin and the route for the host's audit log", async () => {
    const calls: Array<PluginSiteCall | undefined> = [];
    const bridge = await load({
      runForSite: async (_siteId, fn, call) => {
        calls.push(call);
        return fn();
      },
    });
    await bridge.call("justflows.store", { method: "GET", path: "/orders", siteId: SITE });
    expect(calls).toEqual([{ callerId: "justflows.desk", targetId: "justflows.store", method: "GET", path: "orders" }]);
  });

  it("rejects a site id that is not an id", async () => {
    const bridge = await load();
    const result = await bridge.call("justflows.store", { method: "GET", path: "orders", siteId: "../other" });
    expect(result.status).toBe(400);
  });

  it("reports when this host cannot switch sites", async () => {
    const bridge = await load();
    const result = await bridge.call("justflows.store", { method: "GET", path: "orders", siteId: SITE });
    expect(result.status).toBe(501);
  });
});

/** A plugin reaching its own route on the installation's main site (SDK 1.12.0). */
describe("plugin calls to its own main-site route", () => {
  async function loadSelf(options: {
    runOnMainSite?: (fn: (site: PluginCallingSite) => Promise<PluginHttpResponse>, call: PluginSiteCall) => Promise<PluginHttpResponse>;
    permissions?: string[];
  }): Promise<PluginBridgeApi> {
    const app = new App(CONFIG);
    const loader = new PluginLoader(app, options.runOnMainSite ? { runOnMainSite: options.runOnMainSite } : {});
    let bridge: PluginBridgeApi | undefined;
    loader.register(plugin("justflows.store", options.permissions ?? ["platform:tenancy"], (ctx) => {
      ctx.http.post("channel/payments", async (req) => ({ status: 200, body: { site: req.site ?? null, caller: req.headers["x-jf-plugin-caller"] } }));
      bridge = ctx.plugins;
    }));
    loader.register(plugin("justflows.desk", ["platform:tenancy"], () => undefined));
    await loader.activate("justflows.store", "site-1");
    await loader.activate("justflows.desk", "site-1");
    if (!bridge) throw new Error("missing bridge");
    return bridge;
  }
  const calling: PluginCallingSite = { siteId: SITE, tenantId: "ws-a", rootSite: false };

  it("runs the route through the host with the calling site as req.site", async () => {
    const calls: PluginSiteCall[] = [];
    const bridge = await loadSelf({ runOnMainSite: async (fn, call) => { calls.push(call); return fn(calling); } });
    const result = await bridge.call("justflows.store", { method: "POST", path: "channel/payments", mainSite: true });
    expect(result).toEqual({ status: 200, body: { site: calling, caller: "justflows.store" } });
    expect(calls).toEqual([{ callerId: "justflows.store", targetId: "justflows.store", method: "POST", path: "channel/payments" }]);
  });

  it("still refuses a plugin calling itself without mainSite, and mainSite to another plugin", async () => {
    const bridge = await loadSelf({ runOnMainSite: async (fn) => fn(calling) });
    expect((await bridge.call("justflows.store", { method: "POST", path: "channel/payments" })).status).toBe(404);
    expect((await bridge.call("justflows.desk", { method: "POST", path: "channel/payments", mainSite: true })).status).toBe(404);
  });

  it("refuses without platform:tenancy, with a site id too, and on a host that cannot", async () => {
    expect((await (await loadSelf({ permissions: [], runOnMainSite: async (fn) => fn(calling) })).call("justflows.store", { method: "POST", path: "channel/payments", mainSite: true })).status).toBe(403);
    expect((await (await loadSelf({ runOnMainSite: async (fn) => fn(calling) })).call("justflows.store", { method: "POST", path: "channel/payments", mainSite: true, siteId: SITE })).status).toBe(400);
    expect((await (await loadSelf({})).call("justflows.store", { method: "POST", path: "channel/payments", mainSite: true })).status).toBe(501);
  });
});
