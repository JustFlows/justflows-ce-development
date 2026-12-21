// SPDX-License-Identifier: MIT
import { resolveContentTypeSettings } from "@justflows/content";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { serializeContentRow, type ContentResponse } from "../../../src/lib/content/content-api.js";
import { DEFAULT_PERMALINK_SETTINGS } from "../../../src/lib/navigation/permalinks.js";

vi.mock("../../../src/lib/content/visibility-scope.js", () => {
  const open = { restricted: false, allows: () => true, sql: () => ({ sql: "1 = 1", params: [] }) };
  return { getVisibilityScope: async () => open, getAnonymousVisibilityScope: async () => open, isOpenToEveryone: async () => true };
});
vi.mock("../../../src/lib/account/pages.js", () => ({ accountPageExclusions: async () => [{ path: "/members", match: "exact" }] }));
const published = vi.fn();
const home = vi.fn();
const state = vi.fn();
const terms = vi.fn();
const typeSettings = vi.fn();
/** Pages chosen as error pages; none unless a test says so. */
const errorPage = vi.hoisted(() => ({ ids: new Set<string>() }));
vi.mock("../../../src/lib/rendering/error-pages.js", () => ({
  errorPageMatcher: async () => (entry: { id: string }) => errorPage.ids.has(entry.id),
}));
vi.mock("../../../src/lib/content/content-types-db.js", () => ({ getContentTypeSettingsMap: (...args: unknown[]) => typeSettings(...args) }));
vi.mock("../../../src/lib/content/content-public.js", () => ({ listPublishedContentRefs: () => published() }));
vi.mock("../../../src/lib/content/home-page.js", () => ({ getHomeContent: (...args: unknown[]) => home(...args) }));
vi.mock("../../../src/lib/i18n/languages-db.js", () => ({ getDefaultLocale: async () => "en-US" }));
/** An SEO plugin adds its extra paths through `seo.sitemapPaths`; private ones are still dropped. */
const filters = vi.hoisted(() => ({ current: {} as Record<string, (value: unknown) => unknown> }));
const defaultFilters = { "seo.sitemapPaths": (paths: unknown) => [...(paths as string[]), "/extra", "/members"] };
vi.mock("../../../src/lib/plugins/plugin-runtime.js", () => ({
  getRuntimeHooks: () => ({
    has: (name: string) => name in filters.current,
    applyFilter: async (name: string, value: unknown) => filters.current[name]!(value),
  }),
}));
vi.mock("../../../src/lib/navigation/permalinks-db.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../../src/lib/navigation/permalinks-db.js")>(),
  getPermalinkState: () => state(),
  listPermalinkTerms: () => terms(),
}));
import { buildSitemapXml, paginateSitemap, SITEMAP_MAX_URLS } from "../../../src/lib/rendering/sitemap.js";
import { isSitemapPath, SITEMAP_FILE_ROUTE } from "../../../src/lib/rendering/sitemap-route.js";
import { SITEMAP_XSL, SITEMAP_XSL_PATH } from "../../../src/lib/rendering/sitemap-xsl.js";

/** The XML without the indentation between tags, one `<url>` or `<sitemap>` per line. */
function flat(xml: string | null): string {
  return (xml ?? "").replace(/>\n\s+</g, "><").replace(/<\/(url|sitemap)></g, "</$1>\n<");
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("DB_DRIVER", "");
  vi.stubEnv("APP_URL", "https://example.test");
  state.mockResolvedValue({ settings: { ...DEFAULT_PERMALINK_SETTINGS, structure: "/%category%/%postname%/" }, layoutScopes: [] });
  home.mockResolvedValue(null);
  typeSettings.mockResolvedValue(new Map());
  filters.current = { ...defaultFilters };
  errorPage.ids = new Set();
});
afterEach(() => vi.unstubAllEnvs());

