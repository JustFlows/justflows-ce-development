// SPDX-License-Identifier: MIT
import type { NextFunction, Request, Response } from "express";

/**
 * Paths that are never a site's public pages: the APIs, plugin and theme assets, the admin
 * (its moved path is checked separately), and `/.well-known` (certificates, security.txt).
 */
const NEVER_PUBLIC_PAGE = /^\/(?:api|ext|admin|\.well-known)(?:\/|$)|^\/jf-plugins\.|^\/theme[.-]/;

/**
 * The address a plugin's `site.publicRedirect` filter returned, when it is one the host sends a
 * visitor to: absolute http(s), without credentials. Anything else is ignored.
 */
export function publicRedirectTarget(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 2000) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    if (url.username || url.password) return null;
    return url.href;
  } catch {
    return null;
  }
}

/**
 * Send a site's visitors elsewhere when a plugin says so (#419). Runs before the PWA, sitemap and
 * public routes. Plugins answer through the `site.publicRedirect` filter, usually registered as
 * `{ network: true }` by a plugin on the main site, with the site the host resolved for this
 * request. Only GET and HEAD of public pages; previews and signed-in administrators and editors
 * still see the site. Nothing listening costs one lookup.
 */
export async function publicRedirect(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    if ((req.method !== "GET" && req.method !== "HEAD") || req.query.preview !== undefined || NEVER_PUBLIC_PAGE.test(req.path)) {
      next();
      return;
    }
    const { getRuntimeHooks } = await import("../lib/plugins/plugin-runtime.js");
    const hooks = getRuntimeHooks();
    if (!hooks.has("site.publicRedirect")) {
      next();
      return;
    }
    const { getTenantContext } = await import("../lib/tenancy/context.js");
    const site = getTenantContext();
    if (!site?.siteId) {
      next();
      return;
    }
    const { getAdminPathConfig } = await import("../lib/admin/admin-path.js");
    const adminPath = (await getAdminPathConfig()).path;
    if (req.path === adminPath || req.path.startsWith(`${adminPath}/`)) {
      next();
      return;
    }
    const value: unknown = await hooks.applyFilter("site.publicRedirect", null, {
      siteId: site.siteId,
      tenantId: site.tenantId,
      rootSite: site.rootSite === true,
      path: req.path,
    });
    const target = publicRedirectTarget(value);
    if (!target) {
      next();
      return;
    }
    const { canViewUnpublishedSite } = await import("../lib/settings/site-visibility.js");
    if (await canViewUnpublishedSite(req, res)) {
      next();
      return;
    }
    res.setHeader("Cache-Control", "public, max-age=300");
    /**
     * codeql[js/server-side-unvalidated-url-redirection]: the address comes from a plugin's
     * filter, never from the request, and `publicRedirectTarget` allows only absolute http(s)
     * without credentials.
     */
    res.redirect(301, target);
  } catch (err) {
    next(err);
  }
}
