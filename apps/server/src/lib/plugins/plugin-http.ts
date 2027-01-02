// SPDX-License-Identifier: MIT

import { accountCacheMiddleware } from "../../middleware/account-cache.js";
import type { Request, Response, NextFunction } from "express";
import type { PluginHttpMethod, PluginHttpRateLimit, PluginHttpRequest } from "@justflows/sdk";
import { isProtectedHeaderName, SECURITY_HEADER_DEFS } from "../security/security-headers.js";
import { resolveSession } from "../auth/auth-session.js";
import { PASSWORD_CONFIRMATION_HEADER, passwordConfirmed } from "../auth/password-confirmation.js";
import { FRONTEND_CLIENT_HEADERS, frontendAccountUrl, frontendShopperLocale, SHOPPER_LOCALE_HEADER } from "../auth/frontend-shoppers.js";
import { getTenantContext } from "../tenancy/context.js";
import { isInstallationRootRequest, sessionMatchesRequestSite } from "../tenancy/access.js";
import { recordDiagnosticError } from "../runtime/diagnostics.js";
import { runAsDelegate } from "../security/delegated-call.js";
import { parseLocalePrefix } from "../i18n/locales.js";
import { sanitizeBlockDocument } from "@justflows/blocks";
import type { BlockNode } from "../runtime/types.js";
import type { PluginBlocksPage } from "../../routes/public/public-site.js";

/**
 * Headers a plugin may not set on the response.
 *
 * Plugin output used to be copied over the response verbatim, so a handler
 * could replace the Content-Security-Policy the platform had just set, widen
 * Access-Control-Allow-Origin, or plant a Set-Cookie. Plugins already run
 * in-process — this is not a sandbox — but silently disarming a site-wide
 * security header is a different thing from running code, and nothing about it
 * would be visible to the operator.
 */
const RESERVED_RESPONSE_HEADERS = new Set<string>([
  ...SECURITY_HEADER_DEFS.map((def) => def.header.toLowerCase()),
  "content-security-policy",
  "content-security-policy-report-only",
  "strict-transport-security",
  "access-control-allow-origin",
  "access-control-allow-credentials",
  "access-control-allow-headers",
  "access-control-allow-methods",
  "set-cookie",
]);

/**
 * Request headers never forwarded to plugin code.
 * `x-jf-plugin-caller` is set only by an in-process plugin call.
 */
const STRIPPED_REQUEST_HEADERS = new Set([
  "cookie",
  "authorization",
  "proxy-authorization",
  "x-jf-plugin-caller",
  PASSWORD_CONFIRMATION_HEADER,
  ...FRONTEND_CLIENT_HEADERS,
]);

/** Never assign these as plain object keys sourced from request data. */
const UNSAFE_OBJECT_KEYS = new Set(["__proto__", "constructor", "prototype"]);

/** Every non-GET plugin route needs the session CSRF token unless it registered `csrf: false`. */
export function requiresPluginCsrf(method: PluginHttpMethod, route?: { csrf?: false }): boolean {
  if (method === "GET") return false;
  if (route?.csrf === false) return false;
  return true;
}

/** Host counter for a route that asked for one. The name is the plugin's, prefixed with its id. */
export function pluginRouteRateBucket(route: {
  pluginId: string;
  path: string;
  rateLimit?: PluginHttpRateLimit;
}): { bucket: string; limit: number; windowMs: number } | null {
  const limit = route.rateLimit;
  if (!limit) return null;
  const name = limit.key ?? route.path;
  return {
    bucket: `plugin:${route.pluginId}:${name}`,
    limit: limit.limit,
    windowMs: limit.windowMs,
  };
}

export function isReservedPluginResponseHeader(name: string): boolean {
  const lower = name.trim().toLowerCase();
  return RESERVED_RESPONSE_HEADERS.has(lower) || isProtectedHeaderName(lower);
}

/**
 * A plugin may send the browser to another path on this site.
 * Anything that could leave the site, or break the header, is refused.
 */
