// SPDX-License-Identifier: MIT

import fs from "node:fs";
import fsp from "node:fs/promises";
import http from "node:http";
import https from "node:https";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { Request, Response } from "express";
import { getJfRoot } from "../runtime/jf-root.js";
import { logSafe } from "../security/log-safe.js";
import { ADMIN_UI_LOCALES } from "../i18n/locales.js";

interface SerializedResponse {
  status: number;
  statusText: string;
  headers: Record<string, string>;
  body: string;
}

interface AdminSsrPayload {
  url: string;
  locale: string;
  adminBasePath: string;
  responses: Record<string, SerializedResponse>;
}

type RenderAdmin = (url: string, payload: AdminSsrPayload) => string;

const ADMIN_LOCALES = ADMIN_UI_LOCALES;
const SCRIPT_UNSAFE = /[<>&\u2028\u2029]/g;

function adminUiDist(): string {
  const root = getJfRoot();
  const candidates = [
    path.join(root, "apps/server/admin-ui/dist"),
    path.join(path.dirname(fileURLToPath(import.meta.url)), "../../../admin-ui/dist"),
  ];
  return candidates.find((candidate) => fs.existsSync(candidate)) ?? candidates[0]!;
}

export function adminClientDir(): string {
  return path.join(adminUiDist(), "client");
}

export function adminClientIndex(): string {
  return path.join(adminClientDir(), "index.html");
}

function adminServerEntry(): string {
  return path.join(adminUiDist(), "server", "entry-server.js");
}

