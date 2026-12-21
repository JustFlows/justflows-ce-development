// SPDX-License-Identifier: MIT

import express from "express";
import type { AddressInfo } from "node:net";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Deleting a plugin removes its package for every site, so it is refused
 * while an active plugin anywhere `requires` it, before anything is purged.
 */
const state = vi.hoisted(() => ({
  dependents: null as string | null,
  dependentCalls: [] as unknown[][],
  destructive: [] as string[],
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
  pluginDependentsError: async (...args: unknown[]) => {
    state.dependentCalls.push(args);
    return state.dependents;
  },
}));
vi.mock("../../../../src/lib/plugins/plugins-db.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../src/lib/plugins/plugins-db.js")>()),
  getPlugin: async () => ({ id: "justflows.shop", version: "1.0.0", manifest: {} }),
}));
vi.mock("../../../../src/lib/plugins/plugin-runtime.js", () => ({
  runtimeDeactivatePlugin: async () => void state.destructive.push("deactivate"),
  runtimeDeletePluginData: async () => void state.destructive.push("deleteData"),
  runtimeUnloadPlugin: async () => void state.destructive.push("unload"),
  getRuntimeHooks: () => null,
}));
vi.mock("../../../../src/lib/plugins/plugin-purge.js", () => ({
  purgeOtherPluginVersions: async () => void state.destructive.push("purgeVersions"),
  purgePluginFiles: async () => void state.destructive.push("purgeFiles"),
  purgePluginStorage: async () => void state.destructive.push("purgeStorage"),
  purgePluginContent: async () => ({ ok: true }),
  shouldPurgePluginContent: async () => false,
  shouldPurgePluginData: async () => false,
}));
vi.mock("../../../../src/lib/database/db.js", () => ({
  getDb: async () => ({ query: async () => [], run: async (sql: string) => void state.destructive.push(sql) }),
}));

const { default: pluginRoutes } = await import("../../../../src/routes/extensions/plugins.js");

const app = express();
app.use(express.json());
app.use("/api/plugins", pluginRoutes);
const server = app.listen(0);
await new Promise((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/plugins`;
afterAll(() => new Promise((resolve) => server.close(() => resolve(null))));

beforeEach(() => {
  state.dependents = null;
  state.dependentCalls = [];
  state.destructive = [];
});

describe("DELETE /api/plugins/:id", () => {
  it("refuses while an active plugin on any site requires it, and removes nothing", async () => {
    state.dependents = "Deactivate Quotes on every site first: it needs this plugin.";
    const res = await fetch(`${base}/justflows.shop`, { method: "DELETE" });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "Deactivate Quotes on every site first: it needs this plugin." });
    expect(state.dependentCalls).toEqual([["site-1", "justflows.shop", "delete"]]);
    expect(state.destructive).toEqual([]);
  });
});