export function safePluginRedirect(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const target = value.trim();
  if (target.length < 1 || target.length > 500) return null;
  if (!target.startsWith("/") || target.startsWith("//")) return null;
  if (target.includes("\\") || target.includes("://") || /[\u0000-\u001F\u007F]/.test(target)) return null;
  if (/%0d|%0a|%5c|%2f%2f/i.test(target)) return null;
  return target;
}

/** Hosts a plugin may send the browser to over plain `http:`: only this machine, for local development. */
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * Another website a plugin route may send the browser to (`externalRedirect`, SDK 1.12.0).
 * Only an absolute https URL (http for loopback), without credentials, that cannot break the header.
 */
export function safePluginExternalRedirect(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const target = value.trim();
  if (target.length < 1 || target.length > 2048) return null;
  if (/[\u0000-\u001F\u007F\s\\]/.test(target)) return null;
  let url: URL;
  try {
    url = new URL(target);
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase();
  const loopback = LOOPBACK_HOSTS.has(host) || host.endsWith(".localhost");
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) return null;
  if (url.username || url.password || !host) return null;
  return url.toString();
}

/**
 * Slug of a published page a plugin route may render in the theme.
 * One path segment, so the value cannot point at another site or a file.
 */
export function safePluginPageSlug(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const slug = value.trim();
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) || slug.length > 200) return null;
  return slug;
}

/**
 * The page a plugin route asked the host to render (`PluginHttpResponse.page`), checked and
 * trimmed, or null when it is not one. Blocks go through the same document sanitizer as stored
 * content; unknown block types render as placeholders, as on any page.
 */
export function safePluginBlocksPage(value: unknown): PluginBlocksPage | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const title = typeof raw["title"] === "string" ? raw["title"].trim().slice(0, 200) : "";
  if (!title || !Array.isArray(raw["blocks"])) return null;
  const description = typeof raw["description"] === "string" ? raw["description"].trim().slice(0, 500) : "";
  const status = raw["status"] === 404 || raw["status"] === 410 ? raw["status"] : 200;
  const template = safePluginPageSlug(raw["template"]);
  const canonical = typeof raw["canonicalPath"] === "string" ? raw["canonicalPath"].trim() : "";
  const canonicalPath = /^\/(?!\/)[^\s\\]{0,1999}$/.test(canonical) ? canonical : null;
  const blocks = sanitizeBlockDocument({ version: 1, blocks: raw["blocks"].slice(0, 500) }).blocks as BlockNode[];
  return { title, description, blocks, status, template, noindex: raw["noindex"] === true, canonicalPath };
}

/** Name stored on the user row, for a form that should show who is signed in. */
async function sessionDisplayName(userId: string, siteId: string): Promise<string> {
  try {
    const { getDb } = await import("../database/db.js");
    const db = await getDb();
    const rows = await db.query<{ display_name: string; username: string }>(
      "SELECT display_name, username FROM users WHERE id = ? AND site_id = ? LIMIT 1",
      [userId, siteId],
    );
    const row = rows[0];
    const name = String(row?.display_name || row?.username || "").replace(/\s+/g, " ").trim();
    return name.slice(0, 120);
  } catch {
    return "";
  }
}

/** A plugin's admin screen: the page the admin frames, `/ext/<id>/admin/...`. */
const PLUGIN_ADMIN_PAGE = /^\/ext\/[^/]+\/admin(?:\/|$)/;

/**
 * The admin user's language: the `jf_locale` cookie the admin language switch sets,
 * otherwise the browser's first Accept-Language tag. An active site locale of the same
 * language wins (`nl` → `nl-NL`), so content lookups still find entries; otherwise the
 * admin language itself, which plugins translate their messages by.
 */
function adminRequestLocale(
  req: Pick<Request, "get"> & { cookies?: Record<string, unknown> },
  activeLocales: string[],
): string | null {
  const cookie = typeof req.cookies?.jf_locale === "string" ? req.cookies.jf_locale : "";
  const header = (req.get("accept-language") ?? "").split(",")[0]?.split(";")[0] ?? "";
  const wanted = (cookie || header).trim();
  if (!/^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i.test(wanted)) return null;
  const lower = wanted.toLowerCase();
  const language = lower.split("-")[0];
  return (
    activeLocales.find((code) => code.toLowerCase() === lower) ??
    activeLocales.find((code) => code.toLowerCase().split("-")[0] === language) ??
    wanted
  );
}