export function serializeAdminSsrData(value: unknown): string {
  return JSON.stringify(value).replace(
    SCRIPT_UNSAFE,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}

/**
 * The admin's own light/dark choice. Keep the name in sync with
 * `ADMIN_THEME_COOKIE` in `admin-ui/src/lib/admin-theme.ts`.
 */
export const ADMIN_THEME_COOKIE = "jf_admin_theme";

/**
 * Put the saved admin theme on `<html>` so the first paint already uses it.
 * Only the two fixed values are written; anything else follows the OS.
 */
export function applyAdminThemeAttribute(html: string, cookieValue: unknown): string {
  if (cookieValue !== "light" && cookieValue !== "dark") return html;
  return html.replace(/<html(\s|>)/, `<html data-jf-theme="${cookieValue}"$1`);
}

/**
 * Menus a signed-in user collapsed to icons, each kept in its own cookie and
 * marked on `<html>` so the first paint already shows them collapsed. Keep in
 * sync with `COLLAPSIBLE` in `admin-ui/src/lib/admin-nav-collapse.ts`.
 */
export const ADMIN_COLLAPSE_COOKIES = {
  /** The main sidebar. */
  jf_admin_nav: "data-jf-nav",
  /** The Settings page's menu. */
  jf_admin_settings_nav: "data-jf-settings-nav",
} as const;

/** Mark `<html>` with `attribute="collapsed"` when the cookie says so; anything else leaves it alone. */
function applyCollapsedAttribute(html: string, attribute: string, cookieValue: unknown): string {
  if (cookieValue !== "collapsed") return html;
  return html.replace(/<html(\s|>)/, `<html ${attribute}="collapsed"$1`);
}

/** Mark `<html>` when the sidebar is collapsed so the first paint already shows icons only. */
export function applyAdminNavAttribute(html: string, cookieValue: unknown): string {
  return applyCollapsedAttribute(html, ADMIN_COLLAPSE_COOKIES.jf_admin_nav, cookieValue);
}

/** Apply every collapsed menu the request's cookies record. */
export function applyAdminCollapseAttributes(html: string, cookies: Record<string, unknown> | undefined): string {
  let out = html;
  for (const [cookie, attribute] of Object.entries(ADMIN_COLLAPSE_COOKIES)) out = applyCollapsedAttribute(out, attribute, cookies?.[cookie]);
  return out;
}

function preferredLocale(req: Request): string {
  const cookieLocale =
    typeof req.cookies?.jf_locale === "string" ? (req.cookies.jf_locale.split("-")[0] ?? "") : "";
  if ((ADMIN_LOCALES as readonly string[]).includes(cookieLocale)) return cookieLocale;
  const language = req.acceptsLanguages(...ADMIN_LOCALES);
  return typeof language === "string" ? language : "en";
}

/**
 * The server-side data a full admin page load embeds, for `originalUrl` under
 * `/admin`. Translations are embedded for `locale` (the one the admin renders
 * in, see `preferredLocale`) and English (the fallback for missing keys) only:
 * every catalog is ~400 KB, and embedding all of them made each admin page
 * several megabytes. Switching language fetches the new catalog.
 */
export function adminPrefetchPaths(originalUrl: string, locale = "en"): string[] {
  const url = new URL(originalUrl, "http://justflows.local");
  const catalogLocale = (ADMIN_LOCALES as readonly string[]).includes(locale) ? locale : "en";
  const pathname = url.pathname.replace(/\/$/, "") || "/";
  const paths = new Set<string>([
    "/api/site/identity",
    "/api/updates",
    "/api/plugins/admin-menu",
    "/api/auth/me",
    "/api/preferences",
    /** Entry counts beside each content type in the sidebar. */
    "/api/content/counts",
    /** Every content type, listed under Content in the sidebar. */
    "/api/content-types",
    /** The dot beside Comments in the sidebar; refused for viewers who may not moderate. */
    "/api/comments?status=pending&limit=1",
    `/api/i18n/${catalogLocale}`,
    "/api/i18n/en",
  ]);
  if (url.searchParams.get("preview") === "1") paths.add("/api/site/identity?preview=1");

  if (pathname === "/admin") {
    /** Home: setup steps, drafts to pick up, and plugin cards render on first paint. */
    paths.add("/api/dashboard/setup");
    paths.add("/api/content?status=draft&limit=5");
    paths.add("/api/content?status=scheduled&limit=5");
    paths.add("/api/plugins/dashboard-panels");
    /** "Needs your attention" and "From Justflows"; both refuse viewers who may not see them. */
    paths.add("/api/security/center");
    paths.add("/api/dashboard/news");
    return [...paths];
  }
  if (pathname === "/admin/content") {
    paths.add("/api/languages");
    paths.add("/api/settings");
    paths.add("/api/content-types");
  } else if (pathname === "/admin/content/new") {
    const type = url.searchParams.get("type") ?? "post";
    paths.add("/api/languages/active");
    paths.add(`/api/content-types/${encodeURIComponent(type)}`);
  } else if (/^\/admin\/content\/[^/]+\/builder$/.test(pathname)) {
    const id = pathname.split("/")[3]!;
    paths.add(`/api/content/${encodeURIComponent(id)}`);
    paths.add("/api/blocks");
    paths.add("/api/menus");
    paths.add("/api/headers/options");
    paths.add("/api/reusable-blocks");
    paths.add("/api/themes/patterns");
  } else if (/^\/admin\/content\/[^/]+$/.test(pathname)) {
    const id = pathname.split("/")[3]!;
    paths.add("/api/languages/active");
    paths.add("/api/settings");
    paths.add("/api/headers/options");
    paths.add(`/api/content/${encodeURIComponent(id)}`);
  } else if (pathname === "/admin/content-types") {
    paths.add("/api/content-types");
  } else if (pathname === "/admin/taxonomies") {
    paths.add("/api/taxonomies");
  } else if (pathname === "/admin/media") {
    paths.add("/api/media");
  } else if (pathname === "/admin/plugins") {
    paths.add("/api/plugins");
  } else if (/^\/admin\/plugins\/[^/]+\/settings$/.test(pathname)) {
    const id = pathname.split("/")[3]!;
    paths.add(`/api/plugins/${encodeURIComponent(id)}/settings`);
  } else if (pathname === "/admin/themes") {
    paths.add("/api/themes");
  } else if (pathname === "/admin/themes/customize") {
    paths.add("/api/template-parts/footer");
    paths.add("/api/headers");
    paths.add("/api/menus");
    paths.add("/api/site/identity");
    paths.add("/api/languages/active");
    paths.add("/api/themes/customize");
  } else if (pathname === "/admin/design") {
    paths.add("/api/css-providers");
  } else if (pathname === "/admin/menus") {
    paths.add("/api/menus");
    paths.add("/api/languages");
    paths.add("/api/content-types");
  } else if (pathname === "/admin/users") {
    /** The first page UsersPage asks for (PAGE_SIZE 50), not every account. */
    paths.add("/api/users?page=1&pageSize=50");
  } else if (pathname === "/admin/settings") {
    paths.add("/api/settings");
  } else if (pathname === "/admin/comments") {
    paths.add("/api/comments?status=pending");
  } else if (pathname === "/admin/marketplace") {
    paths.add("/api/marketplace");
    paths.add("/api/plugins");
    paths.add("/api/themes");
  } else if (pathname === "/admin/settings/tools") {
    paths.add("/api/performance/settings");
    paths.add("/api/cache/settings");
    paths.add("/api/performance/stats");
    paths.add("/api/cache/stats");
  } else if (pathname === "/admin/settings/diagnostics") {
    paths.add("/api/diagnostics");
  } else if (pathname === "/admin/platform/workspaces") {
    paths.add("/api/platform/overview");
  } else if (pathname === "/admin/platform/sites") {
    /** PlatformSitesPage's first page (PAGE_SIZE 50). */
    paths.add("/api/platform/sites?page=1&pageSize=50");
  } else if (pathname === "/admin/platform/defaults") {
    paths.add("/api/platform/quota-defaults");
  } else if (/^\/admin\/platform\/workspaces\/[^/]+$/.test(pathname)) {
    const id = pathname.split("/")[4] ?? "";
    paths.add(`/api/platform/tenants/${encodeURIComponent(id)}`);
  } else if (/^\/admin\/platform\/sites\/[^/]+\/users$/.test(pathname)) {
    const id = pathname.split("/")[4] ?? "";
    /** PlatformSiteUsersPage's first page (PAGE_SIZE 50). */
    paths.add(`/api/platform/sites/${encodeURIComponent(id)}/users?page=1&pageSize=50`);
  } else if (/^\/admin\/platform\/sites\/[^/]+$/.test(pathname)) {
    const id = pathname.split("/")[4] ?? "";
    paths.add(`/api/platform/sites/${encodeURIComponent(id)}`);
  } else if (pathname === "/admin/settings/languages") {
    paths.add("/api/languages");
  } else if (pathname === "/admin/settings/security") {
    paths.add("/api/security/center");
  } else if (pathname === "/admin/settings/security/web-server") {
    paths.add("/api/security/web-server");
  } else if (pathname === "/admin/settings/security/integrity") {
    paths.add("/api/security/integrity");
  } else if (
    pathname === "/admin/settings/security/header-grade" ||
    pathname === "/admin/settings/security/headers" ||
    pathname === "/admin/settings/security/advanced"
  ) {
    paths.add("/api/security/headers");
  } else if (pathname === "/admin/settings/security/admin-path") {
    paths.add("/api/security/admin-path");
  } else if (pathname === "/admin/settings/security/passkeys") {
    paths.add("/api/security/passkeys");
  } else if (pathname === "/admin/settings/security/sign-in") {
    paths.add("/api/security/sign-in");
  } else if (pathname === "/admin/settings/account" || pathname === "/admin/settings/account") {
    paths.add("/api/auth/2fa");
    paths.add("/api/auth/passkeys");
  } else if (pathname === "/admin/settings/security/audit") {
    paths.add("/api/audit");
  }
  return [...paths];
}

/**
 * Host header for a loopback prefetch.
 *
 * The connection stays on 127.0.0.1, but that name is not a site once a
 * second hostname exists. The prefetch has to present the same Host the
 * browser used, or `/api/auth/me` 404s and the admin sidebar renders with
 * no role.
 */
export function ssrPrefetchHost(hostname: string, hostHeader: string | undefined): string {
  const header = hostHeader?.split(",")[0]?.trim() ?? "";
  if (!hostname) return header || "127.0.0.1";
  const port = header.startsWith("[") ? "" : (header.match(/:(\d+)$/)?.[1] ?? "");
  if (!port || port === "80" || port === "443") return hostname;
  return `${hostname}:${port}`;
}

async function fetchOne(
  origin: string,
  requestPath: string,
  cookie: string,
  host: string,
): Promise<SerializedResponse> {
  const url = new URL(requestPath, origin);
  const transport = url.protocol === "https:" ? https : http;
  return await new Promise((resolve, reject) => {
    const req = transport.request(
      {
        protocol: url.protocol,
        hostname: url.hostname,
        port: url.port,
        path: `${url.pathname}${url.search}`,
        method: "GET",
        headers: {
          accept: "application/json",
          cookie,
          host,
        },
        timeout: 10_000,
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer | string) => chunks.push(Buffer.from(chunk)));
        response.on("end", () => {
          const headers: Record<string, string> = {};
          const contentType = response.headers["content-type"];
          if (typeof contentType === "string") headers["content-type"] = contentType;
          resolve({
            status: response.statusCode ?? 0,
            statusText: response.statusMessage ?? "",
            headers,
            body: Buffer.concat(chunks).toString("utf8"),
          });
        });
      },
    );
    req.on("error", reject);
    req.on("timeout", () => req.destroy(new Error("SSR prefetch timed out")));
    req.end();
  });
}

