// SPDX-License-Identifier: MIT
import express from "express";
import { readFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

process.env.APP_SECRET = "test-secret-that-is-at-least-32-characters-long";

/** Plan features this test turns off for the site. */
const plan = vi.hoisted(() => ({ off: new Set<string>() }));
vi.mock("../../../src/lib/tenancy/quotas.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/lib/tenancy/quotas.js")>()),
  enforceQuota: async (key: string) =>
    plan.off.has(key) ? { status: 403, error: "This feature is not included in your plan.", code: "feature_disabled", meter: key } : null,
}));

vi.mock("../../../src/middleware/auth.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/middleware/auth.js")>()),
  requireCapability: () => (_req: express.Request, _res: express.Response, next: express.NextFunction) => next(),
}));

vi.mock("../../../src/lib/auth/api-keys.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/lib/auth/api-keys.js")>()),
  keyCan: async () => true,
}));

const menuWrites: string[] = [];
vi.mock("../../../src/lib/navigation/menus-db.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/lib/navigation/menus-db.js")>()),
  listMenus: async () => [],
  getMenuBySlug: async () => null,
  createMenu: async (_site: string, slug: string, name: string) => {
    menuWrites.push(`create:${slug}`);
    return { id: "m1", site_id: "site-1", slug, name, items: [], design: {}, schemaVersion: 1, draftItems: null, draftDesign: null };
  },
  deleteMenu: async (_site: string, slug: string) => {
    menuWrites.push(`delete:${slug}`);
    return true;
  },
}));

vi.mock("../../../src/lib/cache/cache-revalidate.js", () => ({
  revalidateOnUpdate: async () => ({ revalidated: [], skipped: true }),
}));
vi.mock("../../../src/lib/security/audit-log.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/lib/security/audit-log.js")>()),
  auditFromRequest: () => undefined,
}));

const { default: menusRoutes } = await import("../../../src/routes/design/menus.js");
const { apiFeatureGate } = await import("../../../src/lib/tenancy/site-features.js");
const { default: manageApiRoutes, manageApiFeature } = await import("../../../src/routes/manage-api/index.js");

let server: Server;
let base = "";

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as unknown as { session: unknown }).session = { siteId: "site-1", userId: "user-1", role: "administrator" };
    (req as unknown as { apiKey: unknown }).apiKey = { id: "key-1" };
    (req as unknown as { apiKeyOwner: unknown }).apiKeyOwner = { siteId: "site-1", userId: "user-1", role: "administrator" };
    next();
  });
  app.use("/api", apiFeatureGate);
  app.use("/api/menus", menusRoutes);
  app.use("/api/manage/v1", manageApiRoutes);
  server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await new Promise((resolve) => server.close(() => resolve(null)));
});
beforeEach(() => {
  plan.off.clear();
  menuWrites.length = 0;
});

function send(method: string, path: string, body?: unknown) {
  return fetch(`${base}${path}`, {
    method,
    headers: body ? { "content-type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
}

describe("menus follow the Design plan feature", () => {
  it("refuses menu changes in the admin API when Design is off, but still lists menus", async () => {
    plan.off.add("feature.design");
    const created = await send("POST", "/api/menus", { slug: "footer", name: "Footer" });
    expect(created.status).toBe(403);
    expect(await created.json()).toMatchObject({ code: "feature_disabled" });
    expect((await send("DELETE", "/api/menus/footer")).status).toBe(403);
    expect((await send("PUT", "/api/menus/footer", { items: [] })).status).toBe(403);
    expect(menuWrites).toEqual([]);
    expect((await send("GET", "/api/menus")).status).toBe(200);
  });

  it("allows menu changes when Design is on", async () => {
    expect((await send("POST", "/api/menus", { slug: "footer", name: "Footer" })).status).toBe(200);
    expect(menuWrites).toEqual(["create:footer"]);
  });

  it("refuses menu changes through the management API (and so MCP) when Design is off", async () => {
    plan.off.add("feature.design");
    expect((await send("POST", "/api/manage/v1/menus", { slug: "footer", name: "Footer" })).status).toBe(403);
    expect((await send("PUT", "/api/manage/v1/menus/footer", { items: [] })).status).toBe(403);
    expect((await send("DELETE", "/api/manage/v1/menus/footer")).status).toBe(403);
    expect(menuWrites).toEqual([]);
    plan.off.clear();
    expect((await send("POST", "/api/manage/v1/menus", { slug: "footer", name: "Footer" })).status).toBe(201);
  });
});

describe("management API follows the same plan features as the admin API", () => {
  it.each([
    ["GET", "/comments", "feature.comments"],
    ["POST", "/comment-rules", "feature.comments"],
    ["DELETE", "/comment-spam-terms/x", "feature.comments"],
    ["PATCH", "/comment-spam-policy", "feature.comments"],
    ["GET", "/trash", "feature.trash"],
    ["PUT", "/email-templates/welcome", "feature.emails"],
    ["GET", "/languages", "feature.languages"],
    ["POST", "/redirects", "feature.redirects"],
    ["GET", "/webhooks", "feature.webhooks"],
    ["POST", "/plugins/acme/activate", "feature.plugins"],
    ["PUT", "/permalinks", "feature.permalinks"],
    ["POST", "/static-export/run", "feature.tools"],
    ["PUT", "/menus/main", "feature.design"],
    ["POST", "/roles", "feature.roles"],
  ])("%s %s needs %s", async (method, path, feature) => {
    expect(manageApiFeature(method, path)).toBe(feature);
    plan.off.add(feature);
    const res = await send(method, `/api/manage/v1${path}`, method === "GET" || method === "DELETE" ? undefined : {});
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: "feature_disabled", meter: feature });
  });

  it("leaves reads of menus and the rest of roles open, and routes without a plan feature alone", () => {
    expect(manageApiFeature("GET", "/menus")).toBeNull();
    expect(manageApiFeature("PATCH", "/roles/editor")).toBeNull();
    expect(manageApiFeature("GET", "/content")).toBeNull();
    /** A prefix only matches a whole path segment. */
    expect(manageApiFeature("GET", "/commentsx")).toBeNull();
  });
});

describe("static export follows the Tools plan feature", () => {
  it("refuses the management API's static export when Tools is off", async () => {
    plan.off.add("feature.tools");
    for (const [method, path] of [
      ["GET", "/api/manage/v1/static-export"],
      ["POST", "/api/manage/v1/static-export/run"],
      ["POST", "/api/manage/v1/static-export/clear"],
    ] as const) {
      const res = await send(method, path, method === "POST" ? {} : undefined);
      expect(res.status, path).toBe(403);
      expect(await res.json()).toMatchObject({ code: "feature_disabled" });
    }
  });

  it("puts the admin static export API behind the Tools feature, through the one admin API gate", async () => {
    const source = readFileSync(new URL("../../../src/register-routes.ts", import.meta.url), "utf8");
    expect(source).toMatch(/app\.use\("\/api", apiFeatureGate\)/);
    plan.off.add("feature.tools");
    const res = await send("POST", "/api/static-export/run", {});
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: "feature_disabled", meter: "feature.tools" });
  });
});
