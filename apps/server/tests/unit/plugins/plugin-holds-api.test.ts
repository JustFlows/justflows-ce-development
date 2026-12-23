// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireTenancy: vi.fn(),
  setHold: vi.fn(),
  clearHold: vi.fn(),
  listHolds: vi.fn(),
  setRestriction: vi.fn(),
  clearRestriction: vi.fn(),
  listRestrictions: vi.fn(),
  setFeatureHold: vi.fn(),
  clearFeatureHold: vi.fn(),
  listFeatureHolds: vi.fn(),
  activateIn: vi.fn(),
  available: vi.fn(),
  audits: [] as Array<Record<string, unknown>>,
}));

vi.mock("../../../src/lib/plugins/plugin-tenancy.js", () => ({ requireTenancy: mocks.requireTenancy }));
vi.mock("../../../src/lib/tenancy/plugin-holds.js", () => ({
  setHold: mocks.setHold,
  clearHold: mocks.clearHold,
  listHolds: mocks.listHolds,
  workspacesUsingPlugin: async () => ["ws-a"],
  pluginUsedInWorkspace: async (tenantId: string) => tenantId === "ws-a",
}));
vi.mock("../../../src/lib/tenancy/restrictions.js", () => ({
  setRestriction: mocks.setRestriction,
  clearRestriction: mocks.clearRestriction,
  listRestrictions: mocks.listRestrictions,
}));
vi.mock("../../../src/lib/tenancy/feature-holds.js", () => ({
  setFeatureHold: mocks.setFeatureHold,
  clearFeatureHold: mocks.clearFeatureHold,
  listFeatureHolds: mocks.listFeatureHolds,
}));
vi.mock("../../../src/lib/plugins/workspace-activation.js", () => ({
  activatePluginInWorkspace: mocks.activateIn,
  pluginsAvailableToWorkspaces: mocks.available,
}));
vi.mock("../../../src/lib/security/audit-log.js", () => ({
  auditLog: async (entry: Record<string, unknown>) => {
    mocks.audits.push(entry);
  },
}));

import { createPluginAuditApi, createPluginHoldsApi } from "../../../src/lib/plugins/plugin-holds-api.js";
import { runWithTenant } from "../../../src/lib/tenancy/context.js";

const root = { tenantId: "ws-root", siteId: "root-site", hostname: "root.test", userMode: "isolated" as const, databaseMode: "current" as const, rootSite: true, activePluginIds: null };

beforeEach(() => {
  vi.resetAllMocks();
  mocks.audits = [];
  mocks.requireTenancy.mockResolvedValue(undefined);
});

describe("ctx.holds", () => {
  const holds = createPluginHoldsApi("justflows.review", new Set(["platform:tenancy"]));

  it("runs the platform checks before every call", async () => {
    mocks.requireTenancy.mockRejectedValue(new Error("Plugin \"justflows.review\" can only manage workspaces from the root site."));
    await expect(holds.set({ tenantId: "ws-a", pluginId: "justflows.store" })).rejects.toThrow(/root site/);
    await expect(holds.clear("ws-a", "justflows.store")).rejects.toThrow(/root site/);
    await expect(holds.list()).rejects.toThrow(/root site/);
    await expect(holds.workspacesUsing("justflows.store")).rejects.toThrow(/root site/);
    await expect(holds.usedInWorkspace?.("ws-a", "justflows.store")).rejects.toThrow(/root site/);
    expect(mocks.setHold).not.toHaveBeenCalled();
    expect(mocks.clearHold).not.toHaveBeenCalled();
  });

  it("records who set a hold and audits it", async () => {
    mocks.setHold.mockResolvedValue({ tenantId: "ws-a", pluginId: "justflows.store", effect: "hold", startsAt: null });
    await runWithTenant(root, () => holds.set({ tenantId: "ws-a", pluginId: "justflows.store" }));
    expect(mocks.setHold).toHaveBeenCalledWith({ tenantId: "ws-a", pluginId: "justflows.store" }, "plugin:justflows.review");
    expect(mocks.audits[0]).toMatchObject({ siteId: "root-site", action: "plugin.hold_changed", target: "justflows.store" });
  });
});

