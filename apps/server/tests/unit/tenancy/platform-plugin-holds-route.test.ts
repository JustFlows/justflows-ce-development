// SPDX-License-Identifier: MIT
import express from "express";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  operator: true,
  setHold: vi.fn(),
  clearHold: vi.fn(),
  runs: [] as Array<{ sql: string; params: unknown[] }>,
}));

vi.mock("../../../src/middleware/auth.js", () => ({
  requireSession: (req: { session?: unknown }, _res: unknown, next: () => void) => {
    req.session = { userId: "11111111-1111-4111-8111-111111111111", siteId: "root-site", role: "administrator" };
    next();
  },
}));
vi.mock("../../../src/lib/tenancy/access.js", () => ({ isPlatformOperator: async () => mocks.operator }));
vi.mock("../../../src/lib/database/db.js", () => ({
  getControlDb: async () => ({
    run: async (sql: string, params: unknown[]) => {
      mocks.runs.push({ sql, params });
    },
    query: async () => [],
  }),
}));
vi.mock("../../../src/lib/tenancy/workspace-record.js", () => ({
  loadPlatformWorkspace: async (id: string) => (id === "ws-a" ? { workspace: { id }, sites: [{ id: "site-a" }] } : null),
  updatePlatformWorkspace: vi.fn(),
}));
vi.mock("../../../src/lib/tenancy/registry.js", () => ({ installationRootSiteId: async () => "root-site" }));
vi.mock("../../../src/lib/tenancy/plugin-holds.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/lib/tenancy/plugin-holds.js")>()),
  listHolds: async ({ tenantId }: { tenantId: string }) =>
    tenantId === "*" ? [{ tenantId: "*", pluginId: "justflows.store", effect: "hold" }] : [],
  heldPluginsForWorkspace: async () => new Map([["justflows.store", { pluginId: "justflows.store", reason: null, actionPath: null }]]),
  setHold: mocks.setHold,
  clearHold: mocks.clearHold,
}));

vi.mock("../../../src/lib/tenancy/feature-holds.js", () => ({
  listFeatureHolds: async ({ tenantId }: { tenantId: string }) =>
    tenantId === "ws-a" ? [{ tenantId, feature: "feature.publicTheme", pluginId: "justflows.marketplace", reason: null, createdAt: "", updatedAt: "" }] : [],
}));

const { default: router } = await import("../../../src/routes/platform/tenants.js");

let server: Server;
let base: string;
beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use("/api/platform", router);
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/platform`;
});
afterAll(() => new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve()))));

beforeEach(() => {
  mocks.operator = true;
  mocks.runs = [];
  mocks.setHold.mockReset();
  mocks.clearHold.mockReset();
});

describe("Platform → Workspace plugin holds", () => {
  it("shows an operator the holds that touch the workspace and which are in effect", async () => {
    const res = await fetch(`${base}/tenants/ws-a/plugin-holds`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      root: false,
      holds: [{ tenantId: "*", pluginId: "justflows.store", effect: "hold" }],
      inEffect: [{ pluginId: "justflows.store", reason: null, actionPath: null }],
    });
  });

  it("is closed to anyone who is not a platform operator", async () => {
    mocks.operator = false;
    expect((await fetch(`${base}/tenants/ws-a/plugin-holds`)).status).toBe(403);
    const put = await fetch(`${base}/tenants/ws-a/plugin-holds/justflows.store`, { method: "PUT", headers: { "content-type": "application/json" }, body: "{}" });
    expect(put.status).toBe(403);
    expect(mocks.setHold).not.toHaveBeenCalled();
  });

  it("lets an operator set and clear a hold, and audits both", async () => {
    mocks.setHold.mockResolvedValue({ tenantId: "ws-a", pluginId: "justflows.store", effect: "release" });
    const put = await fetch(`${base}/tenants/ws-a/plugin-holds/justflows.store`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ effect: "release", reason: "Checked by hand" }),
    });
    expect(put.status).toBe(200);
    expect(mocks.setHold).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId: "ws-a", pluginId: "justflows.store", effect: "release" }),
      "operator:11111111-1111-4111-8111-111111111111",
    );
    mocks.clearHold.mockResolvedValue(true);
    expect((await fetch(`${base}/tenants/ws-a/plugin-holds/justflows.store`, { method: "DELETE" })).status).toBe(200);
    expect(mocks.runs.map((run) => run.params[2])).toEqual(["plugin.hold_set", "plugin.hold_cleared"]);
  });

  it("refuses an invalid body", async () => {
    const res = await fetch(`${base}/tenants/ws-a/plugin-holds/justflows.store`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ effect: "pause" }),
    });
    expect(res.status).toBe(400);
  });

  it("answers 404 for an unknown workspace", async () => {
    expect((await fetch(`${base}/tenants/ws-missing/plugin-holds`)).status).toBe(404);
  });
});

describe("GET /tenants/:id/feature-holds (#408)", () => {
  it("lists the workspace's feature holds with each switch's label", async () => {
    const res = await fetch(`${base}/tenants/ws-a/feature-holds`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ holds: [expect.objectContaining({ feature: "feature.publicTheme", label: "Public website", pluginId: "justflows.marketplace" })] });
  });

  it("is a 404 for an unknown workspace", async () => {
    expect((await fetch(`${base}/tenants/ws-x/feature-holds`)).status).toBe(404);
  });
});