/**
 * A plugin route URL the server built: the plugin's own API namespace or
 * `/ext/<id>/…`, plain segments only. Same rule the admin applies before it
 * asks one (`PLUGIN_BADGE_URL` in `admin-ui/src/config/admin-nav.ts`).
 */
const PLUGIN_ROUTE_URL = /^\/(?:api\/[a-z][a-z0-9-]{0,39}|ext\/[a-z0-9.-]+)(?:\/[a-z0-9]+(?:-[a-z0-9]+)*)+$/;

/** At most this many plugin routes asked per page render, however many plugins are active. */
export const MAX_PLUGIN_ROUTE_PREFETCHES = 24;

/** Reads one prefetched body as JSON; a missing, failed or malformed answer reads as `undefined`. */
type ReadPrefetched = <T>(key: string) => T | undefined;

/**
 * Plugin routes the admin asks right after it loads, as the browser will ask
 * them (`withLocale` in `admin-ui/src/lib/use-plugin-route-answers.ts`):
 * sidebar badges and visibility on every page, and on Home the plugin setup
 * steps' status and the Home cards' visibility. Answering them in the server
 * render saves a round of requests after hydration and shows the result on
 * first paint.
 */
export function pluginRouteAnswerPaths(pathname: string, read: ReadPrefetched, locale: string): string[] {
  const urls: unknown[] = [];
  const menu = read<{ items?: Array<{ badgeUrl?: unknown; visibilityUrl?: unknown }> }>("/api/plugins/admin-menu");
  for (const item of Array.isArray(menu?.items) ? menu.items : []) urls.push(item?.badgeUrl, item?.visibilityUrl);
  if (pathname === "/admin") {
    const setup = read<{ pluginSteps?: Array<{ statusUrl?: unknown }> }>("/api/dashboard/setup");
    for (const step of Array.isArray(setup?.pluginSteps) ? setup.pluginSteps : []) urls.push(step?.statusUrl);
    const panels = read<{ panels?: Array<{ visibilityUrl?: unknown }> }>("/api/plugins/dashboard-panels");
    for (const panel of Array.isArray(panels?.panels) ? panels.panels : []) urls.push(panel?.visibilityUrl);
  }
  const valid = urls.filter((url): url is string => typeof url === "string" && PLUGIN_ROUTE_URL.test(url));
  return [...new Set(valid)]
    .slice(0, MAX_PLUGIN_ROUTE_PREFETCHES)
    .map((url) => `${url}?locale=${encodeURIComponent(locale)}`);
}

