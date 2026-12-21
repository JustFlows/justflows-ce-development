// SPDX-License-Identifier: MIT

import { resolveEntryIndexing } from "@justflows/content";
import type { HtmlAlternate, SitemapEntry, SitemapSplit } from "@justflows/sdk";
import { getContentTypeSettingsMap } from "../content/content-types-db.js";
import { isExcludedPath } from "../static-export/exclusions.js";
import { accountPageExclusions } from "../account/pages.js";
import { slashPath } from "../navigation/permalinks.js";
import { createContentPermalinkResolver, getPermalinkState, listPermalinkTerms, taxonomyPermalink } from "../navigation/permalinks-db.js";
import { getHomeContent } from "../content/home-page.js";
import { listPublishedContentRefs } from "../content/content-public.js";
import { getAnonymousVisibilityScope } from "../content/visibility-scope.js";
import { SITEMAP_XSL_INSTRUCTION } from "./sitemap-xsl.js";
import { SITEMAP_SCRIPT_ELEMENT } from "./sitemap-view.js";
import { errorPageMatcher } from "./error-pages.js";
import { getDefaultLocale } from "../i18n/languages-db.js";
import { localePath, parseLocalePrefix } from "../i18n/locales.js";
import { siteOrigin } from "./site-origin.js";
import { escapeHtml as esc } from "@justflows/sdk";

/** Most URLs one sitemap file may list (sitemaps.org protocol). */
export const SITEMAP_MAX_URLS = 50_000;

/** Byte budget per file, under the protocol's 50 MB so long slugs never exceed it. */
export const SITEMAP_MAX_BYTES = 45 * 1024 * 1024;

/**
 * The XML declaration, then the stylesheet browsers use to show the sitemap as a
 * table. Browsers without XSLT run {@link SITEMAP_SCRIPT_ELEMENT}, the last child
 * of every root element, instead.
 */
const XML_HEAD = `<?xml version="1.0" encoding="UTF-8"?>\n${SITEMAP_XSL_INSTRUCTION}`;
const URLSET_OPEN = '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">';

/** `x-default`, or a BCP 47 style language tag such as `nl`, `en-US`, or `zh-Hant-TW`. */
const HREFLANG = /^(?:x-default|[A-Za-z]{2,3}(?:-[A-Za-z0-9]{1,8})*)$/;

/** A path on this site (`/…`), not a protocol-relative URL (`//host`). */
function isSiteRootPath(value: unknown): value is string {
  return typeof value === "string" && value.startsWith("/") && !value.startsWith("//") && !value.startsWith("/\\");
}

/**
 * One `<url>` of a urlset, one child per line: `<loc>`, then `<lastmod>` and
 * hreflang links when known.
 */
function urlEntry(entry: SitemapEntry, origin: string): string {
  const lines = [`    <loc>${esc(`${origin}${entry.path}`)}</loc>`];
  if (entry.lastmod) lines.push(`    <lastmod>${esc(entry.lastmod)}</lastmod>`);
  for (const alt of entry.alternates ?? []) {
    lines.push(`    <xhtml:link rel="alternate" hreflang="${esc(alt.locale)}" href="${esc(alt.href)}"/>`);
  }
  return `  <url>\n${lines.join("\n")}\n  </url>`;
}

function urlsetXml(lines: readonly string[]): string {
  return `${XML_HEAD}${URLSET_OPEN}\n${lines.join("\n")}${lines.length ? "\n" : ""}  ${SITEMAP_SCRIPT_ELEMENT}\n</urlset>\n`;
}

/**
 * Split rendered `<url>` lines into files in order, each within both the URL
 * count and the byte budget. Always returns at least one (possibly empty) page.
 */
function paginate<T>(items: readonly T[], render: (item: T) => string, maxUrls: number, maxBytes: number): T[][] {
  const overhead = Buffer.byteLength(urlsetXml([]));
  const pages: T[][] = [[]];
  let bytes = overhead;
  for (const item of items) {
    const size = Buffer.byteLength(render(item)) + 1;
    const page = pages[pages.length - 1]!;
    if (page.length > 0 && (page.length >= maxUrls || bytes + size > maxBytes)) {
      pages.push([item]);
      bytes = overhead + size;
    } else {
      page.push(item);
      bytes += size;
    }
  }
  return pages;
}