/**
 * The visitor's language for a plugin route. Storefront scripts call
 * `/ext/<id>/...` from a page such as `/nl-NL/shop`; the same-origin Referer
 * carries that page's locale prefix. A call from a plugin's admin screen
 * (`/ext/<id>/admin/...`) gets the admin user's language. Anything else gets
 * the site default.
 */
/**
 * The visitor address a plugin route sees: the one rate limits use (the
 * connecting address, a trusted proxy's report, or a frontend client's
 * shopper address), so a plugin never has to trust x-forwarded-for itself.
 */
export async function pluginClientIp(req: { ip?: string; socket?: { remoteAddress?: string } }): Promise<string | undefined> {
  const { clientIp } = await import("../security/rate-limit.js");
  const address = clientIp(req);
  return address === "unknown" ? undefined : address;
}

export function pluginRequestLocale(
  req: Pick<Request, "path" | "get"> & { cookies?: Record<string, unknown> },
  activeLocales: string[],
  defaultLocale: string,
): string {
  const own = parseLocalePrefix(req.path, activeLocales).locale;
  if (own) return own;
  const referer = req.get("referer");
  const host = req.get("host");
  if (referer && host) {
    try {
      const url = new URL(referer);
      if (url.host === host) {
        const fromPage = parseLocalePrefix(url.pathname, activeLocales).locale;
        if (fromPage) return fromPage;
        if (PLUGIN_ADMIN_PAGE.test(url.pathname)) {
          const admin = adminRequestLocale(req, activeLocales);
          if (admin) return admin;
        }
      }
    } catch {
      /** Malformed Referer: fall through to the default. */
    }
  }
  return defaultLocale;
}

/**
 * The path a site-root page route answers under a language prefix: `/nl-NL/products` reaches the
 * route registered at `/products`, so a plugin's own pages work in every site language as content
 * pages do. Only GET, only an active language, and never the `/api/` or `/ext/` routes, which
 * have no language. Null when the path has no such prefix.
 */
export function localizedPluginRoutePath(method: string, path: string, activeLocales: string[]): string | null {
  if (method !== "GET" || activeLocales.length < 2) return null;
  const { locale, restPath } = parseLocalePrefix(path, activeLocales);
  if (!locale || restPath === "/" || /^\/(?:api|ext)(?:\/|$)/.test(restPath)) return null;
  return restPath;
}

/** Whether the request's site has this plugin active. Single-site requests have no allowlist to apply. */
export function pluginActiveForRequest(pluginId: string): boolean {
  const ctx = getTenantContext();
  if (!ctx) return true;
  return ctx.activePluginIds !== null && ctx.activePluginIds.has(pluginId);
}

/**
 * Whether the plugin is switched off for this request's site: its
 * `<plugin id>.enabled` switch is stored off or its workspace holds it
 * (`pluginsTurnedOff`, read once per request by the tenant middleware).
 * Every way into a plugin other than its HTTP routes (agent and public MCP
 * tools, block renders, mail transports) checks this as the routes do.
 */
export function pluginOffForRequest(pluginId: string): boolean {
  return getTenantContext()?.disabledPluginIds?.has(pluginId) === true;
}

/** Active on this request's site and not switched off or held there. */
export function pluginUsableForRequest(pluginId: string): boolean {
  return pluginActiveForRequest(pluginId) && !pluginOffForRequest(pluginId);
}

/**
 * A `{ network: true }` route runs on this request's site when the plugin
 * holds `platform:network`, multisite is on, and the plugin is active on the
 * main site. Without a site context there is nothing to widen.
 */
export function networkRouteAllowed(pluginId: string, permissions: readonly string[] | undefined): boolean {
  const ctx = getTenantContext();
  if (!ctx || !permissions?.includes("platform:network")) return false;
  return ctx.networkPluginIds?.has(pluginId) === true;
}