/**
 * Requests that depend on what the first prefetch answered. `internalUrl` is
 * the page under `/admin`, whatever admin path this site uses.
 */
async function addDerivedResponses(
  req: Request,
  internalUrl: string,
  origin: string,
  host: string,
  locale: string,
  responses: Record<string, SerializedResponse>,
): Promise<void> {
  const pathname = new URL(internalUrl, "http://justflows.local").pathname.replace(/\/$/, "") || "/";
  const derived = new Set<string>();
  const read: ReadPrefetched = <T>(key: string): T | undefined => {
    const response = responses[key];
    if (!response || response.status < 200 || response.status >= 300) return undefined;
    try {
      return JSON.parse(response.body) as T;
    } catch {
      return undefined;
    }
  };
  for (const requestPath of pluginRouteAnswerPaths(pathname, read, locale)) derived.add(requestPath);

  if (pathname === "/admin/content") {
    // Admin content list spans every language; the site's default
    // published locale must never gate what admins can see here.
    /** Page 1 of the unfiltered list, as ContentListPage's contentListUrl() asks for it. */
    derived.add("/api/content?page=1&pageSize=50&group=1");
  }
  if (/^\/admin\/content\/[^/]+$/.test(pathname)) {
    const id = pathname.split("/")[3]!;
    const content = read<{ type?: string; translationGroupId?: string }>(
      `/api/content/${encodeURIComponent(id)}`,
    );
    if (content?.type) derived.add(`/api/content-types/${encodeURIComponent(content.type)}`);
    if (content?.translationGroupId) {
      derived.add(
        `/api/content?translationGroupId=${encodeURIComponent(content.translationGroupId)}&limit=20`,
      );
    }
  }
  if (pathname === "/admin/menus") {
    const menus = read<{ menus?: Array<{ slug?: string }> }>("/api/menus");
    const slug = menus?.menus?.[0]?.slug;
    if (slug) derived.add(`/api/menus/${encodeURIComponent(slug)}`);
    // The "add items" content picker spans every language too — see
    // the /admin/content note above.
    const types = read<{ types?: Array<{ slug?: string }> }>("/api/content-types");
    const slugs = (types?.types ?? [])
      .map((type) => type.slug)
      .filter((slug): slug is string => Boolean(slug));
    const list = slugs.length > 0 ? slugs : ["page", "post"];
    for (const type of list) {
      derived.add(`/api/content?type=${encodeURIComponent(type)}&status=published&limit=100`);
    }
  }
  const cookie = req.get("cookie") ?? "";
  await Promise.all(
    [...derived].map(async (requestPath) => {
      try {
        responses[requestPath] = await fetchOne(origin, requestPath, cookie, host);
      } catch {
        /* client can recover */
      }
    }),
  );
}

