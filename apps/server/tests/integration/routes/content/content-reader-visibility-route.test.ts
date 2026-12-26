// SPDX-License-Identifier: MIT
import express from "express";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

process.env.APP_SECRET = "test-secret-that-is-at-least-32-characters-long";
process.env.STATE = "INSTALLED";

const SITE = "site-1";
/** `subscriber` holds only content:read; `editor` may update every entry. */
let role: "subscriber" | "editor" = "subscriber";
const capabilities = () => (role === "editor" ? ["content:read", "content:update"] : ["content:read"]);

const published = { status: "published", published_at: "2026-01-01 00:00:00", trashed_at: null, locale: "en-US", version: 1, blocks: "{\"version\":1,\"blocks\":[]}", fields: "{}" };
const rows: Record<string, Record<string, unknown>> = {
  open: { ...published, id: "open", site_id: SITE, type: "page", title: "Open", slug: "open", author_id: "user-2", translation_group_id: null },
  "members-only": { ...published, id: "members-only", site_id: SITE, type: "page", title: "Premium", slug: "premium", author_id: "user-2", translation_group_id: "group-1" },
  "my-restricted": { ...published, id: "my-restricted", site_id: SITE, type: "page", title: "Mine", slug: "mine", author_id: "user-1", translation_group_id: null },
};
const queries: { sql: string; params: unknown[] }[] = [];
const fakeDb = {
  async query(sql: string, params: unknown[] = []) {
    queries.push({ sql, params });
    if (sql.startsWith("SELECT * FROM content WHERE id = ?")) {
      const row = rows[String(params[0])];
      return row ? [row] : [];
    }
    return [];
  },
  async run() {}, async close() {},
};

vi.mock("../../../../src/lib/auth/access-policy.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../src/lib/auth/access-policy.js")>()),
  getEffectiveAccess: async () => ({ capabilities: capabilities(), policy: { scopes: {} } }),
  userCan: async (_session: unknown, capability: string) => capabilities().includes(capability),
}));
/** The site's visibility rules let this viewer see only the entry `open`. */
vi.mock("../../../../src/lib/content/visibility-scope.js", async (original) => ({
  ...(await original<typeof import("../../../../src/lib/content/visibility-scope.js")>()),
  getVisibilityScope: async () => ({
    restricted: true,
    allows: (item: { id: string }) => item.id === "open",
    sql: (alias?: string) => ({ sql: `${alias}.visible_to_viewer = ?`, params: ["viewer"] }),
  }),
}));
vi.mock("../../../../src/lib/content/visibility-viewer.js", async (original) => ({
  ...(await original<typeof import("../../../../src/lib/content/visibility-viewer.js")>()),
  visibilityViewerFor: async (userId: string) => ({ userId, roles: ["subscriber"], authenticated: true }),
}));
vi.mock("../../../../src/lib/tenancy/quotas.js", async (original) => ({ ...(await original<object>()), enforceQuota: async () => null }));
vi.mock("../../../../src/lib/tenancy/site-features.js", async (original) => ({ ...(await original<object>()), contentTypesTurnedOff: async () => new Set<string>() }));
vi.mock("../../../../src/lib/database/db.js", () => ({ getDb: async () => fakeDb, resetDb: () => {} }));
vi.mock("../../../../src/middleware/auth.js", () => ({
  requireCapability: () => (_req: express.Request, _res: express.Response, next: express.NextFunction) => next(),
  requireRole: () => (_req: express.Request, _res: express.Response, next: express.NextFunction) => next(),
  requireSession: (_req: express.Request, _res: express.Response, next: express.NextFunction) => next(),
}));
vi.mock("../../../../src/lib/content/content-public.js", () => ({
  invalidateContentCache: async () => {},
  invalidateContentCacheForSlug: async () => {},
  overlayWorkingOnRow: (r: unknown) => r,
}));
vi.mock("../../../../src/lib/cache/cache-revalidate.js", () => ({ revalidateOnUpdate: async () => {} }));
vi.mock("../../../../src/lib/plugins/plugin-runtime.js", () => ({
  getRuntimeHooks: () => ({
    dispatchAction: async () => {},
    dispatchGate: async () => {},
    applyFilter: async (_n: string, v: unknown) => v,
    has: () => false,
  }),
  ensurePluginRuntime: async () => {},
  getPluginLoader: () => null,
}));

const { default: contentRoutes } = await import("../../../../src/routes/content/content.js");

let server: Server;
let base = "";

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as unknown as { session: unknown }).session = { siteId: SITE, userId: "user-1", role };
    next();
  });
  app.use("/api/content", contentRoutes);
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise((r) => server.close(() => r(null))));

beforeEach(() => {
  role = "subscriber";
  queries.length = 0;
});

describe("admin content API for members", () => {
  it("hides a published entry the visibility rules hide from the member", async () => {
    const res = await fetch(`${base}/api/content/members-only`);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "Not found" });
  });

  it("still opens an entry the member may see, and their own restricted entry", async () => {
    expect((await fetch(`${base}/api/content/open`)).status).toBe(200);
    expect((await fetch(`${base}/api/content/my-restricted`)).status).toBe(200);
  });

  it("opens every entry to someone who can update it", async () => {
    role = "editor";
    expect((await fetch(`${base}/api/content/members-only`)).status).toBe(200);
  });

  it("filters the member's list by the visibility rules", async () => {
    expect((await fetch(`${base}/api/content?type=page`)).status).toBe(200);
    const list = queries.find((query) => query.sql.includes("FROM content c"))!;
    expect(list.sql).toContain("c.visible_to_viewer = ?");
    expect(list.sql).toContain("c.type NOT IN ('account', 'auth')");
    expect(list.params).toContain("viewer");
  });

  it("filters the member's numbered pages by the visibility rules", async () => {
    expect((await fetch(`${base}/api/content?type=page&page=1`)).status).toBe(200);
    const listed = queries.filter((query) => query.sql.includes("visible_to_viewer"));
    expect(listed.length).toBeGreaterThan(0);
  });

  it("does not filter an editor's list", async () => {
    role = "editor";
    expect((await fetch(`${base}/api/content?type=page`)).status).toBe(200);
    expect(queries.some((query) => query.sql.includes("visible_to_viewer"))).toBe(false);
  });
});
