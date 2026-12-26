// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it, vi } from "vitest";
import { activatePluginAdmin, deactivatePluginAdmin } from "../../../src/lib/plugins/plugins-admin.js";

const mocks = vi.hoisted(() => ({
  enforceQuota: vi.fn(),
  runtimeActivate: vi.fn(),
  persistActive: vi.fn(),
  runtimeDeactivate: vi.fn(),
  runtimeDeleteData: vi.fn(),
  persistInactive: vi.fn(),
  getPlugin: vi.fn(),
  syncBundled: vi.fn(),
  audit: vi.fn(),
  revalidate: vi.fn(),
  isRoot: vi.fn(),
  othersActive: vi.fn(),
  shouldPurgeData: vi.fn(),
  shouldPurgeContent: vi.fn(),
  purgeContent: vi.fn(),
  purgeStorage: vi.fn(),
  clearAdminApp: vi.fn(),
  clearAssets: vi.fn(),
  hold: vi.fn(),
  dependents: vi.fn(),
}));
vi.mock("../../../src/lib/plugins/plugin-requirements.js", () => ({ pluginDependentsError: mocks.dependents }));
vi.mock("../../../src/lib/tenancy/plugin-holds.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/lib/tenancy/plugin-holds.js")>()),
  pluginHoldForSite: mocks.hold,
}));
vi.mock("../../../src/lib/plugins/plugin-runtime.js", () => ({
  runtimeActivatePlugin: mocks.runtimeActivate,
  runtimeDeactivatePlugin: mocks.runtimeDeactivate,
  runtimeDeletePluginData: mocks.runtimeDeleteData,
}));
vi.mock("../../../src/lib/plugins/plugins-db.js", () => ({
  deactivatePlugin: mocks.persistInactive,
  activatePlugin: mocks.persistActive,
  getPlugin: mocks.getPlugin,
  syncBundledPlugins: mocks.syncBundled,
  markPluginError: vi.fn(),
  pluginToDto: vi.fn(() => ({})),
}));
vi.mock("../../../src/lib/tenancy/registry.js", () => ({ isInstallationRootSite: mocks.isRoot }));
vi.mock("../../../src/lib/plugins/plugin-multisite.js", () => ({ otherSitesHaveActivePlugin: mocks.othersActive }));
vi.mock("../../../src/lib/plugins/plugin-purge.js", () => ({
  shouldPurgePluginData: mocks.shouldPurgeData,
  shouldPurgePluginContent: mocks.shouldPurgeContent,
  purgePluginContent: mocks.purgeContent,
  purgePluginStorage: mocks.purgeStorage,
}));
vi.mock("../../../src/lib/plugins/plugin-admin-app.js", () => ({
  clearPluginAdminAppCache: mocks.clearAdminApp,
}));
vi.mock("../../../src/lib/plugins/plugin-assets.js", () => ({
  clearPluginAssetsCache: mocks.clearAssets,
}));
vi.mock("../../../src/lib/security/audit-log.js", () => ({ auditLog: mocks.audit }));
vi.mock("../../../src/lib/cache/cache-revalidate.js", () => ({ revalidateOnUpdate: mocks.revalidate }));
vi.mock("../../../src/lib/tenancy/quotas.js", () => ({
  enforceQuota: mocks.enforceQuota,
  listMeterDefinitions: () => [{ key: "shop.enabled", unit: "flag" }, { key: "justflows.bookings.enabled", unit: "flag" }],
}));
const actor = { siteId: "site-1", userId: "admin-1", role: "administrator" };

beforeEach(() => {
  vi.resetAllMocks();
  mocks.isRoot.mockResolvedValue(true);
  mocks.othersActive.mockResolvedValue(false);
  mocks.shouldPurgeData.mockResolvedValue(false);
  mocks.shouldPurgeContent.mockResolvedValue(false);
  mocks.purgeContent.mockResolvedValue({ ok: true, types: [], pages: 0 });
  mocks.purgeStorage.mockResolvedValue({ ok: true, tables: [] });
  mocks.getPlugin.mockResolvedValue({ manifest: { id: "shop" } });
});