/**
 * The page under `/admin`, with its query (`?type=`, `?preview=1`), whatever
 * admin path this site uses; a URL outside the admin path is returned as is.
 */
export function internalAdminUrl(
  publicUrl: string,
  adminPath: string,
  toInternal: (pathname: string, base: string) => string | null,
): string {
  const url = new URL(publicUrl, "http://justflows.local");
  const internalPath = toInternal(url.pathname, adminPath);
  return internalPath ? `${internalPath}${url.search}` : publicUrl;
}

async function buildPayload(req: Request): Promise<AdminSsrPayload> {
  const { getAdminPathConfig, toInternalAdminPath, toPublicAdminPath } =
    await import("./admin-path.js");
  const adminConfig = await getAdminPathConfig();
  const payload: AdminSsrPayload = {
    url: toPublicAdminPath(req.originalUrl, adminConfig.path),
    locale: preferredLocale(req),
    adminBasePath: adminConfig.path,
    responses: {},
  };
  const configuredOrigin = (process.env.APP_URL ?? "").replace(/\/$/, "");
  let origin: string;
  const localPort = req.socket.localPort;
  if (Number.isInteger(localPort) && Number(localPort) > 0) {
    origin = `http://127.0.0.1:${localPort}`;
  } else {
    try {
      origin = new URL(configuredOrigin).origin;
    } catch {
      return payload;
    }
  }
  const cookie = req.get("cookie") ?? "";
  const host = ssrPrefetchHost(req.hostname, req.get("host"));
  const internalUrl = internalAdminUrl(payload.url, adminConfig.path, toInternalAdminPath);
  await Promise.all(
    adminPrefetchPaths(internalUrl, payload.locale).map(async (requestPath) => {
      try {
        payload.responses[requestPath] = await fetchOne(origin, requestPath, cookie, host);
      } catch {
        /* client can recover */
      }
    }),
  );
  await addDerivedResponses(req, internalUrl, origin, host, payload.locale, payload.responses);
  return payload;
}

/** True when the installation has sites besides the main one. A failed read counts as one site. */
async function installationHasOtherSites(): Promise<boolean> {
  try {
    const { loadHostRecords } = await import("../tenancy/registry.js");
    const loaded = await loadHostRecords();
    return (loaded?.siteCount ?? 1) > 1;
  } catch {
    return false;
  }
}

/**
 * Plugin markup for the end of an admin document. A failed filter leaves the
 * page unchanged.
 */