/** True only on the main site for a platform operator; any failure reads as no. */
async function platformOperatorOnMainSite(userId: string): Promise<boolean> {
  try {
    const access = await import("../tenancy/access.js");
    return access.isInstallationRootRequest() && (await access.isPlatformOperator(userId));
  } catch {
    return false;
  }
}

/** Shared API guard envelope, opt-in so legacy plugin clients keep their contract. */
export function pluginHttpErrorBody(structured: boolean | undefined, status: number, message: string, requestId?: string | null): Record<string, unknown> {
  if (!structured) return { error: message, ...(requestId ? { requestId } : {}) };
  const codes: Record<number, string> = { 400: "invalid_request", 401: "unauthorized", 403: "forbidden", 404: "not_found", 429: "rate_limited", 500: "internal_error" };
  return { error: { code: codes[status] ?? "request_failed", message, ...(requestId ? { requestId } : {}) } };
}

/**
 * Drop cached public pages after a plugin write: one site, or with `"network"`
 * every live site in the installation (a `{ network: true }` hook's markup).
 */
async function revalidateAfterPluginWrite(target: string | "network" | undefined): Promise<void> {
  const { revalidateOnUpdate } = await import("../cache/cache-revalidate.js");
  if (target !== "network") {
    await revalidateOnUpdate("plugin", target ? { siteId: target } : undefined);
    return;
  }
  const { getControlDb } = await import("../database/db.js");
  const control = await getControlDb();
  const rows = await control.query<{ id: string }>("SELECT id FROM sites WHERE status <> 'deleted'");
  for (const row of rows) await revalidateOnUpdate("plugin", { siteId: String(row.id) });
}

