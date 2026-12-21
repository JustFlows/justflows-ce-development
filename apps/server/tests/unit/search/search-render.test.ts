// SPDX-License-Identifier: MIT
import { describe, expect, it, vi } from "vitest";
import { SearchQuerySchema, searchHighlight } from "@justflows/content";
vi.mock("../../../src/lib/plugins/plugin-runtime.js", () => ({ getRuntimeHooks: vi.fn() }));
import { getRuntimeHooks } from "../../../src/lib/plugins/plugin-runtime.js";
import { cleanResultGroups, pluginResultGroups, searchBody } from "../../../src/lib/search/search-db.js";
import { renderSearchPage } from "../../../src/lib/search/search-render.js";
describe("safe search presentation", () => {
  it("indexes visible block text without indexing attributes or arbitrary fields", () => {
    const text = searchBody({
      blocks: [
        {
          props: {
            content: "<script>secretScript()</script><p>Public text</p>",
            url: "private-url",
            defaultValue: "private-default",
          },
          children: [{ props: { heading: "Nested heading" } }],
        },
      ],
      fields: { token: "private-token" },
    });
    expect(text).toContain("Public text");
    expect(text).toContain("Nested heading");
    expect(text).not.toContain("secretScript");
    expect(text).not.toContain("private");
    expect(searchBody("bad JSON")).toBe("");
  });
  it("separates HTML text fragments and decodes entities without turning them into markup", () => {
    expect(
      searchBody({
        blocks: [{ props: { content: "<p>First &amp; next</p><p>Second &lt;literal&gt;</p>" } }],
      }),
    ).toBe("First & next Second <literal>");
  });
  it("escapes the query, highlights, result links, and filter values", () => {
    const title = '<script>alert("hello")</script>';
    const query = SearchQuerySchema.parse({ q: '<img onerror="alert(1)">', term: '\" autofocus' });
    const result = {
      items: [
        {
          id: "id",
          type: "post",
          locale: "en-US",
          slug: "slug",
          title,
          status: "published",
          updatedAt: "",
          publishedAt: null,
          url: "javascript:alert(1)",
          excerpt: title,
          highlights: {
            title: searchHighlight(title, "hello"),
            excerpt: searchHighlight(title, "hello"),
          },
        },
      ],
      total: 2,
      page: 1,
      limit: 1,
      hasMore: true,
      backend: "database",
      typoTolerance: false,
      groups: [],
    };
    const html = renderSearchPage(query, result, "/search", (key) => key);
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<img");
    expect(html).not.toContain('href="javascript:');
    expect(html).toContain("<mark>hello</mark>");
    expect(html).toContain("page=2");
    expect(html).toContain("&quot; autofocus");
  });
});

const emptyResult = { items: [], total: 0, page: 1, limit: 20, hasMore: false, backend: "database", typoTolerance: false, groups: [] };

