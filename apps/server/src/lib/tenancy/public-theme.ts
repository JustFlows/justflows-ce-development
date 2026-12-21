// SPDX-License-Identifier: MIT

import type { Request, RequestHandler, Response } from "express";
import { flagsTurnedOff } from "./quotas.js";

/**
 * The public website switch (#408). Off, the site's themed pages answer 404
 * to visitors, while routes plugins register (a storefront, product pages)
 * keep working. Useful when a headless frontend shows the site instead.
 */
export const PUBLIC_THEME_FEATURE = "feature.publicTheme";

/** Visitors hit this on every page, so the answer is kept for a few seconds. */
const TTL_MS = 10_000;
const cache = new Map<string, { off: boolean; expires: number }>();

/** Whether the site's themed pages are switched off. A read failure counts as on, as the other site gates do. */
export async function publicThemeOff(siteId: string): Promise<boolean> {
  const hit = cache.get(siteId);
  if (hit && hit.expires > Date.now()) return hit.off;
  let off = false;
  try {
    off = (await flagsTurnedOff(siteId, [PUBLIC_THEME_FEATURE])).has(PUBLIC_THEME_FEATURE);
  } catch {
    return false;
  }
  if (!cache.has(siteId) && cache.size >= 1000) cache.delete(cache.keys().next().value!);
  cache.set(siteId, { off, expires: Date.now() + TTL_MS });
  return off;
}

/** Whether the current request's site has its themed pages switched off. */
export async function currentPublicThemeOff(): Promise<boolean> {
  const { getSiteId } = await import("../settings/site-settings.js");
  const siteId = await getSiteId().catch(() => null);
  return siteId ? publicThemeOff(siteId) : false;
}

/**
 * After the site's limits or feature holds change: read the switch again and,
 * when it flipped, drop the site's pages at the CDN so visitors see the change
 * at once. Never throws.
 */
export async function refreshPublicTheme(siteId: string): Promise<void> {
  const before = cache.get(siteId)?.off;
  cache.delete(siteId);
  try {
    const now = await publicThemeOff(siteId);
    if (before === now) return;
    const { purgeCdnCache } = await import("../cdn/cdn-purge.js");
    await purgeCdnCache({ siteId });
  } catch {
    /** The CDN purge logs its own failures; pages expire there on their own. */
  }
}

/** Paths a switched-off public website still answers: they are not pages. */
const ALWAYS_OPEN = new Set(["/favicon.ico", "/robots.txt"]);

/**
 * The public router's gate: with the switch off, visitors get the 404 page,
 * uncached, for every themed page. `canView` lets staff who may browse an
 * unpublished site through, so the builder preview keeps working.
 */
export function publicThemeGate(deps: {
  canView: (req: Request, res: Response) => Promise<boolean>;
  notFound: (req: Request, res: Response) => Promise<void>;
}): RequestHandler {
  return (req, res, next) => {
    if ((req.method !== "GET" && req.method !== "HEAD") || ALWAYS_OPEN.has(req.path)) {
      next();
      return;
    }
    void (async () => {
      if (!(await currentPublicThemeOff()) || (await deps.canView(req, res))) {
        next();
        return;
      }
      res.locals.jfContentCacheBypass = true;
      res.setHeader("Cache-Control", "private, no-store");
      res.setHeader("CDN-Cache-Control", "no-store");
      res.setHeader("X-Robots-Tag", "noindex");
      await deps.notFound(req, res);
    })().catch(next);
  };
}

/** Tests only. */
export function clearPublicThemeCache(): void {
  cache.clear();
}