async function appendAdminBody(html: string, req: Request): Promise<string> {
  try {
    const { ensurePluginRuntime, getRuntimeHooks } = await import("../plugins/plugin-runtime.js");
    await ensurePluginRuntime();
    const hooks = getRuntimeHooks();
    if (!hooks.has("admin.body")) return html;
    const { getTenantContext } = await import("../tenancy/context.js");
    const tenant = getTenantContext();
    const siteId = tenant?.siteId ?? "";
    const rootSite = tenant?.rootSite === true && (await installationHasOtherSites());
    const filtered = await hooks.applyFilter(
      "admin.body",
      "",
      { siteId, locale: preferredLocale(req), ...(rootSite ? { rootSite: true } : {}) },
      { siteId, source: "http" },
    );
    const extra = typeof filtered === "string" ? filtered : "";
    if (!extra) return html;
    const marker = "</body>";
    const at = html.lastIndexOf(marker);
    if (at < 0) return html;
    return `${html.slice(0, at)}${extra}\n${html.slice(at)}`;
  } catch (err) {
    console.error("[justflows] admin body filter failed", JSON.stringify({ path: logSafe(req.path) }), err);
    return html;
  }
}

async function loadRenderer(): Promise<RenderAdmin> {
  const entry = adminServerEntry();
  const module = (await import(pathToFileURL(entry).href)) as { render?: RenderAdmin; preloadPages?: () => Promise<void> };
  if (typeof module.render !== "function") throw new Error("Admin SSR bundle has no render export");
  /** Route pages are split into chunks; load them all so `render` stays synchronous. */
  if (typeof module.preloadPages === "function") await module.preloadPages();
  return module.render;
}

/**
 * Send a full page load of a Settings page's old address to its current one
 * under `/admin/settings`, on this site's admin path and with the same query.
 * Permanent, so browsers and bookmarks learn the new address.
 */
export async function redirectToSettingsPath(req: Request, res: Response, internalPath: string): Promise<void> {
  const { getAdminPathConfig, toPublicAdminPath } = await import("./admin-path.js");
  const adminConfig = await getAdminPathConfig();
  const queryAt = req.originalUrl.indexOf("?");
  const query = queryAt === -1 ? "" : req.originalUrl.slice(queryAt);
  res.setHeader("Cache-Control", "private, no-store");
  res.redirect(301, `${toPublicAdminPath(internalPath, adminConfig.path)}${query}`);
}

/**
 * A signed-in request for an admin screen the website switched off (#408)
 * goes to the admin home, where the app would send it too, so the screen is
 * never rendered by the server either. `pathname` is the internal path.
 */
export async function redirectSwitchedOffAdminPage(req: Request, res: Response, pathname: string): Promise<boolean> {
  const siteId = req.session?.siteId;
  if (!siteId) return false;
  const [{ disabledAdminPaths }, { adminPathDisabled }] = await Promise.all([
    import("../tenancy/site-features.js"),
    import("../tenancy/feature-registry.js"),
  ]);
  const screen = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  if (!adminPathDisabled(screen, await disabledAdminPaths(siteId))) return false;
  const { getAdminPathConfig, toPublicAdminPath } = await import("./admin-path.js");
  res.setHeader("Cache-Control", "private, no-store");
  res.redirect(302, toPublicAdminPath("/admin", (await getAdminPathConfig()).path));
  return true;
}

export async function renderAdminPage(req: Request, res: Response): Promise<void> {
  try {
    const [template, render, payload] = await Promise.all([
      fsp.readFile(adminClientIndex(), "utf-8"),
      loadRenderer(),
      buildPayload(req),
    ]);
    const appHtml = render(payload.url, payload);
    const adminAssetBase = `${payload.adminBasePath}/assets`;
    const html = await appendAdminBody(
      applyAdminCollapseAttributes(applyAdminThemeAttribute(template, req.cookies?.[ADMIN_THEME_COOKIE]), req.cookies)
        .replaceAll('src="/assets/', `src="${adminAssetBase}/`)
        .replaceAll('href="/assets/', `href="${adminAssetBase}/`)
        .replace("<!--ssr-outlet-->", appHtml)
        .replace(
          "<!--ssr-data-->",
          `<script id="jf-ssr-data" type="application/json">${serializeAdminSsrData(payload)}</script>`,
        ),
      req,
    );
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("X-Robots-Tag", "noindex, nofollow, noarchive");
    res.setHeader("Vary", "Cookie, Accept-Language");
    res.status(200).type("html").send(html);
  } catch (err) {
    console.error("[justflows] admin SSR failed", JSON.stringify({ path: logSafe(req.path) }), err);
    res.status(503).type("text/plain").send("Admin UI is temporarily unavailable.");
  }
}
