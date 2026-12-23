// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  sites: [] as Array<{ id: string; tenant_id: string }>,
  active: new Set<string>(),
  offered: new Set<string>(),
  refuse: new Map<string, string>(),
  activations: [] as Array<{ pluginId: string; actor: Record<string, unknown> }>,
  ranAs: [] as string[],
  queries: [] as string[],
}));

const ROOT = "00000000-0000-4000-8000-000000000000";
const S1 = "11111111-1111-4111-8111-111111111111";
const S2 = "22222222-2222-4222-8222-222222222222";
const S3 = "33333333-3333-4333-8333-333333333333";

vi.mock("../../../src/lib/database/db.js", () => ({
  getControlDb: async () => ({
    query: async (sql: string, params: string[]) => {
      mocks.queries.push(sql);
      if (sql.includes("SELECT tenant_id FROM sites WHERE id = ?")) return params[0] === ROOT ? [{ tenant_id: "ws-root" }] : [];
      return mocks.sites.filter((site) => site.tenant_id === params[0]).map((site) => ({ id: site.id }));
    },
  }),
}));
vi.mock("../../../src/lib/tenancy/registry.js", () => ({ installationRootSiteId: async () => ROOT }));
vi.mock("../../../src/lib/plugins/plugin-call-site.js", () => ({
  runPluginCallForSite: async (siteId: string, fn: () => Promise<unknown>) => {
    mocks.ranAs.push(siteId);
    return fn();
  },
}));
vi.mock("../../../src/lib/plugins/plugin-multisite.js", () => ({
  isPluginOfferedToOtherSites: async (pluginId: string) => mocks.offered.has(pluginId),
  prepareSubsitedActivation: async (siteId: string, pluginId: string) =>
    mocks.offered.has(pluginId) ? { ok: true } : { ok: false, error: `The main site has not made this plugin available to other sites. (${siteId})` },
}));
vi.mock("../../../src/lib/plugins/plugins-db.js", () => ({
  getPlugin: async (siteId: string, pluginId: string) => (mocks.active.has(`${siteId} ${pluginId}`) ? { status: "active" } : { status: "inactive" }),
  listPlugins: async () => [
    { id: "justflows.store", name: "Store", version: "1.2.0" },
    { id: "justflows.forms", name: "Forms", version: "0.5.0" },
    { id: "justflows.review", name: "Review", version: "1.0.0" },
    { id: "justflows.private", name: "Private", version: "1.0.0" },
  ],
}));
vi.mock("../../../src/lib/plugins/plugins-admin.js", () => ({
  activatePluginAdmin: async (pluginId: string, actor: Record<string, unknown>) => {
    const refusal = mocks.refuse.get(String(actor.siteId));
    if (refusal) return { status: 403, body: { error: refusal } };
    mocks.activations.push({ pluginId, actor });
    return { status: 200, body: { ok: true } };
  },
}));

import { activatePluginInWorkspace, pluginsAvailableToWorkspaces } from "../../../src/lib/plugins/workspace-activation.js";

beforeEach(() => {
  mocks.sites = [{ id: S1, tenant_id: "ws-a" }, { id: S2, tenant_id: "ws-a" }, { id: S3, tenant_id: "ws-a" }, { id: ROOT, tenant_id: "ws-root" }];
  mocks.active = new Set([`${S2} justflows.store`]);
  mocks.offered = new Set(["justflows.store", "justflows.forms", "justflows.review"]);
  mocks.refuse = new Map();
  mocks.activations = [];
  mocks.ranAs = [];
  mocks.queries = [];
});

describe("pluginsAvailableToWorkspaces", () => {
  it("lists the plugins the main site offers to other sites, by name, never the caller", async () => {
    expect(await pluginsAvailableToWorkspaces("justflows.review")).toEqual([
      { pluginId: "justflows.forms", name: "Forms", version: "0.5.0" },
      { pluginId: "justflows.store", name: "Store", version: "1.2.0" },
    ]);
  });
});

describe("activatePluginInWorkspace", () => {
  it("activates on each site of the workspace where it is off, run as that site, with the plugin as the actor", async () => {
    const result = await activatePluginInWorkspace({ tenantId: "ws-a", pluginId: "justflows.store", exceptSiteIds: [S3] }, "justflows.review");
    expect(result).toEqual({ activated: [S1], alreadyActive: [S2], refused: [] });
    expect(mocks.ranAs).toEqual([S1, S2]);
    expect(mocks.activations).toEqual([{ pluginId: "justflows.store", actor: { siteId: S1, userId: null, role: "plugin", via: "justflows.review" } }]);
    /** Only active sites of active workspaces, bounded. */
    expect(mocks.queries.some((sql) => /s\.status = 'active' AND t\.status = 'active'[\s\S]*LIMIT 200/.test(sql))).toBe(true);
  });

  it("reports a site that refuses, and a plugin the main site does not offer, without throwing", async () => {
    mocks.refuse.set(S1, "This website has reached its plugin limit.");
    const result = await activatePluginInWorkspace({ tenantId: "ws-a", pluginId: "justflows.store" }, "justflows.review");
    expect(result.refused).toEqual([{ siteId: S1, reason: "This website has reached its plugin limit." }]);
    expect(result.activated).toEqual([S3]);
    mocks.offered.delete("justflows.forms");
    const off = await activatePluginInWorkspace({ tenantId: "ws-a", pluginId: "justflows.forms" }, "justflows.review");
    expect(off.activated).toEqual([]);
    expect(off.refused.map((entry) => entry.reason)).toEqual(expect.arrayContaining([expect.stringMatching(/has not made this plugin available/)]));
  });

  it("refuses the main site's workspace, the caller itself and bad ids", async () => {
    await expect(activatePluginInWorkspace({ tenantId: "ws-root", pluginId: "justflows.store" }, "justflows.review")).rejects.toThrow(/main site's workspace/);
    await expect(activatePluginInWorkspace({ tenantId: "ws-a", pluginId: "justflows.review" }, "justflows.review")).rejects.toThrow(/itself/);
    await expect(activatePluginInWorkspace({ tenantId: "ws a;", pluginId: "justflows.store" }, "justflows.review")).rejects.toThrow(/workspace id/);
    await expect(activatePluginInWorkspace({ tenantId: "ws-a", pluginId: "../x" }, "justflows.review")).rejects.toThrow(/plugin id/);
    expect(mocks.activations).toEqual([]);
  });
});
