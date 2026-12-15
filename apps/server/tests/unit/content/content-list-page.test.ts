// SPDX-License-Identifier: MIT
import { expect, it } from "vitest";
import { contentPageParams, pageContentList } from "../../../src/lib/content/content-list-page.js";

const base = {
  siteId: "site-1",
  userId: "user-1",
  page: 1,
  pageSize: 50,
  defaultLocale: "nl-NL",
  revisionSelect: "NULL AS working_revision_id",
  revisionJoin: "",
  revisionParams: [],
};

it("reads page and size from the query, clamped", () => {
  expect(contentPageParams({})).toEqual({ page: 1, pageSize: 50 });
  expect(contentPageParams({ page: "0", pageSize: "500" })).toEqual({ page: 1, pageSize: 100 });
  expect(contentPageParams({ page: "3", limit: "20" })).toEqual({ page: 3, pageSize: 20 });
  expect(contentPageParams({ page: "abc", pageSize: "-4" })).toEqual({ page: 1, pageSize: 1 });
});

it("applies the editorial reach to a group's other entries too, on their own alias", async () => {
  const queries: Array<{ sql: string; params: unknown[] }> = [];
  const db = {
    async query<T>(sql: string, params: unknown[] = []): Promise<T[]> {
      queries.push({ sql, params });
      return [{ all_count: 0, matched_count: 0 }] as T[];
    },
  };
  await pageContentList(db, {
    ...base,
    group: true,
    ownOnly: true,
    scopeLocales: ["nl-NL"],
    editorial: { sql: " AND c.trashed_at IS NULL AND ((c.status = 'published') OR c.author_id = ?)", params: ["user-1"] },
  });
  const sql = queries[0]!.sql;
  const inner = sql.slice(sql.indexOf("NOT EXISTS"));
  expect(inner).toContain("((o.status = 'published') OR o.author_id = ?)");
  expect(inner).toContain("o.locale IN (?)");
  expect(inner).not.toMatch(/\bc\.status/);
  /** Prefers the default language, then the group's source entry, then the newest. */
  expect(inner).toContain("CASE WHEN o.locale = ? THEN 0 WHEN o.id = COALESCE(o.translation_group_id, o.id) THEN 1 ELSE 2 END");
  expect(inner).toContain("o.updated_at > c.updated_at");
  expect(sql.split("?").length - 1).toBe(queries[0]!.params.length);
});

it("binds exactly one parameter per placeholder on every query", async () => {
  const queries: Array<{ sql: string; params: unknown[] }> = [];
  const db = {
    async query<T>(sql: string, params: unknown[] = []): Promise<T[]> {
      queries.push({ sql, params });
      if (sql.includes("AS all_count")) return [{ all_count: 1, matched_count: 1 }] as T[];
      if (sql.includes("LIMIT ? OFFSET ?")) return [{ id: "a", site_id: "site-1", type: "post", title: "A", slug: "a", locale: "nl-NL", translation_group_id: null, status: "draft" }] as T[];
      return [{ id: "a", locale: "nl-NL", translation_group_id: null }] as T[];
    },
  };
  const result = await pageContentList(db, {
    ...base,
    type: "post",
    status: "scheduled",
    mine: true,
    updatedSince: "2026-12-01 00:00:00",
    term: "t-1",
    group: true,
    editorial: { sql: " AND c.author_id = ?", params: ["user-1"] },
    revisionSelect: "CASE WHEN c.author_id = ? THEN w.id ELSE NULL END AS working_revision_id",
    revisionParams: ["user-1"],
  });
  expect(queries).toHaveLength(3);
  for (const query of queries) expect(query.sql.split("?").length - 1).toBe(query.params.length);
  expect(result.items[0]!.translations).toEqual([{ id: "a", locale: "nl-NL" }]);
});