/** {@link paginate} for bare URLs, as the protocol limits apply to them. */
export function paginateSitemap(
  locs: readonly string[],
  maxUrls = SITEMAP_MAX_URLS,
  maxBytes = SITEMAP_MAX_BYTES,
): string[][] {
  return paginate(locs, (loc) => urlEntry({ path: loc }, ""), maxUrls, maxBytes);
}

/** A file name part from a language or type: lower case letters, digits, `_` and `-`. */
function fileKey(raw: string): string {
  return raw.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^[-_]+/, "").slice(0, 60) || "other";
}

/** The latest `lastmod` of a file, for its line in the sitemap index. */
function latest(entries: readonly SitemapEntry[]): string | undefined {
  let best: string | undefined;
  let bestTime = -Infinity;
  for (const entry of entries) {
    const time = entry.lastmod ? Date.parse(entry.lastmod) : NaN;
    if (!Number.isNaN(time) && time > bestTime) {
      best = entry.lastmod;
      bestTime = time;
    }
  }
  return best;
}

/**
 * The sitemap as files: one urlset (`single`), or the named files an index
 * lists. Unsplit, files are numbered once the site has more URLs than one file
 * holds. Split by language or type, each group is a file named after it, with
 * `-2`, `-3`… added when a group itself outgrows one file.
 */
async function sitemapFiles(siteId: string, origin: string): Promise<{ single: SitemapEntry[] | null; files: Map<string, SitemapEntry[]> }> {
  const { entries, split, defaultLocale } = await sitemapEntries(siteId, origin);
  const render = (entry: SitemapEntry) => urlEntry(entry, origin);
  const files = new Map<string, SitemapEntry[]>();
  if (split === "none") {
    const pages = paginate(entries, render, SITEMAP_MAX_URLS, SITEMAP_MAX_BYTES);
    if (pages.length === 1) return { single: pages[0]!, files };
    pages.forEach((page, index) => files.set(String(index + 1), page));
    return { single: null, files };
  }
  const groups = new Map<string, SitemapEntry[]>();
  for (const entry of entries) {
    const key = fileKey(split === "locale" ? entry.locale ?? defaultLocale : entry.type ?? "other");
    const group = groups.get(key);
    if (group) group.push(entry);
    else groups.set(key, [entry]);
  }
  for (const [key, group] of groups) {
    const pages = paginate(group, render, SITEMAP_MAX_URLS, SITEMAP_MAX_BYTES);
    pages.forEach((page, index) => {
      let name = pages.length === 1 ? key : `${key}-${index + 1}`;
      while (files.has(name)) name = `${name}-x`;
      files.set(name, page);
    });
  }
  return { single: null, files };
}

/**
 * `/sitemap.xml`, or one file of its index (`/sitemap-<name>.xml`).
 *
 * Unsplit and up to {@link SITEMAP_MAX_URLS} URLs, `/sitemap.xml` is the
 * urlset itself. Above that, or when `seo.sitemapSplit` asks for files per
 * language or type, `/sitemap.xml` is a sitemap index of `/sitemap-<name>.xml`
 * files, each a urlset within the protocol's limits. Returns null for a file
 * that does not exist.
 */
export async function buildSitemapXml(siteId: string): Promise<string>;
export async function buildSitemapXml(siteId: string, file: string | number): Promise<string | null>;
export async function buildSitemapXml(siteId: string, file?: string | number): Promise<string | null> {
  const origin = siteOrigin();
  const { single, files } = await sitemapFiles(siteId, origin);
  const render = (entry: SitemapEntry) => urlEntry(entry, origin);
  if (file === undefined) {
    if (single) return urlsetXml(single.map(render));
    const lines = [...files].map(([name, entries]) => {
      const lastmod = latest(entries);
      const children = [`    <loc>${esc(`${origin}/sitemap-${name}.xml`)}</loc>`, ...(lastmod ? [`    <lastmod>${esc(lastmod)}</lastmod>`] : [])];
      return `  <sitemap>\n${children.join("\n")}\n  </sitemap>`;
    });
    return `${XML_HEAD}<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${lines.join("\n")}${lines.length ? "\n" : ""}  ${SITEMAP_SCRIPT_ELEMENT}\n</sitemapindex>\n`;
  }
  /** A single-file sitemap has no other files; /sitemap.xml is the only one. */
  const entries = single ? undefined : files.get(String(file).toLowerCase());
  return entries ? urlsetXml(entries.map(render)) : null;
}

/** A plugin-supplied lastmod as the protocol writes it, or undefined when it cannot be read. */
function cleanLastmod(value: unknown): string | undefined {
  if (typeof value !== "string" || !value.trim()) return undefined;
  const raw = value.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
  const time = Date.parse(raw);
  return Number.isNaN(time) ? undefined : new Date(time).toISOString();
}

