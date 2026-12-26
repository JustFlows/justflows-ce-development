// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it, vi } from "vitest";

const scopeFor = vi.fn();
vi.mock("../../../src/lib/content/visibility-scope.js", () => ({
  getVisibilityScope: (...args: unknown[]) => scopeFor(...args),
}));
vi.mock("../../../src/lib/content/visibility-viewer.js", () => ({
  visibilityViewerFor: async (userId: string, _siteId: string, role: string) => ({ userId, roles: [role], authenticated: true }),
}));

const { readerMaySee, readerVisibilityFilter } = await import("../../../src/lib/content/reader-visibility.js");

const reader = { userId: "member-1", siteId: "site-1", role: "subscriber" };
const request = { siteId: "site-1" };
const member = { capabilities: ["content:read"], policy: { scopes: {} } };
const editor = { capabilities: ["content:read", "content:update"], policy: { scopes: {} } };
const ownEditor = { capabilities: ["content:read", "content:update"], policy: { scopes: { "content:update": { ownership: "self" as const } } } };

/** A site with rules: only the entry `open` is visible to this viewer. */
const restricted = {
  restricted: true,
  allows: (item: { id: string }) => item.id === "open",
  sql: (alias?: string) => ({ sql: `${alias}.id IN (?)`, params: ["open"] }),
};

beforeEach(() => {
  scopeFor.mockReset();
  scopeFor.mockResolvedValue(restricted);
});

describe("readerVisibilityFilter", () => {
  it("adds no filter for someone who can update every entry", async () => {
    expect(await readerVisibilityFilter({ access: editor, request, reader, reach: "all" })).toEqual({ sql: "", params: [] });
    expect(scopeFor).not.toHaveBeenCalled();
  });

  it("applies the viewer's visibility rules to a member, and hides system pages", async () => {
    const filter = await readerVisibilityFilter({ access: member, request, reader, reach: "none" });
    expect(filter.sql).toBe(" AND c.type NOT IN ('account', 'auth') AND c.id IN (?)");
    expect(filter.params).toEqual(["open"]);
    expect(scopeFor).toHaveBeenCalledWith("site-1", { userId: "member-1", roles: ["subscriber"], authenticated: true });
  });

  it("keeps an author's own entries readable whatever the rules", async () => {
    const filter = await readerVisibilityFilter({ access: ownEditor, request, reader, reach: "own" });
    expect(filter.sql).toBe(" AND ((c.type NOT IN ('account', 'auth') AND c.id IN (?)) OR c.author_id = ?)");
    expect(filter.params).toEqual(["open", "member-1"]);
  });
});

describe("readerMaySee", () => {
  it("answers as the visibility scope does for the caller's roles", async () => {
    expect(await readerMaySee(reader, { id: "open", type: "page", translation_group_id: null })).toBe(true);
    expect(await readerMaySee(reader, { id: "members-only", type: "page", translation_group_id: "group-1" })).toBe(false);
  });
});