describe("sitemap link batching", () => {
  it("reuses relationships and home pages across 100 multilingual entries", async () => {
    const items: ContentResponse[] = Array.from({ length: 100 }, (_, i) => serializeContentRow({
      id: `p${i}`, site_id: "site-a", type: "post", title: `Post ${i}`, slug: `post-${i}`,
      locale: i % 2 ? "nl-NL" : "en-US", status: "published",
    }));
    published.mockResolvedValue(items);
    // Relationships arrive in a different locale order from published content.
    terms.mockResolvedValue([{ id: "news", slug: "news", name: "News", taxonomy: "category", contentIds: ["p1", "p0"] }]);
    const xml = await buildSitemapXml("site-a");
    expect(xml).toContain("https://example.test/news/post-0");
    expect(xml).toContain("https://example.test/nl-NL/news/post-1");
    expect(xml).toContain("https://example.test/extra");
    expect(xml).not.toContain("https://example.test/members");
    expect(xml).toContain("https://example.test/category/news");
    expect(xml.indexOf("https://example.test/category/news")).toBeLessThan(xml.indexOf("https://example.test/nl-NL/category/news"));
    expect(typeSettings.mock.calls).toEqual([["site-a"]]);
    expect(state).toHaveBeenCalledOnce();
    expect(terms).toHaveBeenCalledOnce();
    expect(home.mock.calls).toEqual([["site-a", "en-US", false], ["site-a", "nl-NL", false]]);
  });

  it("excludes SEO-disabled entries and the home page using one settings read", async () => {
    const page = serializeContentRow({
      id: "home", site_id: "site-a", type: "page", title: "Home", slug: "home",
      locale: "en-US", status: "published",
    });
    const post = serializeContentRow({
      id: "post", site_id: "site-a", type: "post", title: "Post", slug: "visible-post",
      locale: "en-US", status: "published",
    });
    published.mockResolvedValue([page, post]);
    home.mockResolvedValue(page);
    terms.mockResolvedValue([]);
    typeSettings.mockResolvedValue(new Map([
      ["page", resolveContentTypeSettings("page", { seo: false })],
      ["post", resolveContentTypeSettings("post")],
    ]));

    const xml = await buildSitemapXml("site-a");

    expect(xml).toContain("<loc>https://example.test/uncategorized/visible-post</loc>");
    expect(xml).not.toContain("<loc>https://example.test/</loc>");
    expect(xml).not.toContain("<loc>https://example.test/home</loc>");
    expect(typeSettings.mock.calls).toEqual([["site-a"]]);
  });
});