/**
 * Hreflang links made safe to print: a valid language tag and an http(s) URL
 * (a site-root path gets the site origin), the first per language only.
 */
function cleanAlternates(value: unknown, origin: string): HtmlAlternate[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const seen = new Set<string>();
  const out: HtmlAlternate[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== "object") continue;
    const { locale, href } = raw as { locale?: unknown; href?: unknown };
    if (typeof locale !== "string" || !HREFLANG.test(locale) || typeof href !== "string") continue;
    let absolute = href.trim();
    if (isSiteRootPath(absolute)) {
      absolute = `${origin}${absolute}`;
    } else {
      try {
        const url = new URL(absolute);
        if (url.protocol !== "https:" && url.protocol !== "http:") continue;
        absolute = url.href;
      } catch {
        continue;
      }
    }
    const key = locale.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ locale, href: absolute });
  }
  return out.length ? out : undefined;
}

/** One entry from `seo.sitemapEntries`, or null when it has no site-root path. */
function cleanEntry(value: unknown, origin: string): SitemapEntry | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  if (!isSiteRootPath(raw.path)) return null;
  const entry: SitemapEntry = { path: raw.path };
  const lastmod = cleanLastmod(raw.lastmod);
  if (lastmod) entry.lastmod = lastmod;
  const alternates = cleanAlternates(raw.alternates, origin);
  if (alternates) entry.alternates = alternates;
  if (typeof raw.locale === "string" && HREFLANG.test(raw.locale)) entry.locale = raw.locale;
  if (typeof raw.type === "string" && raw.type.trim()) entry.type = raw.type.trim().slice(0, 100);
  return entry;
}

/**
 * Hreflang links for one page in several languages: every language version
 * plus `x-default` (the default language's version, or the first one).
 */
function alternatesFor(members: Array<{ locale: string; path: string }>, defaultLocale: string, origin: string): HtmlAlternate[] | undefined {
  const byLocale = new Map<string, string>();
  for (const member of members) if (!byLocale.has(member.locale)) byLocale.set(member.locale, member.path);
  if (byLocale.size < 2) return undefined;
  const links = [...byLocale].map(([locale, path]) => ({ locale, href: `${origin}${path}` }));
  const fallback = links.find((link) => link.locale === defaultLocale) ?? links[0]!;
  links.push({ locale: "x-default", href: fallback.href });
  return links;
}

/**
 * Every URL the sitemap lists, without any SEO plugin: the home page, every
 * published entry that search engines may index, and term archives, each with
 * its last change and its other languages. An entry is left out when its type
 * is kept out of search engines, it is set to `noindex` (by itself or by its
 * type), or it is a page chosen as an error page. Plugins change the list through `seo.sitemapPaths` and
 * `seo.sitemapEntries`; private account pages are always left out.
 */
