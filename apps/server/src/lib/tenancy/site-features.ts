// SPDX-License-Identifier: MIT

import { PLUGIN_ID_RE, pluginAdminBasePath } from "@justflows/sdk";
import type { RequestHandler } from "express";
import { getTenantContext, type TenantRequestContext } from "./context.js";
import { apiFeatures, contentTypeFeature, FEATURES } from "./feature-registry.js";
import { enforceQuota, flagsTurnedOff, listMeterDefinitions, quotaLimitMap, type QuotaMeterDefinition } from "./quotas.js";

/** A site feature. Off (stored 0) hides the admin paths and blocks the feature. Absent stays on. */
export interface SiteFeature {
  key: string;
  paths: readonly string[];
}

/** The switches with their admin screens, from the feature registry (#408). */
export const SITE_FEATURES: readonly SiteFeature[] = FEATURES.map((feature) => ({ key: feature.key, paths: feature.adminPaths }));


/** Plan switch for a website's own private-file storage; off hides Settings → Storage there. */
export const OWN_STORAGE_FEATURE = "feature.ownStorage";
export const STORAGE_ADMIN_PATH = "/admin/settings/storage";

async function isRootSite(siteId: string): Promise<boolean> {
  const { installationRootSiteId } = await import("./registry.js");
  const rootId = await installationRootSiteId().catch(() => null);
  return !rootId || rootId === siteId;
}

/**
 * The site's feature switches that are off, by the effective limit (after the
 * `quota.effectiveLimit` filter), the same answer the API checks give (#408).
 */
export async function featuresTurnedOff(siteId: string): Promise<Set<string>> {
  return flagsTurnedOff(siteId, FEATURES.map((feature) => feature.key));
}

/** Fields of the General settings save that a switched-off section keeps unchanged. */
export async function settingsFieldsTurnedOff(siteId: string): Promise<Set<string>> {
  const covering = FEATURES.filter((feature) => feature.settingsFields?.length);
  if (!covering.length) return new Set();
  const off = await flagsTurnedOff(siteId, covering.map((feature) => feature.key));
  return new Set(covering.filter((feature) => off.has(feature.key)).flatMap((feature) => feature.settingsFields!));
}

/**
 * The `403` `feature_disabled` answer when an error page change touches settings a switched-off
 * section covers, such as maintenance mode under Site visibility; null when it may go ahead.
 */
export async function errorPageChangeBlock(siteId: string, patch: object): Promise<Awaited<ReturnType<typeof enforceQuota>>> {
  const keys = Object.keys(patch);
  const covering = FEATURES.filter((feature) => feature.errorPageKeys?.some((key) => keys.includes(key)));
  for (const feature of covering) {
    const block = await enforceQuota(feature.key, siteId, 0);
    if (block) return block;
  }
  return null;
}

/**
 * Content types whose switch is off for the site (#408): their entries leave
 * the content list and the type pickers, and writes to them are refused.
 */
export async function contentTypesTurnedOff(siteId: string): Promise<Set<string>> {
  const { listContentTypes } = await import("../content/content-types-db.js");
  const slugs = (await listContentTypes(siteId)).map((type) => type.slug);
  const off = await flagsTurnedOff(siteId, slugs.map(contentTypeFeature));
  return new Set(slugs.filter((slug) => off.has(contentTypeFeature(slug))));
}

/** Admin paths hidden because this website turned the feature off. */
export async function disabledAdminPaths(siteId: string): Promise<string[]> {
  const limits = await quotaLimitMap("site", siteId);
  const off = await featuresTurnedOff(siteId);
  const paths = SITE_FEATURES.filter((feature) => off.has(feature.key)).flatMap((feature) => [...feature.paths]);
  paths.push(...pluginPathsFromLimits(limits));
  // Storage is the platform's own connection on the root site, so only other sites lose the page.
  if (limits.get(OWN_STORAGE_FEATURE) === 0 && !(await isRootSite(siteId))) paths.push(STORAGE_ADMIN_PATH);
  const { cachedDomainSettings } = await import("../domains/domain-settings.js");
  if (!(await cachedDomainSettings()).enabled) paths.push("/admin/settings/domains");
  return paths;
}

/** Feature keys that are off, so in-page controls can be removed. */
export async function disabledFeatureKeys(siteId: string): Promise<string[]> {
  const [off, types] = await Promise.all([featuresTurnedOff(siteId), contentTypesTurnedOff(siteId)]);
  const keys = SITE_FEATURES.filter((feature) => off.has(feature.key)).map((feature) => feature.key);
  /** Pages and Posts are already among the fixed switches. */
  for (const slug of types) if (!keys.includes(contentTypeFeature(slug))) keys.push(contentTypeFeature(slug));
  return keys;
}

