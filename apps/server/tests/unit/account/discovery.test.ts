// SPDX-License-Identifier: MIT
import { describe, expect, it, vi } from "vitest";
vi.mock("../../../src/lib/account/pages.js", () => ({ accountPageExclusions: async () => [
  { path: "/members", match: "exact" }, { path: "/members/page", match: "prefix" },
] }));
vi.mock("../../../src/lib/themes/themes-db.js", () => ({ getSiteId: async () => "site-a" }));
vi.mock("../../../src/lib/navigation/permalinks-db.js", () => ({ getPermalinkState: async () => ({ settings: { structure: "/%postname%/" } }), createContentPermalinkResolver: async () => async () => "/about" }));
vi.mock("../../../src/lib/content/content-public.js", () => ({ listPublishedContentRefs: async () => [] }));
vi.mock("../../../src/lib/content/home-page.js", () => ({ getHomeContent: async () => null }));
vi.mock("../../../src/lib/i18n/languages-db.js", () => ({ getDefaultLocale: async () => "en", getActiveLocaleCodes: async () => ["en"] }));
vi.mock("../../../src/lib/pwa/pwa-settings.js", () => ({ getPwaSettings: async () => ({ enabled: false }) }));
vi.mock("../../../src/lib/plugins/plugin-runtime.js", () => ({ getRuntimeHooks: () => ({ has: () => true, applyFilter: async (_hook: string, paths: string[]) => [...paths, "/members", "/members/page/2"] }) }));
import { discoverRoutes } from "../../../src/lib/static-export/discover.js";
describe("type-based account export exclusions", () => {
  it("removes private URLs even when sitemap data and plugin hooks add them", async () => {
    const result = await discoverRoutes(async () => ({ ok: true, body: '<urlset><url><loc>/members</loc></url><url><loc>/about</loc></url></urlset>' }));
    expect(result.paths).toContain("/about"); expect(result.paths).not.toContain("/members");
    expect(result.paths).not.toContain("/members/page/2");
  });
  /** Above 50,000 URLs /sitemap.xml is an index; the pages are in its numbered files. */
  it("follows a sitemap index into its numbered files", async () => {
    const files: Record<string, string> = {
      "/sitemap.xml": "<sitemapindex><sitemap><loc>https://example.test/sitemap-1.xml</loc></sitemap><sitemap><loc>https://example.test/sitemap-2.xml</loc></sitemap></sitemapindex>",
      "/sitemap-1.xml": "<urlset><url><loc>https://example.test/first</loc></url></urlset>",
      "/sitemap-2.xml": "<urlset><url><loc>https://example.test/second</loc></url></urlset>",
    };
    const result = await discoverRoutes(async (path) => (files[path] ? { ok: true, body: files[path]! } : { ok: false, body: "" }));
    expect(result.paths).toEqual(expect.arrayContaining(["/sitemap.xml", "/sitemap-1.xml", "/sitemap-2.xml", "/first", "/second"]));
  });
  /** Sitemaps are indented, one element per line, and name /sitemap.xsl, which the export must carry too. */
  it("reads an indented sitemap with a stylesheet and exports the stylesheet", async () => {
    const files: Record<string, string> = {
      "/sitemap.xml": '<?xml version="1.0" encoding="UTF-8"?>\n<?xml-stylesheet type="text/xsl" href="/sitemap.xsl"?>\n<sitemapindex>\n  <sitemap>\n    <loc>https://example.test/sitemap-nl.xml</loc>\n  </sitemap>\n</sitemapindex>\n',
      "/sitemap-nl.xml": "<urlset>\n  <url>\n    <loc>https://example.test/nl/over</loc>\n    <lastmod>2026-12-01</lastmod>\n  </url>\n</urlset>\n",
    };
    const result = await discoverRoutes(async (path) => (files[path] ? { ok: true, body: files[path]! } : { ok: false, body: "" }));
    expect(result.paths).toEqual(expect.arrayContaining(["/sitemap.xsl", "/sitemap.js", "/sitemap-nl.xml", "/nl/over"]));
  });
});
