// SPDX-License-Identifier: MIT

import express from "express";
import type { AddressInfo } from "node:net";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Deleting a plugin on the main site never removes the data of the other
 * sites that use it unless the operator says so. Without an answer the route
 * asks; `keep` purges this site while the others still hold the plugin, so
 * the shared tables stay; `delete` removes it elsewhere first.
 */
const state = vi.hoisted(() => ({
  otherSites: 0,
  purgeData: true,
  purgeContent: false,
  steps: [] as string[],
}));

vi.mock("../../../../src/middleware/auth.js", () => ({
  requireRole: () => (req: express.Request, _res: express.Response, next: express.NextFunction) => {
    (req as unknown as { session: unknown }).session = { userId: "user-1", siteId: "site-1", role: "administrator", email: "admin@example.com" };
    next();
  },
  requireSession: (_req: unknown, _res: unknown, next: () => void) => next(),
}));
vi.mock("../../../../src/lib/tenancy/access.js", () => ({ isInstallationRootRequest: () => true }));
vi.mock("../../../../src/lib/plugins/plugin-requirements.js", () => ({
  pluginRequirementError: async () => null,
  pluginDependentsError: async () => null,
}));
vi.mock("../../../../src/lib/plugins/plugins-db.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../src/lib/plugins/plugins-db.js")>()),
  getPlugin: async () => ({ plugin_id: "justflows.shop", version: "1.0.0", status: "active", manifest: {} }),
  deletePlugin: async () => void state.steps.push("deleteRow"),
}));
vi.mock("../../../../src/lib/plugins/plugin-multisite.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../src/lib/plugins/plugin-multisite.js")>()),
  countOtherSitesWithPlugin: async () => state.otherSites,
  otherSitesHavePlugin: async () => !state.steps.includes("removeFromOtherSites") && state.otherSites > 0,
}));
vi.mock("../../../../src/lib/plugins/plugin-runtime.js", () => ({
  runtimeDeactivatePlugin: async () => void state.steps.push("deactivate"),
  runtimeDeletePluginData: async () => void state.steps.push("deleteData"),
  runtimeUnloadPlugin: async () => void state.steps.push("unload"),
  getRuntimeHooks: () => ({ dispatchAction: async () => undefined }),
}));
vi.mock("../../../../src/lib/plugins/plugin-purge.js", () => ({
  purgeOtherPluginVersions: () => ({ ok: true, removed: [] }),
  purgePluginFiles: () => ({ ok: true }),
  purgePluginStorage: async () => {
    state.steps.push("purgeStorage");
    return { ok: true, tables: [] };
  },
  purgePluginContent: async () => ({ ok: true, types: [], pages: 0 }),
  shouldPurgePluginContent: async () => state.purgeContent,
  shouldPurgePluginData: async () => state.purgeData,
}));
vi.mock("../../../../src/lib/database/db.js", () => ({
  getDb: async () => ({
    query: async () => [],
    run: async (sql: string) => {
      if (sql.startsWith("DELETE FROM plugins")) state.steps.push("removeFromOtherSites");
    },
  }),
}));
vi.mock("../../../../src/lib/security/audit-log.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../src/lib/security/audit-log.js")>()),
  auditFromRequest: () => undefined,
}));
vi.mock("../../../../src/lib/security/extension-integrity.js", () => ({ invalidateIntegrityCache: () => undefined }));
vi.mock("../../../../src/lib/cache/cache-revalidate.js", () => ({ revalidateOnUpdate: async () => undefined }));

const { default: pluginRoutes } = await import("../../../../src/routes/extensions/plugins.js");

const app = express();
app.use(express.json());
app.use("/api/plugins", pluginRoutes);
const server = app.listen(0);
await new Promise((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/plugins`;
afterAll(() => new Promise((resolve) => server.close(() => resolve(null))));

beforeEach(() => {
  state.otherSites = 0;
  state.purgeData = true;
  state.purgeContent = false;
  state.steps = [];
});

describe("DELETE /api/plugins/:id with other sites", () => {
  it("asks before deleting other sites' data and removes nothing", async () => {
    state.otherSites = 2;
    const res = await fetch(`${base}/justflows.shop`, { method: "DELETE" });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "other_sites_data", otherSites: 2 });
    expect(state.steps).toEqual([]);
  });

  it("keep: purges this site while the others still have it, then removes it there", async () => {
    state.otherSites = 2;
    const res = await fetch(`${base}/justflows.shop?otherSites=keep`, { method: "DELETE" });
    expect(res.status).toBe(200);
    expect(state.steps.slice(0, 3)).toEqual(["deleteData", "purgeStorage", "removeFromOtherSites"]);
  });

  it("delete: removes it on the other sites first so the tables can go", async () => {
    state.otherSites = 2;
    const res = await fetch(`${base}/justflows.shop?otherSites=delete`, { method: "DELETE" });
    expect(res.status).toBe(200);
    expect(state.steps.slice(0, 3)).toEqual(["removeFromOtherSites", "deleteData", "purgeStorage"]);
  });

  it("asks nothing and runs no delete hook when this site keeps its data", async () => {
    state.otherSites = 2;
    state.purgeData = false;
    const res = await fetch(`${base}/justflows.shop`, { method: "DELETE" });
    expect(res.status).toBe(200);
    expect(state.steps).not.toContain("deleteData");
    expect(state.steps).not.toContain("purgeStorage");
    expect(state.steps).toContain("removeFromOtherSites");
  });

  it("asks nothing when no other site uses the plugin", async () => {
    const res = await fetch(`${base}/justflows.shop`, { method: "DELETE" });
    expect(res.status).toBe(200);
    expect(state.steps.slice(0, 3)).toEqual(["deleteData", "purgeStorage", "removeFromOtherSites"]);
  });
});
