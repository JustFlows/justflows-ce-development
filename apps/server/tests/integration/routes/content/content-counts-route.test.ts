// SPDX-License-Identifier: MIT
import express from "express";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

process.env.APP_SECRET = "test-secret-that-is-at-least-32-characters-long";
process.env.STATE = "INSTALLED";

const SITE = "site-1";
let role = "administrator";
type Access = { capabilities: string[]; policy: { scopes: Record<string, unknown> } };
let access: Access = { capabilities: ["content:read", "content:update"], policy: { scopes: {} } };
const queries: { sql: string; params: unknown[] }[] = [];
const fakeDb = {
  async query(sql: string, params: unknown[] = []) {
    queries.push({ sql, params });
    return sql.includes("GROUP BY c.type") ? [{ type: "page", n: "18" }, { type: "product", n: 29 }] : [];
  },
  async run() {}, async close() {},
};
vi.mock("../../../../src/lib/auth/access-policy.js", () => ({
  getEffectiveAccess: async () => access,
  userCan: async () => true,
}));
vi.mock("../../../../src/lib/database/db.js", () => ({ getDb: async () => fakeDb, resetDb: () => {} }));
vi.mock("../../../../src/middleware/auth.js", () => ({
  requireCapability:
    () =>
    (_req: express.Request, _res: express.Response, next: express.NextFunction) => next(),
  requireRole:
    (...roles: string[]) =>
    (_req: express.Request, res: express.Response, next: express.NextFunction) => {
      if (roles.includes(role)) return next();
      res.status(403).json({ error: "forbidden" });
    },
  requireSession: (_req: express.Request, _res: express.Response, next: express.NextFunction) => next(),
}));
vi.mock("../../../../src/lib/content/content-public.js", () => ({
  invalidateContentCache: async () => {},
  invalidateContentCacheForSlug: async () => {},
  overlayWorkingOnRow: (r: unknown) => r,
}));
vi.mock("../../../../src/lib/cache/cache-revalidate.js", () => ({ revalidateOnUpdate: async () => {} }));
vi.mock("../../../../src/lib/i18n/languages-db.js", async (original) => ({
  ...(await original<typeof import("../../../../src/lib/i18n/languages-db.js")>()),
  resolveContentLocale: async (code: string) => code,
}));
/** A site with visibility rules: the scope's SQL stands for "what this viewer may see". */
vi.mock("../../../../src/lib/content/visibility-scope.js", async (original) => ({
  ...(await original<typeof import("../../../../src/lib/content/visibility-scope.js")>()),
  getVisibilityScope: async () => ({ restricted: true, allows: () => false, sql: (alias?: string) => ({ sql: `${alias}.visible_to_viewer = ?`, params: ["viewer"] }) }),
}));
vi.mock("../../../../src/lib/content/visibility-viewer.js", async (original) => ({
  ...(await original<typeof import("../../../../src/lib/content/visibility-viewer.js")>()),
  visibilityViewerFor: async (userId: string) => ({ userId, roles: ["subscriber"], authenticated: true }),
}));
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
  queries.length = 0;
  access = { capabilities: ["content:read", "content:update"], policy: { scopes: {} } };
});

describe("GET /api/content/counts", () => {
  it("counts entries per type in one site-scoped query, once per translation group, without trash", async () => {
    const res = await fetch(`${base}/api/content/counts`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ counts: { page: 18, product: 29 } });
    expect(queries).toHaveLength(1);
    expect(queries[0]!.sql).toContain("COUNT(DISTINCT COALESCE(c.translation_group_id, c.id))");
    expect(queries[0]!.sql).toContain("c.trashed_at IS NULL");
    expect(queries[0]!.params[0]).toBe(SITE);
  });

  it("counts only what the user may read", async () => {
    access = {
      capabilities: ["content:read"],
      policy: { scopes: { "content:read": { contentTypes: ["post"], locales: ["nl-NL"], ownership: "self" } } },
    };
    const res = await fetch(`${base}/api/content/counts`);
    expect(res.status).toBe(200);
    const { sql, params } = queries[0]!;
    expect(sql).toContain("c.type IN (?)");
    expect(sql).toContain("c.locale IN (?)");
    expect(sql).toContain("c.author_id = ?");
    /** No update rights: published entries only. */
    expect(sql).toContain("c.status = 'published'");
    /** Nor what the visibility rules hide from them. */
    expect(sql).toContain("c.visible_to_viewer = ?");
    expect(params).toEqual([SITE, "post", "nl-NL", "user-1", "viewer"]);
  });

  it("refuses users who cannot read content", async () => {
    access = { capabilities: [], policy: { scopes: {} } };
    expect((await fetch(`${base}/api/content/counts`)).status).toBe(403);
    expect(queries).toHaveLength(0);
  });
});
