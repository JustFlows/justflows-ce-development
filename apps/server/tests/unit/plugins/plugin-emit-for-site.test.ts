// SPDX-License-Identifier: MIT

import { beforeEach, describe, expect, it, vi } from "vitest";

/** A plugin's durable emit on another site runs only from the main site, as that site. */
const state = vi.hoisted(() => ({
  current: { tenantId: "root-ws", siteId: "root-site" } as { tenantId: string; siteId: string } | undefined,
  root: "root-site" as string | null,
  site: { id: "shop-site", tenant_id: "shop-ws", status: "active", tenant_status: "active", name: "Shop", hostname: "shop.example.test", user_mode: "isolated", database_mode: "current" } as Record<string, unknown> | null,
  audits: [] as unknown[],
  ranAs: [] as string[],
  databaseDown: false,
}));

vi.mock("../../../src/lib/tenancy/context.js", () => ({
  getTenantContext: () => state.current,
  runWithTenant: (context: { siteId: string }, fn: () => Promise<unknown>) => {
    state.ranAs.push(context.siteId);
    return fn();
  },
}));
vi.mock("../../../src/lib/tenancy/registry.js", () => ({ installationRootSiteId: async () => state.root }));
vi.mock("../../../src/lib/tenancy/site-features.js", () => ({ pluginsTurnedOff: async () => new Set<string>() }));
vi.mock("../../../src/lib/tenancy/provision.js", () => {
  class SiteDatabaseUnavailableError extends Error {}
  return {
    SiteDatabaseUnavailableError,
    runWithSiteDatabase: async (_siteId: string, fn: () => Promise<unknown>) => {
      if (state.databaseDown) throw new SiteDatabaseUnavailableError("down");
      return fn();
    },
  };
});
vi.mock("../../../src/lib/security/audit-log.js", () => ({ auditLog: async (entry: unknown) => void state.audits.push(entry) }));
vi.mock("../../../src/lib/security/delegated-call.js", () => ({ currentDelegate: () => undefined }));
vi.mock("../../../src/lib/database/db.js", () => ({
  getControlDb: async () => ({ query: async () => (state.site ? [state.site] : []) }),
  getDb: async () => ({ query: async () => [] }),
  runWithDatabase: (_db: unknown, fn: () => unknown) => fn(),
}));

const { runPluginCallForSite, runPluginEmitForSite } = await import("../../../src/lib/plugins/plugin-call-site.js");

const call = { callerId: "acme.market", targetId: "acme.market", method: "EMIT", path: "acme.market.alert" };

beforeEach(() => {
  state.current = { tenantId: "root-ws", siteId: "root-site" };
  state.root = "root-site";
  state.site = { id: "shop-site", tenant_id: "shop-ws", status: "active", tenant_status: "active", name: "Shop", hostname: "shop.example.test", user_mode: "isolated", database_mode: "current" };
  state.audits = [];
  state.ranAs = [];
  state.databaseDown = false;
});

describe("emitting on another site", () => {
  it("runs the emit as the target site from the main site, and audits the cross-workspace step", async () => {
    let emitted = 0;
    expect(await runPluginEmitForSite("shop-site", async () => void (emitted += 1), call)).toBe(true);
    expect(emitted).toBe(1);
    expect(state.ranAs).toEqual(["shop-site"]);
    expect(state.audits).toEqual([expect.objectContaining({ action: "plugin.cross_workspace_call", target: "shop-site" })]);
  });

  it("refuses from any site but the main site", async () => {
    state.current = { tenantId: "shop-ws", siteId: "other-site" };
    const emit = vi.fn(async () => undefined);
    expect(await runPluginEmitForSite("shop-site", emit, call)).toBe(false);
    expect(emit).not.toHaveBeenCalled();
  });

  it("refuses a site that is missing or not active", async () => {
    const emit = vi.fn(async () => undefined);
    state.site = null;
    expect(await runPluginEmitForSite("shop-site", emit, call)).toBe(false);
    state.site = { id: "shop-site", tenant_id: "shop-ws", status: "suspended", tenant_status: "active", name: "Shop", hostname: null, user_mode: "isolated", database_mode: "current" };
    expect(await runPluginEmitForSite("shop-site", emit, call)).toBe(false);
    expect(emit).not.toHaveBeenCalled();
  });

  it("answers 503 when the target site's own database cannot be opened, and never runs the call elsewhere", async () => {
    state.databaseDown = true;
    const fn = vi.fn(async () => ({ status: 200 }));
    expect(await runPluginCallForSite("shop-site", fn, call)).toEqual({
      status: 503,
      body: { error: { code: "site_unavailable", message: "That site is not available right now." } },
    });
    expect(fn).not.toHaveBeenCalled();
    expect(await runPluginEmitForSite("shop-site", async () => undefined, call)).toBe(false);
  });

  it("passes other errors from the call through", async () => {
    const boom = new Error("boom");
    await expect(runPluginCallForSite("shop-site", async () => { throw boom; }, call)).rejects.toBe(boom);
  });
});
