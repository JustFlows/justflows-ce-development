// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it, vi } from "vitest";

const query = vi.fn();
vi.mock("../../../src/lib/database/db.js", () => ({ getDb: async () => ({ query }) }));
vi.mock("../../../src/lib/security/audit-log.js", () => ({ auditLog: vi.fn() }));
vi.mock("../../../src/lib/media/upload-store.js", () => ({ getUploadStore: vi.fn() }));
vi.mock("../../../src/lib/media/media-responsive.js", () => ({ moveVariantDir: vi.fn(), removeVariantDir: vi.fn() }));
vi.mock("../../../src/lib/settings/site-settings.js", () => ({ getSiteSetting: vi.fn() }));
import { listTrash, pageTrash } from "../../../src/lib/content/trash.js";

beforeEach(() => { query.mockReset(); });

describe("trash media reference checks", () => {
  it.each([1, 100])("loads reference documents once for %i media files", async (count) => {
    query.mockImplementation(async (sql: string, params: unknown[]) => {
      expect(params).toEqual(["site-a"]);
      if (sql.includes("FROM media")) return Array.from({ length: count }, (_, i) => ({
        id: `m${i}`, filename: `photo${i}`, mime_type: "image/jpeg", url: `/uploads/${i}.jpg`,
        storage_key: `${i}.jpg`, trashed_at: "2026-01-01",
      }));
      if (sql.startsWith("SELECT blocks")) return [
        { blocks: { image: "/uploads/0.jpg" }, fields: '{"image":"/uploads/1.jpg"}' },
      ];
      if (sql.startsWith("SELECT items")) return [{ items: { url: "/uploads/2.jpg" } }];
      return [];
    });
    const items = await listTrash("site-a");
    expect(items).toHaveLength(count);
    expect(items.slice(0, Math.min(count, 3)).every((item) => item.referenced)).toBe(true);
    expect(items.slice(3).every((item) => !item.referenced)).toBe(true);
    expect(query).toHaveBeenCalledTimes(6);
  });

  it("skips reference scans when the trash contains no media", async () => {
    query.mockResolvedValue([]);
    expect(await listTrash("site-b")).toEqual([]);
    expect(query).toHaveBeenCalledTimes(4);
  });
});

describe("pageTrash numbered pages", () => {
  function answer(counts: Record<string, number>, keys: Array<{ kind: string; id: string }>) {
    query.mockImplementation(async (sql: string, params: unknown[]) => {
      if (sql.startsWith("SELECT COUNT(*)")) {
        const table = /FROM (\w+)/.exec(sql)![1]!;
        return [{ total: String(counts[table] ?? 0) }];
      }
      if (sql.startsWith("SELECT url, storage_key")) {
        return Array.from({ length: counts.media ?? 0 }, (_, i) => ({ url: `/uploads/${i}.jpg`, storage_key: `${i}.jpg` }));
      }
      if (sql.startsWith("SELECT blocks")) return [{ blocks: { image: "/uploads/0.jpg" }, fields: null }];
      if (sql.startsWith("SELECT items")) return [];
      if (sql.startsWith("SELECT kind")) return keys;
      const ids = params.slice(1) as string[];
      if (sql.includes("FROM content")) return ids.map((id) => ({ id, title: `Post ${id}`, type: "post", trashed_at: "2026-12-02" }));
      if (sql.includes("FROM media")) return ids.map((id) => ({ id, filename: `${id}.jpg`, mime_type: "image/jpeg", url: `/uploads/0.jpg`, storage_key: "0.jpg", trashed_at: "2026-12-01" }));
      if (sql.includes("FROM comments")) return ids.map((id) => ({ id, author_name: "Sam", body: "Hi", trashed_at: "2026-12-01" }));
      return ids.map((id) => ({ id, name: `Menu ${id}`, trashed_at: "2026-12-01" }));
    });
  }

  it("counts every trash table and reads only the page's rows, in the merged order", async () => {
    answer({ content: 30, media: 2, comments: 20, menus: 3 }, [
      { kind: "content", id: "c1" },
      { kind: "media", id: "m1" },
      { kind: "comment", id: "k1" },
    ]);
    const result = await pageTrash("site-a", { page: 2, pageSize: 25 });
    expect(result).toMatchObject({ total: 55, page: 2, pageSize: 25, referencedTotal: 1 });
    expect(result.items.map((item) => `${item.type}:${item.id}`)).toEqual(["content:c1", "media:m1", "comment:k1"]);
    expect(result.items[1]!.referenced).toBe(true);
    const union = query.mock.calls.find(([sql]) => String(sql).startsWith("SELECT kind"))!;
    expect(union[0]).toContain("UNION ALL");
    expect(union[0]).toContain("LIMIT ? OFFSET ?");
    expect(union[1]).toEqual(["site-a", "site-a", "site-a", "site-a", 25, 25]);
  });

  it("moves a page past the end back to the last page", async () => {
    answer({ content: 30 }, []);
    const result = await pageTrash("site-a", { page: 9, pageSize: 25 });
    expect(result.page).toBe(2);
    const union = query.mock.calls.find(([sql]) => String(sql).startsWith("SELECT kind"))!;
    expect(union[1]!.slice(-2)).toEqual([25, 25]);
  });

  it("answers an empty trash without the page query", async () => {
    answer({}, []);
    expect(await pageTrash("site-a", { page: 3 })).toEqual({ items: [], total: 0, page: 1, pageSize: 50, referencedTotal: 0 });
    expect(query.mock.calls.some(([sql]) => String(sql).startsWith("SELECT kind"))).toBe(false);
  });
});