export async function dispatchPluginHttp(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const { ensurePluginRuntime, getPluginLoader } = await import("./plugin-runtime.js");
  await ensurePluginRuntime();
  const loader = getPluginLoader();
  if (!loader) {
    next();
    return;
  }

  const method: PluginHttpMethod | null =
    req.method === "GET" ||
    req.method === "POST" ||
    req.method === "PUT" ||
    req.method === "PATCH" ||
    req.method === "DELETE"
      ? req.method
      : null;
  if (!method) {
    next();
    return;
  }

  let matched = loader.httpRouter.match(method, req.path);
  if (!matched && method === "GET") {
    const { getActiveLocaleCodes } = await import("../i18n/languages-db.js");
    const unprefixed = localizedPluginRoutePath(method, req.path, await getActiveLocaleCodes().catch(() => []));
    const inner = unprefixed ? loader.httpRouter.match(method, unprefixed) : undefined;
    /** Only a site-root route: a namespaced one keeps its own URL. */
    if (inner && !inner.route.path.startsWith("/ext/")) matched = inner;
  }
  if (!matched) {
    next();
    return;
  }
  const { route: match, params } = matched;

  // The router is process-wide; a route only exists on sites where its plugin
  // is active. An unknown allowlist fails closed. A `{ network: true }` route
  // also exists wherever the plugin is active on the main site.
  const network = match.network === true && networkRouteAllowed(match.pluginId, loader.getPlugin(match.pluginId)?.manifest.permissions);
  if (!network && !pluginActiveForRequest(match.pluginId)) {
    next();
    return;
  }

  /** A registered `<plugin id>.enabled` site flag gates every route the plugin owns. */
  const context = getTenantContext();
  if (context?.siteId) {
    const { enforceQuota, listMeterDefinitions } = await import("../tenancy/quotas.js");
    const featureKey = `${match.pluginId}.enabled`;
    if (listMeterDefinitions("site").some((meter) => meter.key === featureKey && meter.unit === "flag")) {
      const block = await enforceQuota(featureKey, context.siteId, 0);
      if (block) {
        res.status(block.status).json(pluginHttpErrorBody(match.structuredErrors, block.status, block.error));
        return;
      }
    }
    /** A workspace hold stops every route the plugin owns, webhooks included. */
    const { pluginHoldForSite, heldResponseBody } = await import("../tenancy/plugin-holds.js");
    const hold = await pluginHoldForSite(context.siteId, match.pluginId);
    if (hold) {
      const body = heldResponseBody(hold);
      res.status(403).json(match.structuredErrors ? { error: { code: body.code, message: body.error, actionPath: body.actionPath } } : body);
      return;
    }
  }

  /**
   * A route registered with `publicApi: true` follows the site's public API
   * policy like `/api/v1` (justflows-ce#406): the same 404 when the caller may
   * not use it, the same CORS headers, and the per-token or per-address limit.
   */
  let publicApiToken = false;
  if (match.publicApi === true) {
    const { admitPublicApi } = await import("../../middleware/public-api.js");
    if (!(await admitPublicApi(req, res))) {
      res.status(404).json(pluginHttpErrorBody(match.structuredErrors, 404, "Not found"));
      return;
    }
    const { setPublicApiCorsHeaders } = await import("../../middleware/public-api-cors.js");
    setPublicApiCorsHeaders(req, res, req.publicApiPolicy?.allowedOrigins ?? []);
    const { consumePublicApiRate } = await import("../../middleware/public-api-rate-limit.js");
    if (!consumePublicApiRate(req, res, pluginHttpErrorBody(match.structuredErrors, 429, "Too many requests"))) return;
    publicApiToken = req.publicApiKey !== undefined;
  }

  // These routes are mounted at the application root, not under /api, so the
  // csrfProtection middleware never sees them — every plugin mutation was
  // cross-site forgeable. Checked here, on the one path that reaches them.
  // A route opts into a ceiling and out of CSRF when it is registered.
  const ceiling = pluginRouteRateBucket(match);
  if (ceiling) {
    const { clientIp, consumeRateLimit } = await import("../security/rate-limit.js");
    if (!consumeRateLimit(`${ceiling.bucket}:${clientIp(req)}`, ceiling.limit, ceiling.windowMs)) {
      res.status(429).json(pluginHttpErrorBody(match.structuredErrors, 429, "Too many requests"));
      return;
    }
  }

  // A management API key stands in for the cookie. It is no ambient credential,
  // so its requests skip CSRF, and a cookie sent with it is ignored.
  const { resolvePluginKeySession } = await import("./plugin-http-key.js");
  /** A read token admitted the request: it reaches the handler as anonymous, not as a management key. */
  const keyed = publicApiToken ? { kind: "none" as const } : await resolvePluginKeySession(req, res);
  if (keyed.kind === "limited") return;
  if (keyed.kind === "denied") {
    res.status(401).json(pluginHttpErrorBody(match.structuredErrors, 401, "Unauthorized"));
    return;
  }

  if (keyed.kind === "none" && requiresPluginCsrf(method, match)) {
    const { csrfProtection } = await import("../../middleware/csrf.js");
    // Synchronous: it either calls next() or answers 403 itself, so the flag
    // is settled by the time the call returns.
    let passed = false;
    const originalJson = res.json;
    if (match.structuredErrors) {
      res.json = function (body: unknown) {
        const message = body && typeof body === "object" && "error" in body && typeof body.error === "string" ? body.error : "Invalid CSRF token";
        return originalJson.call(this, pluginHttpErrorBody(true, 403, message));
      };
    }
    try {
      csrfProtection(req, res, () => { passed = true; });
    } finally { res.json = originalJson; }
    if (!passed) return;
  }

  const requestContext = getTenantContext();
  try {
    const query: Record<string, string> = {};
    for (const [key, value] of Object.entries(req.query)) {
      if (UNSAFE_OBJECT_KEYS.has(key)) continue;
      if (typeof value === "string") query[key] = value;
    }
    const headers: Record<string, string> = {};
    for (const [key, value] of Object.entries(req.headers)) {
      if (UNSAFE_OBJECT_KEYS.has(key)) continue;
      if (typeof value !== "string") continue;
      if (STRIPPED_REQUEST_HEADERS.has(key.toLowerCase())) continue;
      headers[key] = value;
    }
    /** The language a frontend client sent for its shopper, as the client middleware checked it (#441). */
    const shopperLocale = frontendShopperLocale();
    if (shopperLocale) headers[SHOPPER_LOCALE_HEADER] = shopperLocale;

    // Same rule as the core auth middleware: a cookie only counts on the site it was issued for.
    const resolved = keyed.kind === "ok" ? null : await resolveSession(req, res).catch(() => null);
    const cookieSession = resolved && sessionMatchesRequestSite(resolved.siteId) ? resolved : null;
    const access = cookieSession
      ? await import("../auth/access-policy.js").then(({ getEffectiveAccess }) =>
          getEffectiveAccess(cookieSession.userId, cookieSession.siteId, cookieSession.role),
        )
      : null;
    const displayName = cookieSession ? await sessionDisplayName(cookieSession.userId, cookieSession.siteId) : "";
    /** Platform operators are only recognised on the main site, with a cookie and not a key. */
    const operator = cookieSession ? await platformOperatorOnMainSite(cookieSession.userId) : false;
    const session = keyed.kind === "ok"
      ? keyed.session
      : cookieSession
        ? {
            userId: cookieSession.userId,
            siteId: cookieSession.siteId,
            role: cookieSession.role,
            roles: access?.roles ?? [cookieSession.role],
            email: cookieSession.email,
            ...(displayName ? { displayName } : {}),
            capabilities: access?.capabilities ?? [],
            scopes: access?.policy.scopes ?? {},
            ...(operator ? { platformOperator: true as const } : {}),
          }
        : null;

    const locale = await import("../i18n/languages-db.js")
      .then(async ({ getActiveLocaleCodes, getDefaultLocale }) =>
        pluginRequestLocale(req, await getActiveLocaleCodes(), await getDefaultLocale()),
      )
      .catch(() => undefined);

    /** The beacon guard core routes used: this site, or an origin the CORS allow-list vouches for. */
    const origin = req.get("origin");
    let trustedOrigin: boolean | undefined;
    if (origin) {
      const { isAllowedFormOrigin } = await import("../static-export/cors.js");
      const self = `${req.protocol}://${req.get("host") ?? ""}`.toLowerCase();
      trustedOrigin = origin.toLowerCase() === self || isAllowedFormOrigin(origin);
    }

    const accountUrl = frontendAccountUrl();
    const visitorIp = await pluginClientIp(req);
    const request: PluginHttpRequest = {
      method,
      ...(visitorIp ? { clientIp: visitorIp } : {}),
      ...(accountUrl ? { frontend: { accountUrl } } : {}),
      ...(locale ? { locale } : {}),
      ...(trustedOrigin !== undefined ? { trustedOrigin } : {}),
      path: req.path,
      query,
      params,
      body: req.body,
      ...(match.rawBody === true && (req as { rawBody?: string }).rawBody !== undefined
        ? { rawBody: (req as { rawBody?: string }).rawBody }
        : {}),
      headers,
      session,
      /** Only the person's own session: a key never carries a confirmed password. */
      ...(cookieSession && keyed.kind !== "ok" && passwordConfirmed(cookieSession, req.headers[PASSWORD_CONFIRMATION_HEADER]) ? { passwordConfirmed: true as const } : {}),
      ...(network && requestContext ? { site: { siteId: requestContext.siteId, tenantId: requestContext.tenantId, rootSite: requestContext.rootSite === true } } : {}),
    };
    /** A network route's handler works with the main site's storage. */
    const { runAsMainSite } = await import("./plugin-call-site.js");
    const invoke = () => (network ? runAsMainSite(async () => match.handler(request)) : match.handler(request));
    // A key request is delegated work: platform operations the handler tries are refused.
    const result = keyed.kind === "ok"
      ? await runAsDelegate({ kind: "api-key", client: keyed.client }, invoke)
      : await invoke();

    const redirect = safePluginRedirect(result.redirect);
    if (redirect) {
      const code = result.status ?? 303;
      const status = code >= 300 && code < 400 ? code : 303;
      res.setHeader("Cache-Control", "private, no-store");
      res.redirect(status, redirect);
      return;
    }

    const pageSlug = safePluginPageSlug(result.renderPage);
    if (pageSlug) {
      const { renderPluginThemedPage } = await import("../../routes/public/public-site.js");
      const rendered = await renderPluginThemedPage(req, res, pageSlug);
      if (!rendered && !res.headersSent) {
        const { sendPublicNotFound } = await import("../../routes/public/public-site.js");
        await sendPublicNotFound(req, res);
      }
      return;
    }

    if (result.page !== undefined) {
      const page = safePluginBlocksPage(result.page);
      const { renderPluginBlocksPage, sendPublicNotFound } = await import("../../routes/public/public-site.js");
      if (page) await renderPluginBlocksPage(req, res, matched.route.pluginId, page);
      else if (!res.headersSent) await sendPublicNotFound(req, res);
      return;
    }

    if (result.externalRedirect !== undefined) {
      const target = safePluginExternalRedirect(result.externalRedirect);
      if (target) {
        const code = result.status ?? 302;
        res.setHeader("Cache-Control", "private, no-store");
        res.redirect([301, 302, 303, 307, 308].includes(code) ? code : 302, target);
        return;
      }
      console.warn(`[justflows] plugin "${match.pluginId}" answered with an external redirect the host refuses`);
      res.status(404).json(pluginHttpErrorBody(match.structuredErrors === true, 404, "Not found"));
      return;
    }

    const status = result.status ?? 200;
    res.status(status);
    // A public read that a statically-exported page fetches cross-origin can opt
    // into CORS. The allow-list (site origins + STATIC_EXPORT_ALLOWED_ORIGINS +
    // localhost off-prod) is the host's — plugins cannot set Access-Control-* .
    if (result.cors === true) {
      const { applyFormCors } = await import("../static-export/cors.js");
      applyFormCors(req.get("origin"), (name, value) => res.setHeader(name, value));
    }
    if (result.headers) {
      for (const [key, value] of Object.entries(result.headers)) {
        if (isReservedPluginResponseHeader(key)) {
          console.warn(
            `[justflows] plugin "${match.pluginId}" tried to set the reserved header "${key}"`,
          );
          continue;
        }
        res.setHeader(key, value);
      }
    }
    // A plugin cannot override the host’s private account cache policy.
    accountCacheMiddleware(req, res, () => undefined);
    if (result.type) res.type(result.type);

    if (result.file && typeof result.file.key === "string") {
      const { sendPrivateFile } = await import("../files/private-file-response.js");
      const file = result.file;
      if (network) await runAsMainSite(() => sendPrivateFile(req, res, match.pluginId, file));
      else await sendPrivateFile(req, res, match.pluginId, file);
      return;
    }

    if (Buffer.isBuffer(result.body) || typeof result.body === "string") {
      res.send(result.body);
    } else if (result.body !== undefined) {
      res.json(result.body);
    } else {
      res.end();
    }

    // A route that mutated something public pages reflect (a setting injected
    // via `html.head`, a block's stored config) can ask for site-wide cache
    // revalidation — which is also what wakes the static-export auto-rebuild.
    // Fire-and-forget after the response so it never adds request latency.
    if ((result.revalidate === true || result.revalidate === "network") && method !== "GET" && status < 400) {
      const network =
        result.revalidate === "network" &&
        loader.getPlugin(match.pluginId)?.manifest.permissions.includes("platform:network") === true &&
        isInstallationRootRequest();
      void revalidateAfterPluginWrite(network ? "network" : session?.siteId)
        .catch(() => {
          // revalidation is best-effort; a failure must not surface to the plugin
        });
    }
  } catch (err) {
    const routeLabel = `${match.pluginId}${req.path}`.replace(/\r/g, "").replace(/\n/g, "");
    const diagnostic = recordDiagnosticError(`plugin:${match.pluginId} route ${req.path}`, err);
    console.error("[justflows] plugin route failed: %s", JSON.stringify(routeLabel), err);
    if (!res.headersSent)
      res.status(500).json(pluginHttpErrorBody(match.structuredErrors, 500, "Internal server error", diagnostic.requestId));
  }
}