describe("plugin results in site search (search.results)", () => {
  const product = { title: "Acme Phone X", url: "/p/acme-phone-x/42", summary: "From €799 · 3 offers", meta: "Acme" };

  it("keeps plain text within limits and only links that stay on the site", () => {
    const groups = cleanResultGroups(
      [
        {
          id: "marketplace.products",
          label: "Products\u0000",
          moreUrl: "/products?q=phone",
          items: [
            product,
            { title: "Off site", url: "https://evil.example/" },
            { title: "Protocol-relative", url: "//evil.example/" },
            { title: "Script", url: "javascript:alert(1)" },
            { title: "", url: "/p/empty" },
            { title: "x".repeat(300), url: "/p/long", summary: "y".repeat(400) },
          ],
        },
        { id: "marketplace.products", label: "Twice", items: [product] },
        { id: "Bad Id", label: "Bad", items: [product] },
        { id: "empty", label: "Nothing left", items: [{ title: "Off", url: "https://x.example/" }] },
        { id: "more", label: "More", moreUrl: "https://evil.example/", items: [product] },
        "nonsense",
      ],
      10,
    );
    expect(groups.map((group) => group.id)).toEqual(["marketplace.products", "more"]);
    expect(groups[0]).toMatchObject({ label: "Products", moreUrl: "/products?q=phone" });
    expect(groups[0]!.items.map((item) => item.url)).toEqual(["/p/acme-phone-x/42", "/p/long"]);
    expect(groups[0]!.items[1]!.title).toHaveLength(200);
    expect(groups[0]!.items[1]!.summary).toHaveLength(300);
    expect(groups[1]!.moreUrl).toBeUndefined();
    expect(cleanResultGroups("nope", 10)).toEqual([]);
  });

  it("caps groups and items", () => {
    const many = Array.from({ length: 8 }, (_, i) => ({ id: `g${i}`, label: `G${i}`, items: Array.from({ length: 20 }, () => product) }));
    const groups = cleanResultGroups(many, 4);
    expect(groups).toHaveLength(5);
    expect(groups[0]!.items).toHaveLength(4);
    expect(cleanResultGroups(many, 50)[0]!.items).toHaveLength(10);
  });

  it("asks plugins only on the first page of a search without filters, and survives a failing plugin", async () => {
    const applyFilter = vi.fn(async (_name: string, value: unknown) => [...(value as unknown[]), { id: "marketplace.products", label: "Products", items: [product] }]);
    vi.mocked(getRuntimeHooks).mockReturnValue({ has: () => true, applyFilter } as never);
    const query = SearchQuerySchema.parse({ q: "phone" });
    expect(await pluginResultGroups("site-1", { ...query, locale: "en-US" })).toEqual([{ id: "marketplace.products", label: "Products", items: [product] }]);
    expect(applyFilter).toHaveBeenCalledWith("search.results", [], { siteId: "site-1", q: "phone", locale: "en-US", limit: Math.min(query.limit, 10) }, { siteId: "site-1" });
    expect(await pluginResultGroups("site-1", { ...query, page: 2 })).toEqual([]);
    expect(await pluginResultGroups("site-1", { ...query, type: "post" })).toEqual([]);
    expect(applyFilter).toHaveBeenCalledTimes(1);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.mocked(getRuntimeHooks).mockReturnValue({ has: () => true, applyFilter: vi.fn(async () => { throw new Error("down"); }) } as never);
    expect(await pluginResultGroups("site-1", query)).toEqual([]);
    vi.mocked(getRuntimeHooks).mockReturnValue({ has: () => false, applyFilter } as never);
    expect(await pluginResultGroups("site-1", query)).toEqual([]);
  });

  it("gives up on a plugin that takes longer than 3 seconds", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.mocked(getRuntimeHooks).mockReturnValue({ has: () => true, applyFilter: () => new Promise(() => undefined) } as never);
    const pending = pluginResultGroups("site-1", SearchQuerySchema.parse({ q: "phone" }));
    await vi.advanceTimersByTimeAsync(3001);
    expect(await pending).toEqual([]);
    vi.useRealTimers();
  });

  it("shows each group under its heading above the pages, escaped, and counts its items", () => {
    const query = SearchQuerySchema.parse({ q: "phone" });
    const groups = [{ id: "marketplace.products", label: "Products <b>", moreUrl: "/products?q=phone", items: [{ ...product, title: "<script>x</script>" }] }];
    const html = renderSearchPage(query, { ...emptyResult, groups }, "/search", (key) => key);
    expect(html).toContain('<section class="jf-search-group" data-group="marketplace.products"><h2>Products &lt;b&gt;</h2>');
    expect(html).toContain('<a href="/p/acme-phone-x/42">&lt;script&gt;x&lt;/script&gt;</a>');
    expect(html).toContain("<p>From €799 · 3 offers</p><small>Acme</small>");
    expect(html).toContain('<a href="/products?q=phone">search.more</a>');
    expect(html).toContain('<p role="status">1 search.results</p>');
    expect(html).not.toContain("search.empty");
    expect(renderSearchPage(query, emptyResult, "/search", (key) => key)).toContain("search.empty");
  });
});
