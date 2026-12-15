import { beforeEach, describe, expect, it, vi } from "vitest";

const calls: Array<{ sql: string; params: unknown[] }> = [];
let total = 0;
vi.mock("../../../src/lib/database/db.js", () => ({
  getDb: async () => ({
    async query(sql: string, params: unknown[] = []) {
      calls.push({ sql, params });
      if (sql.includes("COUNT(*)")) return [{ total: String(total) }];
      return [{ id: "m1", filename: "a.jpg", mime_type: "image/jpeg", variants_generated_at: null, derivative_bytes: 0 }];
    },
  }),
}));

const { pageMediaItems } = await import("../../../src/lib/media/media-write.js");

beforeEach(() => {
  calls.length = 0;
});

describe("pageMediaItems numbered pages", () => {
  it("returns one page with the library total", async () => {
    total = 95;
    const result = await pageMediaItems("site-1", { page: 2, pageSize: 40 });
    expect(result).toMatchObject({ total: 95, page: 2, pageSize: 40 });
    expect(result.items[0]).toMatchObject({ id: "m1", mimeType: "image/jpeg" });
    expect(calls[0]!.sql).toContain("COUNT(*) AS total FROM media WHERE site_id = ? AND trashed_at IS NULL");
    expect(calls[1]!.sql).toContain("LIMIT ? OFFSET ?");
    expect(calls[1]!.params).toEqual(["site-1", 40, 40]);
  });

  it("moves a page past the end back to the last page", async () => {
    total = 95;
    const result = await pageMediaItems("site-1", { page: 50, pageSize: 40 });
    expect(result.page).toBe(3);
    expect(calls[1]!.params).toEqual(["site-1", 40, 80]);
  });

  it("counts and pages one kind only", async () => {
    total = 3;
    await pageMediaItems("site-1", { page: 1, pageSize: 40, kind: "video" });
    expect(calls[0]!.params).toEqual(["site-1", "video/%"]);
    expect(calls[1]!.params).toEqual(["site-1", "video/%", 40, 0]);
  });

  it("skips the row query for an empty library", async () => {
    total = 0;
    const result = await pageMediaItems("site-1", { page: 4 });
    expect(result).toEqual({ items: [], total: 0, page: 1, pageSize: 40 });
    expect(calls).toHaveLength(1);
  });
});