async function sitemapEntries(siteId: string, origin: string): Promise<{ entries: SitemapEntry[]; split: SitemapSplit; defaultLocale: string }> {
  const defaultLocale = await getDefaultLocale(siteId);
  const typeSettings = await getContentTypeSettingsMap(siteId);
  const published = (await listPublishedContentRefs(siteId)).filter(item => typeSettings.get(item.type)?.seo !== false);
  const home = await getHomeContent(siteId, defaultLocale, false);
  const state = await getPermalinkState(siteId);
  const permalinks = state.settings;
  const terms = await listPermalinkTerms(siteId);
  const resolvePermalink = await createContentPermalinkResolver(siteId, {
    state, defaultLocale, terms, homes: new Map([[defaultLocale, home]]),
  });
  const scope = await getAnonymousVisibilityScope(siteId);
  const isErrorPage = await errorPageMatcher(siteId);
  const indexed = (item: { id: string; translationGroupId?: string | null; type: string; fields?: Record<string, unknown> | null }) =>
    !isErrorPage(item) && resolveEntryIndexing(typeSettings.get(item.type), item.fields) === "index";
  const homeListed = !home || (typeSettings.get(home.type)?.seo !== false && scope.allows(home) && indexed(home));

  const byPath = new Map<string, SitemapEntry>();
  /** The first entry for a path wins; a later one only fills in what it lacks. */
  const add = (entry: SitemapEntry) => {
    const current = byPath.get(entry.path);
    if (!current) {
      byPath.set(entry.path, entry);
      return;
    }
    current.lastmod ??= entry.lastmod;
    current.locale ??= entry.locale;
    current.type ??= entry.type;
  };
  if (homeListed) add({ path: "/", locale: defaultLocale, ...(home ? { type: home.type, lastmod: home.updatedAt || undefined } : {}) });

  const noindexPaths = new Set<string>();
  const groups = new Map<string, Array<{ locale: string; path: string }>>();
  const listed = new Map<string, (typeof published)[number]>();
  for (const item of published) {
    const isHome =
      home &&
      (item.id === home.id ||
        (item.translationGroupId && item.translationGroupId === home.translationGroupId));
    const pagePath = isHome || item.slug === "home" || item.slug === "" ? "/" : `/${item.slug}`;
    const path = isHome || pagePath === "/" ? slashPath(localePath(item.locale, "/", defaultLocale), permalinks.trailingSlash) : await resolvePermalink(item);
    if (!indexed(item)) {
      noindexPaths.add(path);
      continue;
    }
    listed.set(item.id, item);
    add({ path, locale: item.locale, type: item.type, ...(item.updatedAt ? { lastmod: item.updatedAt } : {}) });
    const group = item.translationGroupId ?? item.id;
    const members = groups.get(group);
    if (members) members.push({ locale: item.locale, path });
    else groups.set(group, [{ locale: item.locale, path }]);
  }
  for (const members of groups.values()) {
    const alternates = alternatesFor(members, defaultLocale, origin);
    if (!alternates) continue;
    for (const member of members) {
      const entry = byPath.get(member.path);
      if (entry && !entry.alternates) entry.alternates = alternates;
    }
  }

  const publishedLocales = new Set([...listed.values()].map((item) => item.locale));
  for (const term of terms) {
    const lastmodByLocale = new Map<string, string>();
    for (const id of term.contentIds) {
      const item = listed.get(id);
      if (!item) continue;
      const current = lastmodByLocale.get(item.locale);
      if (current === undefined || (item.updatedAt && item.updatedAt > current)) lastmodByLocale.set(item.locale, item.updatedAt ?? "");
    }
    const members: Array<{ locale: string; path: string }> = [];
    for (const locale of publishedLocales) {
      if (!lastmodByLocale.has(locale)) continue;
      const path = taxonomyPermalink(term, locale, permalinks, defaultLocale);
      members.push({ locale, path });
      add({ path, locale, type: `taxonomy-${term.taxonomy}`, ...(lastmodByLocale.get(locale) ? { lastmod: lastmodByLocale.get(locale) } : {}) });
    }
    const alternates = alternatesFor(members, defaultLocale, origin);
    if (alternates) for (const member of members) byPath.get(member.path)!.alternates ??= alternates;
  }

  const { getRuntimeHooks } = await import("../plugins/plugin-runtime.js");
  const hooks = getRuntimeHooks();
  let entries = [...byPath.values()];
  if (hooks.has("seo.sitemapPaths")) {
    const paths = await hooks.applyFilter("seo.sitemapPaths", entries.map((entry) => entry.path), { siteId });
    const known = new Map(entries.map((entry) => [entry.path, entry]));
    const locales = [...publishedLocales];
    const seen = new Set<string>();
    entries = [];
    for (const path of Array.isArray(paths) ? paths : []) {
      if (typeof path !== "string" || seen.has(path)) continue;
      seen.add(path);
      entries.push(known.get(path) ?? { path, locale: parseLocalePrefix(path, locales).locale ?? defaultLocale });
    }
  }
  if (hooks.has("seo.sitemapEntries")) {
    const chosen = await hooks.applyFilter("seo.sitemapEntries", entries.map((entry) => structuredClone(entry)), { siteId, defaultLocale });
    entries = (Array.isArray(chosen) ? chosen : []).flatMap((value) => {
      const entry = cleanEntry(value, origin);
      return entry ? [entry] : [];
    });
  }
  let split: SitemapSplit = "none";
  if (hooks.has("seo.sitemapSplit")) {
    const chosen: unknown = await hooks.applyFilter("seo.sitemapSplit", split, { siteId });
    if (chosen === "locale" || chosen === "type") split = chosen;
  }

  const privateRules = await accountPageExclusions(siteId);
  const seen = new Set<string>();
  entries = entries.filter((entry) => {
    if (seen.has(entry.path) || noindexPaths.has(entry.path) || isExcludedPath(entry.path, privateRules)) return false;
    seen.add(entry.path);
    return true;
  });
  return { entries, split, defaultLocale };
}