describe("ctx.holds.usedInWorkspace", () => {
  it("answers for one workspace after the platform checks", async () => {
    const holds = createPluginHoldsApi("justflows.review", new Set(["platform:tenancy"]));
    expect(await holds.usedInWorkspace?.("ws-a", "justflows.store")).toBe(true);
    expect(await holds.usedInWorkspace?.("ws-b", "justflows.store")).toBe(false);
    expect(mocks.requireTenancy).toHaveBeenCalledTimes(2);
  });
});

describe("ctx.audit", () => {
  const audit = createPluginAuditApi("justflows.review");

  it("writes one plugin event with the plugin id", async () => {
    await runWithTenant(root, () => audit.log({ event: "case.approved", target: "case-1", detail: "Documents match", actorId: "11111111-1111-4111-8111-111111111111" }));
    expect(mocks.audits).toEqual([expect.objectContaining({
      siteId: "root-site",
      action: "plugin.event",
      actorId: "11111111-1111-4111-8111-111111111111",
      target: "case-1",
      detail: "justflows.review:case.approved Documents match",
    })]);
  });

  it("drops malformed events and non-UUID actors", async () => {
    await runWithTenant(root, () => audit.log({ event: "Bad Event!" }));
    await runWithTenant(root, () => audit.log({ event: "case.read", actorId: "not-a-uuid" }));
    await audit.log({ event: "case.read" });
    expect(mocks.audits).toHaveLength(1);
    expect(mocks.audits[0]?.actorId).toBeNull();
  });
});

describe("ctx.holds workspace restrictions", () => {
  const holds = createPluginHoldsApi("justflows.kyc", new Set(["platform:tenancy"]));

  it("restricts, lifts and lists only the plugin's own restrictions, audited, after the platform checks", async () => {
    mocks.setRestriction.mockResolvedValue({ tenantId: "ws-a", pluginId: "justflows.kyc", adminPath: "verify", reason: null, setBy: "plugin:justflows.kyc", createdAt: "", updatedAt: "" });
    mocks.clearRestriction.mockResolvedValue(true);
    mocks.listRestrictions.mockResolvedValue([]);
    await runWithTenant(root, () => holds.restrict!({ tenantId: "ws-a", adminPath: "verify", pluginId: "justflows.other" } as never));
    expect(mocks.setRestriction).toHaveBeenCalledWith({ tenantId: "ws-a", pluginId: "justflows.kyc", adminPath: "verify", reason: null }, "plugin:justflows.kyc");
    expect(await runWithTenant(root, () => holds.unrestrict!("ws-a"))).toBe(true);
    expect(mocks.clearRestriction).toHaveBeenCalledWith("ws-a", "justflows.kyc");
    await holds.restrictions!();
    expect(mocks.listRestrictions).toHaveBeenCalledWith({ pluginId: "justflows.kyc" });
    expect(mocks.audits.map((entry) => entry["detail"])).toEqual(["justflows.kyc: workspace restricted for ws-a (screen verify)", "justflows.kyc: workspace restriction lifted for ws-a"]);
    mocks.requireTenancy.mockRejectedValue(new Error("root site only"));
    await expect(holds.restrict!({ tenantId: "ws-b", adminPath: "verify" })).rejects.toThrow(/root site/);
    await expect(holds.unrestrict!("ws-b")).rejects.toThrow(/root site/);
    expect(mocks.setRestriction).toHaveBeenCalledTimes(1);
  });
});