describe("sitemap index above the per-file limit", () => {
  function posts(count: number): ContentResponse[] {
    return Array.from({ length: count }, (_, i) => serializeContentRow({
      id: `p${i}`, site_id: "site-a", type: "post", title: `Post ${i}`, slug: `post-${i}`,
      locale: "en-US", status: "published",
    }));
  }

  it("splits by URL count and by bytes, in order, never leaving a file empty", () => {
    expect(paginateSitemap([])).toEqual([[]]);
    expect(paginateSitemap(["/a", "/b", "/c", "/d", "/e"], 2)).toEqual([["/a", "/b"], ["/c", "/d"], ["/e"]]);
    const long = "/x".repeat(100);
    const byBytes = paginateSitemap([long, long, long], 10, 600);
    expect(byBytes.length).toBeGreaterThan(1);
    expect(byBytes.flat()).toEqual([long, long, long]);
    expect(byBytes.every((page) => page.length > 0)).toBe(true);
  });

  it("keeps a single urlset up to the limit and has no numbered files then", async () => {
    published.mockResolvedValue(posts(3));
    terms.mockResolvedValue([]);
    const xml = await buildSitemapXml("site-a");
    expect(xml).toContain("<urlset");
    expect(xml).not.toContain("<sitemapindex");
    expect(await buildSitemapXml("site-a", 1)).toBeNull();
  });

  it("serves an index of numbered files once the site has more URLs than one file holds", async () => {
    /** Home ("/") plus SITEMAP_MAX_URLS posts and the plugin's /extra: three URLs past one file. */
    published.mockResolvedValue(posts(SITEMAP_MAX_URLS));
    terms.mockResolvedValue([]);
    const index = flat(await buildSitemapXml("site-a"));
    expect(index).toContain("<sitemapindex");
    expect(index).toContain("<sitemap><loc>https://example.test/sitemap-1.xml</loc></sitemap>");
    expect(index).toContain("<sitemap><loc>https://example.test/sitemap-2.xml</loc></sitemap>");
    expect(index).not.toContain("sitemap-3.xml");
    expect(index).not.toContain("<url>");

    const first = (await buildSitemapXml("site-a", 1))!;
    const second = (await buildSitemapXml("site-a", 2))!;
    expect(first.match(/<url>/g)).toHaveLength(SITEMAP_MAX_URLS);
    expect(second).toContain("<loc>https://example.test/extra</loc>");
    const locs = [...first.matchAll(/<loc>([^<]+)<\/loc>/g), ...second.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
    expect(new Set(locs).size).toBe(locs.length);
    expect(locs).toContain("https://example.test/uncategorized/post-0");
    expect(await buildSitemapXml("site-a", 3)).toBeNull();
    expect(await buildSitemapXml("site-a", 0)).toBeNull();
  }, 60_000);
});

describe("sitemap details", () => {
  function entry(id: string, extra: Record<string, unknown> = {}): ContentResponse {
    return serializeContentRow({
      id, site_id: "site-a", type: "page", title: id, slug: id, locale: "en-US", status: "published",
      updated_at: "2026-11-30 10:00:00", fields: "{}", ...extra,
    });
  }

  it("writes lastmod and hreflang links for every language of a page", async () => {
    published.mockResolvedValue([
      entry("about", { translation_group_id: "g1" }),
      entry("over-ons", { translation_group_id: "g1", locale: "nl-NL", updated_at: "2026-12-01 09:00:00" }),
      entry("alone"),
    ]);
    terms.mockResolvedValue([]);
    const xml = flat(await buildSitemapXml("site-a"));
    expect(xml).toContain('xmlns:xhtml="http://www.w3.org/1999/xhtml"');
    const about = xml.split("\n").find((line) => line.includes("<loc>https://example.test/about</loc>"))!;
    expect(about).toContain("<lastmod>2026-11-30T10:00:00");
    expect(about).toContain('<xhtml:link rel="alternate" hreflang="en-US" href="https://example.test/about"/>');
    expect(about).toContain('<xhtml:link rel="alternate" hreflang="nl-NL" href="https://example.test/nl-NL/over-ons"/>');
    expect(about).toContain('<xhtml:link rel="alternate" hreflang="x-default" href="https://example.test/about"/>');
    const overOns = xml.split("\n").find((line) => line.includes("<loc>https://example.test/nl-NL/over-ons</loc>"))!;
    expect(overOns).toContain('hreflang="x-default" href="https://example.test/about"');
    const alone = xml.split("\n").find((line) => line.includes("<loc>https://example.test/alone</loc>"))!;
    expect(alone).not.toContain("xhtml:link");
  });

  it("leaves out noindex entries, set on the entry or on its type, even when a plugin lists them", async () => {
    published.mockResolvedValue([
      entry("draft-ish", { fields: JSON.stringify({ indexing: "noindex" }) }),
      entry("kept"),
      serializeContentRow({ id: "r", site_id: "site-a", type: "recipe", title: "r", slug: "soup", locale: "en-US", status: "published" }),
      serializeContentRow({ id: "r2", site_id: "site-a", type: "recipe", title: "r2", slug: "stew", locale: "en-US", status: "published", fields: JSON.stringify({ indexing: "index" }) }),
    ]);
    terms.mockResolvedValue([]);
    typeSettings.mockResolvedValue(new Map([["recipe", resolveContentTypeSettings("recipe", { indexing: "noindex" })]]));
    filters.current = { "seo.sitemapPaths": (paths) => [...(paths as string[]), "/draft-ish"] };
    const xml = await buildSitemapXml("site-a");
    expect(xml).toContain("<loc>https://example.test/kept</loc>");
    expect(xml).not.toContain("draft-ish");
    expect(xml).not.toContain("/soup");
    /** An entry that says "index" wins over its noindex type. */
    expect(xml).toContain("/stew</loc>");
  });

  /** A page chosen as the 404 page is a system page, even when it says "index". */
  it("leaves out pages chosen as error pages", async () => {
    published.mockResolvedValue([entry("not-found", { fields: JSON.stringify({ indexing: "index" }) }), entry("kept")]);
    terms.mockResolvedValue([]);
    errorPage.ids = new Set(["not-found"]);
    filters.current = { "seo.sitemapPaths": (paths) => [...(paths as string[]), "/not-found"] };
    const xml = await buildSitemapXml("site-a");
    expect(xml).toContain("<loc>https://example.test/kept</loc>");
    expect(xml).not.toContain("not-found");
  });

  it("takes entries with lastmod and alternates from seo.sitemapEntries and drops unsafe ones", async () => {
    published.mockResolvedValue([entry("kept")]);
    terms.mockResolvedValue([]);
    filters.current = {
      "seo.sitemapEntries": (entries) => [
        ...(entries as unknown[]),
        { path: "/plugin-page", lastmod: "2026-12-02", alternates: [{ locale: "nl", href: "/nl/plugin-page" }, { locale: "bad tag!", href: "/x" }, { locale: "de", href: "javascript:alert(1)" }] },
        { path: "https://evil.test/" },
        { path: "/bad-date", lastmod: "not a date" },
        "nonsense",
        { path: "/members" },
      ],
    };
    const xml = flat(await buildSitemapXml("site-a"));
    expect(xml).toContain("<url><loc>https://example.test/plugin-page</loc><lastmod>2026-12-02</lastmod><xhtml:link rel=\"alternate\" hreflang=\"nl\" href=\"https://example.test/nl/plugin-page\"/></url>");
    expect(xml).not.toContain("evil.test");
    expect(xml).not.toContain("javascript:");
    expect(xml).not.toContain("bad tag");
    expect(xml).toContain("<url><loc>https://example.test/bad-date</loc></url>");
    expect(xml).not.toContain("/members");
  });

  it("splits into one file per language or per type when seo.sitemapSplit asks", async () => {
    published.mockResolvedValue([
      entry("about", { translation_group_id: "g1" }),
      entry("over-ons", { translation_group_id: "g1", locale: "nl-NL" }),
      serializeContentRow({ id: "p", site_id: "site-a", type: "post", title: "p", slug: "hello", locale: "en-US", status: "published", updated_at: "2026-12-03 08:00:00" }),
    ]);
    terms.mockResolvedValue([]);
    filters.current = { "seo.sitemapSplit": () => "locale" };
    const index = flat(await buildSitemapXml("site-a"));
    expect(index).toContain("<sitemapindex");
    expect(index).toContain("<sitemap><loc>https://example.test/sitemap-en-us.xml</loc><lastmod>2026-12-03T08:00:00");
    expect(index).toContain("<loc>https://example.test/sitemap-nl-nl.xml</loc>");
    const nl = (await buildSitemapXml("site-a", "nl-nl"))!;
    expect(nl).toContain("/nl-NL/over-ons</loc>");
    expect(nl).not.toContain("/about</loc>");
    expect(await buildSitemapXml("site-a", "fr")).toBeNull();

    filters.current = { "seo.sitemapSplit": () => "type" };
    const byType = await buildSitemapXml("site-a");
    expect(byType).toContain("/sitemap-page.xml</loc>");
    expect(byType).toContain("/sitemap-post.xml</loc>");
    expect(await buildSitemapXml("site-a", "post")).toContain("/uncategorized/hello</loc>");

    filters.current = { "seo.sitemapSplit": () => "something else" };
    expect(await buildSitemapXml("site-a")).toContain("<urlset");
  });

  it("routes numbered and named index files, and nothing else", () => {
    for (const path of ["/sitemap-1.xml", "/sitemap-nl-nl.xml", "/sitemap-post.xml", "/sitemap-taxonomy-category.xml"]) {
      expect(SITEMAP_FILE_ROUTE.test(path)).toBe(true);
      expect(isSitemapPath(path)).toBe(true);
    }
    for (const path of ["/sitemap-.xml", "/sitemap-../x.xml", "/sitemap-a/b.xml", "/sitemap-a.xml.gz"]) {
      expect(SITEMAP_FILE_ROUTE.test(path)).toBe(false);
    }
    expect(isSitemapPath("/sitemap.xml")).toBe(true);
  });
});

describe("sitemap layout", () => {
  it("names the stylesheet and writes one element per line", async () => {
    published.mockResolvedValue([serializeContentRow({ id: "about", site_id: "site-a", type: "page", title: "About", slug: "about", locale: "en-US", status: "published" })]);
    terms.mockResolvedValue([]);
    const xml = await buildSitemapXml("site-a");
    expect(xml.split("\n").slice(0, 2)).toEqual([
      '<?xml version="1.0" encoding="UTF-8"?>',
      `<?xml-stylesheet type="text/xsl" href="${SITEMAP_XSL_PATH}"?>`,
    ]);
    expect(xml).toContain("  <url>\n    <loc>https://example.test/about</loc>\n");
    /** The script view comes last, so the browser has every URL when it runs. */
    expect(xml).toMatch(/\n  <\/url>\n  <script xmlns="http:\/\/www\.w3\.org\/1999\/xhtml" src="\/sitemap\.js"><\/script>\n<\/urlset>\n$/);
  });

  it("ships a stylesheet for the index and for a urlset, with languages and dates", () => {
    expect(SITEMAP_XSL_PATH).toBe("/sitemap.xsl");
    expect(SITEMAP_XSL).toContain('xmlns:s="http://www.sitemaps.org/schemas/sitemap/0.9"');
    expect(SITEMAP_XSL).toContain('<xsl:when test="s:sitemapindex">');
    expect(SITEMAP_XSL).toContain("xhtml:link[@rel='alternate']");
    expect(SITEMAP_XSL).toContain('<xsl:template name="date">');
    expect(SITEMAP_XSL).not.toMatch(/<script|@import|url\(/i);
  });
});
