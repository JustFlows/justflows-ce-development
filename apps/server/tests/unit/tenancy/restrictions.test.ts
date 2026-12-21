// SPDX-License-Identifier: MIT

import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  multisite: true,
  rows: [] as Array<Record<string, unknown>>,
  reads: 0,
  tenants: new Set<string>(["ws-a", "ws-b", "ws-root"]),
  sites: new Map<string, string>([["site-a", "ws-a"], ["site-b", "ws-b"], ["root-site", "ws-root"]]),
}));

interface FakeDb {
  query(sql: string, params?: unknown[]): Promise<unknown[]>;
  run(sql: string, params?: unknown[]): Promise<void>;
  execute(sql: string, params?: unknown[]): Promise<number>;
  transaction<T>(fn: (tx: FakeDb) => Promise<T>): Promise<T>;
}

/** A tiny control database that answers the queries the restrictions module makes. */
const db: FakeDb = {
  async query(sql: string, params: unknown[] = []) {
    if (sql.includes("JOIN sites s")) {
      const tenant = state.sites.get(String(params[0]));
      return state.rows.filter((row) => row.tenant_id === tenant);
    }
    if (sql.includes("FROM workspace_restrictions r WHERE r.tenant_id = ?")) {
      state.reads += 1;
      return state.rows.filter((row) => row.tenant_id === params[0]);
    }
    if (sql.includes("SELECT plugin_id FROM workspace_restrictions WHERE tenant_id = ?")) return state.rows.filter((row) => row.tenant_id === params[0]);
    if (sql.includes("FROM workspace_restrictions r")) return state.rows.filter((row) => !sql.includes("r.plugin_id = ?") || row.plugin_id === params[0]);
    if (sql.includes("SELECT tenant_id FROM sites WHERE id = ?")) {
      const tenant = state.sites.get(String(params[0]));
      return tenant ? [{ tenant_id: tenant }] : [];
    }
    if (sql.includes("SELECT id FROM tenants WHERE id = ?")) return state.tenants.has(String(params[0])) ? [{ id: params[0] }] : [];
    return [];
  },
  async run(sql: string, params: unknown[] = []) {
    if (sql.startsWith("DELETE FROM workspace_restrictions WHERE tenant_id = ?")) state.rows = state.rows.filter((row) => row.tenant_id !== params[0]);
    if (sql.includes("INSERT INTO workspace_restrictions")) {
      const [tenant_id, plugin_id, admin_path, reason, set_by, created_at, updated_at] = params;
      state.rows.push({ tenant_id, plugin_id, admin_path, reason, set_by, created_at, updated_at });
    }
  },
  async execute(sql: string, params: unknown[] = []) {
    const before = state.rows.length;
    if (sql.startsWith("DELETE FROM workspace_restrictions")) {
      state.rows = state.rows.filter((row) => !(row.tenant_id === params[0] && row.plugin_id === params[1]));
    }
    return before - state.rows.length;
  },
  async transaction<T>(fn: (tx: FakeDb) => Promise<T>) {
    return fn(db);
  },
};

vi.mock("../../../src/lib/database/db.js", () => ({ getControlDb: async () => db, getDb: async () => db }));
vi.mock("../../../src/lib/tenancy/multisite.js", () => ({ multisiteEnabled: () => state.multisite }));
vi.mock("../../../src/lib/tenancy/registry.js", () => ({ installationRootSiteId: async () => "root-site" }));

import {
  clearRestriction,
  clearRestrictionCache,
  clearWorkspaceRestriction,
  listRestrictions,
  publishRefusal,
  restrictionForCurrentWorkspace,
  restrictionForSite,
  restrictionForWorkspace,
  setRestriction,
} from "../../../src/lib/tenancy/restrictions.js";
import { runWithTenant } from "../../../src/lib/tenancy/context.js";

beforeEach(() => {
  state.multisite = true;
  state.rows = [];
  state.reads = 0;
  clearRestrictionCache();
});

const siteA = { tenantId: "ws-a", siteId: "site-a", hostname: "a.test", userMode: "isolated" as const, databaseMode: "current" as const, activePluginIds: null };