describe("ctx.holds feature holds (#408)", () => {
  const holds = createPluginHoldsApi("justflows.marketplace", new Set(["platform:tenancy"]));

  it("runs the platform checks before every call", async () => {
    mocks.requireTenancy.mockRejectedValue(new Error("needs platform:tenancy"));
    await expect(holds.setFeature!({ tenantId: "ws-a", feature: "feature.publicTheme" })).rejects.toThrow(/platform:tenancy/);
    await expect(holds.clearFeature!("ws-a", "feature.publicTheme")).rejects.toThrow(/platform:tenancy/);
    await expect(holds.featureHolds!()).rejects.toThrow(/platform:tenancy/);
    expect(mocks.setFeatureHold).not.toHaveBeenCalled();
    expect(mocks.clearFeatureHold).not.toHaveBeenCalled();
  });

  it("sets, lifts and lists only the calling plugin's holds, and audits changes", async () => {
    const saved = { tenantId: "ws-a", feature: "feature.publicTheme", pluginId: "justflows.marketplace", reason: "Sells here", createdAt: "", updatedAt: "" };
    mocks.setFeatureHold.mockResolvedValue(saved);
    mocks.clearFeatureHold.mockResolvedValue(true);
    mocks.listFeatureHolds.mockResolvedValue([saved]);
    await runWithTenant(root, async () => {
      expect(await holds.setFeature!({ tenantId: "ws-a", feature: "feature.publicTheme", reason: "Sells here" })).toEqual(saved);
      expect(await holds.clearFeature!("ws-a", "feature.publicTheme")).toBe(true);
      expect(await holds.featureHolds!({ tenantId: "ws-a" })).toEqual([saved]);
    });
    expect(mocks.setFeatureHold).toHaveBeenCalledWith({ tenantId: "ws-a", feature: "feature.publicTheme", reason: "Sells here" }, "justflows.marketplace");
    expect(mocks.clearFeatureHold).toHaveBeenCalledWith("ws-a", "feature.publicTheme", "justflows.marketplace");
    expect(mocks.listFeatureHolds).toHaveBeenCalledWith({ pluginId: "justflows.marketplace", tenantId: "ws-a" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mocks.audits.map((entry) => entry["detail"])).toEqual([
      "justflows.marketplace: feature feature.publicTheme held for ws-a",
      "justflows.marketplace: feature feature.publicTheme released for ws-a",
    ]);
  });
});

describe("ctx.holds plugin activation in workspaces", () => {
  const holds = createPluginHoldsApi("justflows.review", new Set(["platform:tenancy"]));

  it("runs the platform checks before listing or activating", async () => {
    mocks.requireTenancy.mockRejectedValue(new Error("needs multisite"));
    await expect(holds.availablePlugins?.()).rejects.toThrow(/multisite/);
    await expect(holds.activateIn?.({ tenantId: "ws-a", pluginId: "justflows.store" })).rejects.toThrow(/multisite/);
    expect(mocks.activateIn).not.toHaveBeenCalled();
    expect(mocks.available).not.toHaveBeenCalled();
  });

  it("lists what other sites may activate without the caller, and activates as the calling plugin, audited", async () => {
    mocks.available.mockResolvedValue([{ pluginId: "justflows.store", name: "Store", version: "1.0.0" }]);
    expect(await holds.availablePlugins?.()).toEqual([{ pluginId: "justflows.store", name: "Store", version: "1.0.0" }]);
    expect(mocks.available).toHaveBeenCalledWith("justflows.review");
    mocks.activateIn.mockResolvedValue({ activated: ["s1", "s2"], alreadyActive: [], refused: [] });
    const result = await runWithTenant(root, () => holds.activateIn!({ tenantId: "ws-a", pluginId: "justflows.store", exceptSiteIds: ["s3"] }));
    expect(result.activated).toEqual(["s1", "s2"]);
    expect(mocks.activateIn).toHaveBeenCalledWith({ tenantId: "ws-a", pluginId: "justflows.store", exceptSiteIds: ["s3"] }, "justflows.review");
    expect(mocks.audits).toEqual([expect.objectContaining({ action: "plugin.hold_changed", target: "justflows.store", detail: "justflows.review: activated on 2 site(s) of ws-a" })]);
    /** Nothing activated, nothing audited. */
    mocks.activateIn.mockResolvedValue({ activated: [], alreadyActive: ["s1"], refused: [] });
    await runWithTenant(root, () => holds.activateIn!({ tenantId: "ws-a", pluginId: "justflows.store" }));
    expect(mocks.audits).toHaveLength(1);
  });
});