/** Suffix of a plugin's own site switch, such as `justflows.example.enabled`. */
const PLUGIN_FEATURE_SUFFIX = ".enabled";

function pluginPathsFromLimits(limits: Map<string, number>): string[] {
  const paths: string[] = [];
  /** A plugin's `<plugin id>.enabled` switch stored as off hides that plugin's admin pages. */
  for (const [key, value] of limits) {
    if (value !== 0 || !key.endsWith(PLUGIN_FEATURE_SUFFIX)) continue;
    const pluginId = key.slice(0, -PLUGIN_FEATURE_SUFFIX.length);
    if (PLUGIN_ID_RE.test(pluginId)) paths.push(pluginAdminBasePath(pluginId));
  }
  return paths;
}

/**
 * Plugin ids whose `<plugin id>.enabled` switch is stored off.
 * A missing value stays on, including a flag declared `whenUnset: "off"`, matching route checks.
 */
export function pluginIdsTurnedOff(
  limits: ReadonlyMap<string, number>,
  meters: readonly Pick<QuotaMeterDefinition, "key" | "unit" | "whenUnset">[],
): ReadonlySet<string> {
  const off = new Set<string>();
  for (const meter of meters) {
    if (meter.unit !== "flag" || !meter.key.endsWith(PLUGIN_FEATURE_SUFFIX) || !limits.has(meter.key)) continue;
    const pluginId = meter.key.slice(0, -PLUGIN_FEATURE_SUFFIX.length);
    if (!PLUGIN_ID_RE.test(pluginId)) continue;
    const stored = limits.get(meter.key) ?? 0;
    const disabled = meter.whenUnset === "off" ? stored <= 0 : stored === 0;
    if (disabled) off.add(pluginId);
  }
  return off;
}

/**
 * Plugins off on this website: stored off by their `<plugin id>.enabled`
 * switch, or held for the site's workspace (`workspace_plugin_holds`). Site
 * hooks, per-site jobs, agent tools, and inbound mail all read this one set.
 */
export async function pluginsTurnedOff(siteId: string): Promise<ReadonlySet<string>> {
  const { heldPluginsForSite } = await import("./plugin-holds.js");
  const held = await heldPluginsForSite(siteId);
  const meters = listMeterDefinitions("site");
  if (!meters.some((meter) => meter.unit === "flag" && meter.key.endsWith(PLUGIN_FEATURE_SUFFIX))) return new Set(held.keys());
  const off = new Set(pluginIdsTurnedOff(await quotaLimitMap("site", siteId), meters));
  for (const pluginId of held.keys()) off.add(pluginId);
  return off;
}

/**
 * Whether this plugin's hook may run for the request.
 * A site switch stored off skips site handlers. A network handler from the main site still runs.
 * No allowlist means nothing is skipped, the same as before the switch was loaded.
 */
export function allowPluginHook(
  pluginId: string,
  siteId: string,
  scope: "site" | "network",
  current: Pick<TenantRequestContext, "siteId" | "activePluginIds" | "networkPluginIds" | "disabledPluginIds"> | undefined,
): boolean {
  if (!current || current.siteId !== siteId || current.activePluginIds === null) return true;
  if (scope !== "network" && current.disabledPluginIds?.has(pluginId)) return false;
  if (current.activePluginIds.has(pluginId)) return true;
  return scope === "network" && current.networkPluginIds?.has(pluginId) === true;
}

/** True when the feature is allowed. No site, or no stored 0, means allowed. */
export async function siteFeatureEnabled(key: string, siteId?: string | null): Promise<boolean> {
  const id = siteId || getTenantContext()?.siteId;
  if (!id) return true;
  const block = await enforceQuota(key, id, 0);
  return block === null;
}

/** Block a route when the current website has this feature turned off. */
export function requireSiteFeature(key: string): RequestHandler {
  return (req, res, next) => {
    const siteId = req.session?.siteId || getTenantContext()?.siteId;
    if (!siteId) {
      next();
      return;
    }
    void enforceQuota(key, siteId, 0)
      .then((block) => {
        if (!block) {
          next();
          return;
        }
        res.status(block.status).json({ error: block.error, code: block.code, meter: block.meter });
      })
      .catch(next);
  };
}

/**
 * One guard for the whole admin API (#408): a request a switched-off feature
 * covers (`api` in the feature registry) gets `403` `feature_disabled`.
 * Every switch that covers the request must be on: changing a menu needs
 * both Design and Menus. Mounted on `/api`, so `req.path` is relative to it.
 */
export const apiFeatureGate: RequestHandler = (req, res, next) => {
  const keys = apiFeatures(req.method, req.path);
  const step = (index: number): void => {
    if (index >= keys.length) {
      next();
      return;
    }
    requireSiteFeature(keys[index]!)(req, res, (error?: unknown) => (error ? next(error) : step(index + 1)));
  };
  step(0);
};