describe("workspace restrictions", () => {
  it("writes, replaces and clears a plugin's own restriction", async () => {
    const saved = await setRestriction({ tenantId: "ws-a", pluginId: "justflows.kyc", adminPath: "/verify/", reason: "Verify\nyour business" }, "plugin:justflows.kyc");
    expect(saved).toMatchObject({ tenantId: "ws-a", pluginId: "justflows.kyc", adminPath: "verify", reason: "Verify your business", setBy: "plugin:justflows.kyc" });
    expect(await restrictionForWorkspace("ws-a")).toEqual({ pluginId: "justflows.kyc", adminPath: "verify", url: "/admin/plugins/justflows.kyc/verify", reason: "Verify your business" });
    await setRestriction({ tenantId: "ws-a", pluginId: "justflows.kyc", adminPath: "verify/business" }, "plugin:justflows.kyc");
    expect(await listRestrictions({ pluginId: "justflows.kyc" })).toHaveLength(1);
    expect((await restrictionForWorkspace("ws-a"))?.url).toBe("/admin/plugins/justflows.kyc/verify/business");
    /** Only its own restriction is lifted. */
    expect(await clearRestriction("ws-a", "justflows.other")).toBe(false);
    expect(await clearRestriction("ws-a", "justflows.kyc")).toBe(true);
    expect(await restrictionForWorkspace("ws-a")).toBeNull();
  });

  it("refuses another plugin's workspace, the platform's own, unknown workspaces and paths that are not a screen", async () => {
    await setRestriction({ tenantId: "ws-a", pluginId: "justflows.kyc", adminPath: "verify" }, "plugin:justflows.kyc");
    await expect(setRestriction({ tenantId: "ws-a", pluginId: "justflows.other", adminPath: "pay" }, "plugin:justflows.other")).rejects.toMatchObject({ status: 409 });
    await expect(setRestriction({ tenantId: "ws-root", pluginId: "justflows.kyc", adminPath: "verify" }, "x")).rejects.toThrow(/platform's own/);
    await expect(setRestriction({ tenantId: "ws-none", pluginId: "justflows.kyc", adminPath: "verify" }, "x")).rejects.toMatchObject({ status: 404 });
    for (const adminPath of ["", "../settings", "https://evil.test", "verify?x=1", "Verify", "a/./b"]) {
      await expect(setRestriction({ tenantId: "ws-b", pluginId: "justflows.kyc", adminPath }, "x"), adminPath).rejects.toThrow(/admin path/);
    }
  });

  it("keeps answers for public pages briefly, and a change here clears them at once", async () => {
    expect(await restrictionForWorkspace("ws-a")).toBeNull();
    expect(await restrictionForWorkspace("ws-a")).toBeNull();
    expect(state.reads).toBe(1);
    await setRestriction({ tenantId: "ws-a", pluginId: "justflows.kyc", adminPath: "verify" }, "x");
    expect(await restrictionForWorkspace("ws-a")).not.toBeNull();
    await clearRestriction("ws-a", "justflows.kyc");
    expect(await restrictionForWorkspace("ws-a")).toBeNull();
  });

  it("answers for the request's workspace and for a site, never for the root site", async () => {
    await setRestriction({ tenantId: "ws-a", pluginId: "justflows.kyc", adminPath: "verify" }, "x");
    expect((await runWithTenant(siteA, () => restrictionForCurrentWorkspace()))?.pluginId).toBe("justflows.kyc");
    expect(await runWithTenant({ ...siteA, rootSite: true }, () => restrictionForCurrentWorkspace())).toBeNull();
    expect(await restrictionForCurrentWorkspace()).toBeNull();
    expect((await restrictionForSite("site-a"))?.url).toBe("/admin/plugins/justflows.kyc/verify");
    expect(await restrictionForSite("site-b")).toBeNull();
  });

  it("refuses publishing on a restricted workspace's sites only", async () => {
    await setRestriction({ tenantId: "ws-a", pluginId: "justflows.kyc", adminPath: "verify" }, "x");
    expect(await publishRefusal("site-a")).toMatchObject({ code: "workspace_restricted", url: "/admin/plugins/justflows.kyc/verify" });
    expect(await publishRefusal("site-b")).toBeNull();
  });

  it("does nothing with multisite off, and goes with a purged workspace", async () => {
    await setRestriction({ tenantId: "ws-a", pluginId: "justflows.kyc", adminPath: "verify" }, "x");
    state.multisite = false;
    expect(await restrictionForWorkspace("ws-a")).toBeNull();
    expect(await publishRefusal("site-a")).toBeNull();
    state.multisite = true;
    await clearWorkspaceRestriction(db, "ws-a");
    expect(await restrictionForWorkspace("ws-a")).toBeNull();
  });
});
