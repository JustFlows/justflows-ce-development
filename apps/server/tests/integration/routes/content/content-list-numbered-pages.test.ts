// SPDX-License-Identifier: MIT
import express from "express";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

process.env.APP_SECRET = "test-secret-that-is-at-least-32-characters-long";
process.env.STATE = "INSTALLED";

const SITE = "site-1";
let role = "administrator";
const queries: { sql: string; params: unknown[] }[] = [];
/** Answers the count query with `counts`, the page query with `rows`, the translations query with `siblings`. */
let counts: Record<string, unknown> = {};
let rows: Record<string, unknown>[] = [];
let siblings: Record<string, unknown>[] = [];
const fakeDb = {
  async query(sql: string, params: unknown[] = []) {
    queries.push({ sql, params });
    if (sql.includes("AS all_count")) return [counts];
    if (sql.includes("LIMIT ? OFFSET ?")) return rows;
    if (sql.includes("SELECT c.id, c.locale, c.translation_group_id")) return siblings;
    return [];
  },
  async run() {}, async close() {},
};
vi.mock("../../../../src/lib/i18n/languages-db.js", async (original) => ({
  ...(await original<typeof import("../../../../src/lib/i18n/languages-db.js")>()),
  resolveContentLocale: async (code: string) => code,
  getDefaultLocale: async () => "en-US",
}));
vi.mock("../../../../src/lib/auth/access-policy.js", () => ({
  getEffectiveAccess: async () => ({
    capabilities: ["content:read", "content:update"],
    policy: { scopes: {} },
  }),
  userCan: async () => true,
}));
/** Every content type switched on (#408). */
vi.mock("../../../../src/lib/tenancy/quotas.js", async (original) => ({ ...(await original<object>()), enforceQuota: async () => null }));
vi.mock("../../../../src/lib/tenancy/site-features.js", async (original) => ({ ...(await original<object>()), contentTypesTurnedOff: async () => new Set<string>() }));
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
  counts = { all_count: 120, published_count: "70", draft_count: 50, scheduled_count: 3, matched_count: 120 };
  rows = [
    { id: "p1", site_id: SITE, type: "page", title: "Home", slug: "home", locale: "en-US", translation_group_id: "g1", status: "published", updated_at: "2026-12-01" },
  ];
  siblings = [
    { id: "p1", locale: "en-US", translation_group_id: "g1" },
    { id: "p2", locale: "nl-NL", translation_group_id: "g1" },
  ];
});

it("answers a numbered page with the total, the status tab counts and each row's translations", async () => {
  const res = await fetch(`${base}/api/content?page=2&pageSize=50`);
  expect(res.status).toBe(200);
  const body = await res.json();
  expect(body).toMatchObject({ total: 120, page: 2, pageSize: 50, nextCursor: null });
  expect(body.statusCounts).toEqual({ all: 120, published: 70, draft: 50, scheduled: 3 });
  expect(body.items).toHaveLength(1);
  expect(body.items[0].translations).toEqual([{ id: "p1", locale: "en-US" }, { id: "p2", locale: "nl-NL" }]);
  const page = queries.find((q) => q.sql.includes("LIMIT ? OFFSET ?"))!;
  expect(page.sql).toContain("c.trashed_at IS NULL");
  expect(page.sql).toContain("ORDER BY c.updated_at DESC, c.id DESC");
  expect(page.params.slice(-2)).toEqual([50, 50]);
});

it("clamps a page past the end to the last page", async () => {
  const res = await fetch(`${base}/api/content?page=9&pageSize=50`);
  const body = await res.json();
  expect(body.page).toBe(3);
  expect(queries.find((q) => q.sql.includes("LIMIT ? OFFSET ?"))!.params.slice(-2)).toEqual([50, 100]);
});

it("skips the page query when nothing matches", async () => {
  counts = { all_count: 0, published_count: null, draft_count: null, scheduled_count: null, matched_count: null };
  const res = await fetch(`${base}/api/content?page=4`);
  const body = await res.json();
  expect(body).toMatchObject({ items: [], total: 0, page: 1, pageSize: 50 });
  expect(body.statusCounts).toEqual({ all: 0, published: 0, draft: 0, scheduled: 0 });
  expect(queries).toHaveLength(1);
});

it("counts the status tab in the total but not in the tab counts", async () => {
  counts = { ...counts, matched_count: 50 };
  const res = await fetch(`${base}/api/content?page=1&status=draft`);
  const body = await res.json();
  expect(body.total).toBe(50);
  const count = queries.find((q) => q.sql.includes("AS all_count"))!;
  expect(count.sql).toContain("SUM(CASE WHEN c.status = ? THEN 1 ELSE 0 END) AS matched_count");
  expect(count.params[0]).toBe("draft");
  const page = queries.find((q) => q.sql.includes("LIMIT ? OFFSET ?"))!;
  expect(page.sql).toMatch(/AND c\.status = \?\s+ORDER BY/);
});

it("lists each translation group once in the default language unless a language is chosen", async () => {
  await fetch(`${base}/api/content?page=1&group=1&type=product`);
  const grouped = queries.find((q) => q.sql.includes("AS all_count"))!;
  expect(grouped.sql).toContain("NOT EXISTS (SELECT 1 FROM content o WHERE o.site_id = ? AND o.trashed_at IS NULL AND o.type = ?");
  expect(grouped.params.filter((p) => p === "en-US")).toHaveLength(4);
  expect(grouped.params.filter((p) => p === "product")).toHaveLength(2);

  queries.length = 0;
  await fetch(`${base}/api/content?page=1&group=1&locale=nl-NL`);
  const oneLanguage = queries.find((q) => q.sql.includes("AS all_count"))!;
  expect(oneLanguage.sql).not.toContain("NOT EXISTS");
  expect(oneLanguage.sql).toContain("AND c.locale = ?");
  expect(oneLanguage.params).toContain("nl-NL");
});

it("filters author, recent updates and a term (on any translation) in SQL", async () => {
  await fetch(`${base}/api/content?page=1&author=me&updated=7d&term=t-1`);
  const count = queries.find((q) => q.sql.includes("AS all_count"))!;
  expect(count.sql).toContain("AND c.author_id = ?");
  expect(count.sql).toContain("AND c.updated_at >= ?");
  expect(count.sql).toContain("COALESCE(c.translation_group_id, c.id) IN (SELECT COALESCE(t.translation_group_id, t.id) FROM content t JOIN content_terms ct");
  expect(count.params).toContain("user-1");
  expect(count.params).toContain("t-1");
  const since = count.params.find((p) => typeof p === "string" && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(p)) as string;
  const age = Date.now() - new Date(`${since.replace(" ", "T")}Z`).getTime();
  expect(age).toBeGreaterThan(7 * 86_400_000 - 60_000);
  expect(age).toBeLessThan(7 * 86_400_000 + 60_000);
});

it("refuses a malformed term on a numbered page without querying", async () => {
  const res = await fetch(`${base}/api/content?page=1&term=${encodeURIComponent("x' OR 1=1")}`);
  expect(res.status).toBe(400);
  expect(queries).toHaveLength(0);
});

it("keeps the cursor answer without page", async () => {
  rows = [];
  const res = await fetch(`${base}/api/content?limit=5`);
  const body = await res.json();
  expect(body).toEqual({ items: [], nextCursor: null, total: 0 });
  expect(queries).toHaveLength(1);
});