describe("deactivatePluginAdmin", () => {
  it("refuses while an active plugin on this site requires it, and changes nothing", async () => {
    mocks.dependents.mockResolvedValue("Deactivate Quotes first: it needs this plugin.");
    expect(await deactivatePluginAdmin("justflows.shop", actor)).toEqual({ status: 409, body: { error: "Deactivate Quotes first: it needs this plugin." } });
    expect(mocks.dependents).toHaveBeenCalledWith("site-1", "justflows.shop", "deactivate");
    expect(mocks.runtimeDeactivate).not.toHaveBeenCalled();
    expect(mocks.persistInactive).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("finishes runtime deactivation before persisting inactive status", async () => {
    mocks.persistInactive.mockImplementation(async () => {
      expect(mocks.runtimeDeactivate).toHaveBeenCalledWith("site-1", "shop");
    });
    expect(await deactivatePluginAdmin("shop", actor)).toEqual({ status: 200, body: { ok: true } });
    expect(mocks.persistInactive).toHaveBeenCalledWith("site-1", "shop");
    expect(mocks.clearAdminApp).toHaveBeenCalledOnce();
    expect(mocks.clearAssets).toHaveBeenCalledOnce();
  });

  it("does not persist or report success when runtime deactivation fails", async () => {
    mocks.runtimeDeactivate.mockRejectedValue(new Error("runtime deactivation failed"));
    await expect(deactivatePluginAdmin("shop", actor)).rejects.toThrow("runtime deactivation failed");
    expect(mocks.persistInactive).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
    expect(mocks.revalidate).not.toHaveBeenCalled();
  });

  it("keeps the shared module loaded when another site still has the plugin on", async () => {
    mocks.othersActive.mockResolvedValue(true);
    expect(await deactivatePluginAdmin("shop", actor)).toEqual({ status: 200, body: { ok: true } });
    expect(mocks.othersActive).toHaveBeenCalledWith("shop", "site-1");
    expect(mocks.runtimeDeactivate).not.toHaveBeenCalled();
    expect(mocks.persistInactive).toHaveBeenCalledWith("site-1", "shop");
  });

  it("only turns off its own row when a sub-site deactivates without purge settings", async () => {
    mocks.isRoot.mockResolvedValue(false);
    expect(await deactivatePluginAdmin("shop", actor)).toEqual({ status: 200, body: { ok: true } });
    expect(mocks.runtimeDeactivate).not.toHaveBeenCalled();
    expect(mocks.runtimeDeleteData).not.toHaveBeenCalled();
    expect(mocks.persistInactive).toHaveBeenCalledWith("site-1", "shop");
    expect(mocks.clearAdminApp).toHaveBeenCalledOnce();
  });

  it("turns the plugin off first, then deletes this site's data for it when a sub-site has delete settings on", async () => {
    mocks.isRoot.mockResolvedValue(false);
    mocks.shouldPurgeData.mockResolvedValue(true);
    mocks.shouldPurgeContent.mockResolvedValue(true);
    mocks.getPlugin.mockResolvedValue({ status: "inactive", manifest: { id: "shop" } });
    mocks.runtimeDeleteData.mockImplementation(async () => {
      expect(mocks.persistInactive).toHaveBeenCalledWith("site-1", "shop");
    });
    expect(await deactivatePluginAdmin("shop", actor)).toEqual({ status: 200, body: { ok: true } });
    await vi.waitFor(() => expect(mocks.purgeStorage).toHaveBeenCalledWith("site-1", "shop"));
    expect(mocks.runtimeDeleteData).toHaveBeenCalledWith("site-1", "shop");
    expect(mocks.purgeContent).toHaveBeenCalledWith("site-1", "shop", { id: "shop" });
  });

  it("answers before the data is deleted, so a long purge cannot time the request out", async () => {
    mocks.isRoot.mockResolvedValue(false);
    mocks.shouldPurgeData.mockResolvedValue(true);
    mocks.getPlugin.mockResolvedValue({ status: "inactive", manifest: { id: "shop" } });
    let finish: () => void = () => undefined;
    mocks.purgeStorage.mockReturnValue(new Promise((resolve) => {
      finish = () => resolve({ ok: true, tables: [] });
    }));
    expect(await deactivatePluginAdmin("shop", actor)).toEqual({ status: 200, body: { ok: true } });
    finish();
  });

  it("keeps a sub-site plugin off when its data cannot be deleted, and logs why", async () => {
    mocks.isRoot.mockResolvedValue(false);
    mocks.shouldPurgeData.mockResolvedValue(true);
    mocks.getPlugin.mockResolvedValue({ status: "inactive", manifest: { id: "shop" } });
    mocks.purgeStorage.mockResolvedValue({ ok: false, tables: [], error: "disk full" });
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(await deactivatePluginAdmin("shop", actor)).toEqual({ status: 200, body: { ok: true } });
    expect(mocks.persistInactive).toHaveBeenCalledWith("site-1", "shop");
    await vi.waitFor(() => expect(logged).toHaveBeenCalledWith("[justflows] plugin data purge failed:", expect.stringContaining("disk full")));
    logged.mockRestore();
  });

  it("leaves the data alone when the plugin was turned on again before the purge started", async () => {
    mocks.isRoot.mockResolvedValue(false);
    mocks.shouldPurgeData.mockResolvedValue(true);
    mocks.getPlugin.mockResolvedValue({ status: "active", manifest: { id: "shop" } });
    expect(await deactivatePluginAdmin("shop", actor)).toEqual({ status: 200, body: { ok: true } });
    await vi.waitFor(() => expect(mocks.getPlugin).toHaveBeenCalled());
    expect(mocks.purgeStorage).not.toHaveBeenCalled();
  });
});


describe("activatePluginAdmin quotas", () => {
  it("checks the active allowance before runtime activation", async () => {
    mocks.enforceQuota.mockResolvedValue(null);
    mocks.runtimeActivate.mockImplementation(async () => {
      expect(mocks.enforceQuota).toHaveBeenCalledWith("shop.enabled", actor.siteId, 0);
      expect(mocks.enforceQuota).toHaveBeenCalledWith("plugins", actor.siteId, 1);
    });
    expect(await activatePluginAdmin("shop", actor)).toEqual({ status: 200, body: { ok: true } });
    expect(mocks.runtimeActivate).toHaveBeenCalledWith(actor.siteId, "shop");
    expect(mocks.persistActive).toHaveBeenCalledWith(actor.siteId, "shop");
  });

  it("refuses activation at the limit without running or persisting the plugin", async () => {
    const block = { status: 409, error: "The limit for Active plugins has been reached (3).", code: "quota_exceeded", meter: "plugins" };
    mocks.enforceQuota.mockResolvedValueOnce(null).mockResolvedValueOnce(block);
    expect(await activatePluginAdmin("shop", actor)).toEqual({ status: 409, body: { error: block.error, code: block.code, meter: block.meter } });
    expect(mocks.runtimeActivate).not.toHaveBeenCalled();
    expect(mocks.persistActive).not.toHaveBeenCalled();
  });

  it("does not consume another slot for an already active plugin", async () => {
    mocks.getPlugin.mockResolvedValue({ status: "active", manifest: { id: "shop" } });
    mocks.enforceQuota.mockResolvedValue(null);
    expect((await activatePluginAdmin("shop", actor)).status).toBe(200);
    expect(mocks.enforceQuota).toHaveBeenCalledWith("shop.enabled", actor.siteId, 0);
    expect(mocks.enforceQuota).not.toHaveBeenCalledWith("plugins", actor.siteId, 1);
  });

  it("refuses activation when the plugin is turned off for the website", async () => {
    const block = { status: 403, error: "Bookings is turned off for this website.", code: "feature_disabled", meter: "justflows.bookings.enabled" };
    mocks.enforceQuota.mockResolvedValue(block);
    expect(await activatePluginAdmin("justflows.bookings", actor)).toEqual({
      status: 403,
      body: { error: block.error, code: block.code, meter: block.meter },
    });
    expect(mocks.runtimeActivate).not.toHaveBeenCalled();
    expect(mocks.persistActive).not.toHaveBeenCalled();
  });
});

describe("activatePluginAdmin with a workspace hold", () => {
  it("refuses with plugin_held and the action path, and never runs the plugin", async () => {
    mocks.enforceQuota.mockResolvedValue(null);
    mocks.hold.mockResolvedValue({ pluginId: "shop", reason: "Verify your account first.", actionPath: "/admin/plugins/justflows.review" });
    const result = await activatePluginAdmin("shop", actor);
    expect(result.status).toBe(403);
    expect(result.body).toMatchObject({ code: "plugin_held", actionPath: "/admin/plugins/justflows.review", reason: "Verify your account first." });
    expect(mocks.runtimeActivate).not.toHaveBeenCalled();
    expect(mocks.persistActive).not.toHaveBeenCalled();
  });

  it("activates as before when nothing is held", async () => {
    mocks.enforceQuota.mockResolvedValue(null);
    mocks.hold.mockResolvedValue(null);
    mocks.getPlugin.mockResolvedValue({ status: "active", manifest: {} });
    expect((await activatePluginAdmin("shop", actor)).status).toBe(200);
    expect(mocks.runtimeActivate).toHaveBeenCalledWith("site-1", "shop");
  });

  it("audits an activation a platform plugin asked for with no person as the actor, and names that plugin", async () => {
    mocks.enforceQuota.mockResolvedValue(null);
    mocks.hold.mockResolvedValue(null);
    mocks.getPlugin.mockResolvedValue({ status: "inactive", manifest: {} });
    expect((await activatePluginAdmin("shop", { siteId: "site-1", userId: null, role: "plugin", via: "justflows.marketplace" })).status).toBe(200);
    expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({ action: "plugin.activated", actorId: null, actorRole: "plugin", target: "shop", detail: "activated by plugin justflows.marketplace" }));
  });
});

describe("activatePluginAdmin on a site whose plugin rows were never read", () => {
  it("brings the bundled plugin rows in before activating", async () => {
    mocks.hold.mockResolvedValue(null);
    mocks.enforceQuota.mockResolvedValue(null);
    mocks.getPlugin.mockResolvedValueOnce(null).mockResolvedValue({ status: "installed", manifest: { id: "hello" } });
    expect((await activatePluginAdmin("hello", actor)).status).toBe(200);
    expect(mocks.syncBundled).toHaveBeenCalledWith("site-1");
    expect(mocks.persistActive).toHaveBeenCalledWith("site-1", "hello");
  });

  it("answers 404 instead of ok for a plugin the site does not have", async () => {
    mocks.hold.mockResolvedValue(null);
    mocks.enforceQuota.mockResolvedValue(null);
    mocks.getPlugin.mockResolvedValue(null);
    expect(await activatePluginAdmin("nope", actor)).toEqual({ status: 404, body: { error: "Plugin not found" } });
    expect(mocks.runtimeActivate).not.toHaveBeenCalled();
    expect(mocks.persistActive).not.toHaveBeenCalled();
  });
});
