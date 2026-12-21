// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it, vi } from "vitest";

/** Workspace feature holds (#408), against an in-memory table. */
const state = vi.hoisted(() => ({
  rows: [] as Array<{ tenant_id: string; feature_key: string; plugin_id: string; reason: string | null; created_at: string; updated_at: string }>,
  reads: 0,
  refreshed: [] as string[],
  multisite: true,
}));

interface FakeDb {
  query(sql: string, params?: unknown[]): Promise<Array<Record<string, unknown>>>;
  run(sql: string, params?: unknown[]): Promise<void>;
  execute(sql: string, params?: unknown[]): Promise<number>;
  transaction<T>(fn: (tx: FakeDb) => Promise<T>): Promise<T>;
}

function db(): FakeDb {
  const client: FakeDb = {
    async query(sql: string, params: unknown[] = []) {
      if (sql.includes("FROM tenants")) return params[0] === "ws-a" || params[0] === "ws-root" ? [{ id: params[0] }] : [];
      if (sql.includes("FROM sites WHERE id")) return [{ tenant_id: "ws-root" }];
      if (sql.includes("FROM sites WHERE tenant_id")) return [{ id: "site-a1" }, { id: "site-a2" }];
      if (sql.includes("SELECT DISTINCT feature_key")) {
        state.reads += 1;
        return [...new Set(state.rows.filter((row) => row.tenant_id === params[0]).map((row) => row.feature_key))].map((feature_key) => ({ feature_key }));
      }
      if (sql.includes("FROM workspace_feature_holds")) {
        return state.rows.filter((row) => (!sql.includes("tenant_id = ?") || row.tenant_id === params[0]) && (!sql.includes("plugin_id = ?") || row.plugin_id === params[sql.includes("tenant_id = ?") ? 1 : 0]));
      }
      return [];
    },
    async run(sql: string, params: unknown[] = []) {
      if (sql.startsWith("DELETE")) state.rows = state.rows.filter((row) => !(row.tenant_id === params[0] && (params.length === 1 || (row.feature_key === params[1] && row.plugin_id === params[2]))));
      if (sql.startsWith("INSERT")) {
        const [tenant_id, feature_key, plugin_id, reason, created_at, updated_at] = params as string[];
        state.rows.push({ tenant_id: tenant_id!, feature_key: feature_key!, plugin_id: plugin_id!, reason: reason ?? null, created_at: created_at!, updated_at: updated_at! });
      }
    },
    async execute(sql: string, params: unknown[] = []) {
      const before = state.rows.length;
      await client.run(sql, params);
      return before - state.rows.length;
    },
    async transaction<T>(fn: (tx: FakeDb) => Promise<T>) {
      return fn(client);
    },
  };
  return client;
}

vi.mock("../../../src/lib/database/db.js", () => ({ getControlDb: async () => db() }));
vi.mock("../../../src/lib/tenancy/multisite.js", () => ({ multisiteEnabled: () => state.multisite }));
vi.mock("../../../src/lib/tenancy/registry.js", () => ({ installationRootSiteId: async () => "root-site" }));
vi.mock("../../../src/lib/tenancy/plugin-holds.js", () => ({
  workspaceOfSite: async (siteId: string) => (siteId === "root-site" ? { tenantId: "ws-root", root: true } : { tenantId: "ws-a", root: false }),
}));
vi.mock("../../../src/lib/tenancy/quotas.js", () => ({ isSiteFlag: (key: string) => key !== "feature.nope" }));
vi.mock("../../../src/lib/tenancy/public-theme.js", () => ({
  PUBLIC_THEME_FEATURE: "feature.publicTheme",
  refreshPublicTheme: async (siteId: string) => void state.refreshed.push(siteId),
}));

import {
  clearFeatureHold,
  clearFeatureHoldCache,
  heldFeaturesForSite,
  listFeatureHolds,
  setFeatureHold,
} from "../../../src/lib/tenancy/feature-holds.js";

beforeEach(() => {
  state.rows = [];
  state.reads = 0;
  state.refreshed = [];
  state.multisite = true;
  clearFeatureHoldCache();
});

describe("workspace feature holds", () => {
  it("holds a feature off on every site of the workspace, never on the root site", async () => {
    await setFeatureHold({ tenantId: "ws-a", feature: "feature.comments", reason: "Sells through the marketplace" }, "justflows.marketplace");
    expect([...(await heldFeaturesForSite("site-a1"))]).toEqual(["feature.comments"]);
    expect([...(await heldFeaturesForSite("root-site"))]).toEqual([]);
    const [hold] = await listFeatureHolds({ tenantId: "ws-a" });
    expect(hold).toMatchObject({ tenantId: "ws-a", feature: "feature.comments", pluginId: "justflows.marketplace", reason: "Sells through the marketplace" });
  });

  it("keeps each plugin's hold: lifting one leaves another plugin's", async () => {
    await setFeatureHold({ tenantId: "ws-a", feature: "feature.comments" }, "justflows.marketplace");
    await setFeatureHold({ tenantId: "ws-a", feature: "feature.comments" }, "justflows.kyc");
    expect(await clearFeatureHold("ws-a", "feature.comments", "justflows.marketplace")).toBe(true);
    expect([...(await heldFeaturesForSite("site-a1"))]).toEqual(["feature.comments"]);
    expect(await clearFeatureHold("ws-a", "feature.comments", "justflows.marketplace")).toBe(false);
  });

  it("refuses unknown switches, workspaces, the root workspace, and single-site installs", async () => {
    await expect(setFeatureHold({ tenantId: "ws-a", feature: "feature.nope" }, "justflows.marketplace")).rejects.toThrow(/not a website feature/);
    await expect(setFeatureHold({ tenantId: "ws-a", feature: "users" }, "justflows.marketplace")).rejects.toThrow(/not a website feature/);
    await expect(setFeatureHold({ tenantId: "ws-x", feature: "feature.comments" }, "justflows.marketplace")).rejects.toMatchObject({ status: 404 });
    await expect(setFeatureHold({ tenantId: "ws-root", feature: "feature.comments" }, "justflows.marketplace")).rejects.toThrow(/platform's own workspace/);
    state.multisite = false;
    await expect(setFeatureHold({ tenantId: "ws-a", feature: "feature.comments" }, "justflows.marketplace")).rejects.toThrow(/multisite/);
    expect([...(await heldFeaturesForSite("site-a1"))]).toEqual([]);
  });

  it("reads a workspace's holds once for a few seconds, and again after a change", async () => {
    await heldFeaturesForSite("site-a1");
    await heldFeaturesForSite("site-a2");
    expect(state.reads).toBe(1);
    await setFeatureHold({ tenantId: "ws-a", feature: "feature.widgets" }, "justflows.marketplace");
    expect([...(await heldFeaturesForSite("site-a1"))]).toEqual(["feature.widgets"]);
    expect(state.reads).toBe(2);
  });

  it("refreshes every site's public website when that switch is held or lifted", async () => {
    await setFeatureHold({ tenantId: "ws-a", feature: "feature.comments" }, "justflows.marketplace");
    expect(state.refreshed).toEqual([]);
    await setFeatureHold({ tenantId: "ws-a", feature: "feature.publicTheme" }, "justflows.marketplace");
    await clearFeatureHold("ws-a", "feature.publicTheme", "justflows.marketplace");
    expect(state.refreshed).toEqual(["site-a1", "site-a2", "site-a1", "site-a2"]);
  });
});
