// SPDX-License-Identifier: MIT

import { activatePlugin, deactivatePlugin, getPlugin, markPluginError, pluginToDto, syncBundledPlugins } from "./plugins-db.js";
import { auditLog } from "../security/audit-log.js";

/**
 * Shared plugin activation / deactivation behind both `routes/plugins.ts`
 * (cookie auth) and the federated management API. Runtime activation runs
 * first so a plugin whose `activate()` throws is reported as a real failure
 * rather than left half-registered.
 */

export interface PluginAdminActor {
  siteId: string;
  /** Null when a platform plugin activates it (`via`), not a person. */
  userId: string | null;
  role: string;
  /** The plugin that asked, for `ctx.holds.activateIn`; written to the audit row. */
  via?: string;
  ip?: string | null;
  userAgent?: string | null;
}

export interface PluginAdminResult {
  status: number;
  body: unknown;
}

export async function activatePluginAdmin(
  pluginId: string,
  actor: PluginAdminActor,
): Promise<PluginAdminResult> {
  const { enforceQuota, listMeterDefinitions } = await import("../tenancy/quotas.js");
  const featureKey = `${pluginId}.enabled`;
  const hasFeatureSwitch = listMeterDefinitions("site").some(
    (meter) => meter.key === featureKey && meter.unit === "flag",
  );
  const feature = hasFeatureSwitch ? await enforceQuota(featureKey, actor.siteId, 0) : null;
  if (feature) {
    return {
      status: feature.status,
      body: { error: feature.error, code: feature.code, meter: feature.meter },
    };
  }
  /** A workspace hold refuses activation and tells the admin where the owner resolves it. */
  const { pluginHoldForSite, heldResponseBody } = await import("../tenancy/plugin-holds.js");
  const hold = await pluginHoldForSite(actor.siteId, pluginId);
  if (hold) return { status: 403, body: heldResponseBody(hold) };
  /**
   * A new site gets its bundled plugin rows when its plugin list is first read. An API or MCP
   * call can come before that: activating then updated no row and still answered ok, leaving
   * the plugin off. Bring the rows in first, and refuse a plugin this site does not have.
   */
  let existing = await getPlugin(actor.siteId, pluginId);
  if (!existing) {
    await syncBundledPlugins(actor.siteId);
    existing = await getPlugin(actor.siteId, pluginId);
    if (!existing) return { status: 404, body: { error: "Plugin not found" } };
  }
  if (existing.status !== "active") {
    const quota = await enforceQuota("plugins", actor.siteId, 1);
    if (quota) return { status: quota.status, body: { error: quota.error, code: quota.code, meter: quota.meter } };
  }
  const { runtimeActivatePlugin } = await import("./plugin-runtime.js");
  try {
    await runtimeActivatePlugin(actor.siteId, pluginId);
  } catch (err) {
    await markPluginError(actor.siteId, pluginId).catch(() => {});
    const message = err instanceof Error ? err.message : String(err);
    return { status: 502, body: { error: `Activation failed: ${message}` } };
  }
  await activatePlugin(actor.siteId, pluginId);
  void auditLog({
    siteId: actor.siteId,
    action: "plugin.activated",
    actorId: actor.userId,
    actorRole: actor.role,
    ip: actor.ip ?? null,
    userAgent: actor.userAgent ?? null,
    target: pluginId,
    ...(actor.via ? { detail: `activated by plugin ${actor.via}` } : {}),
  });
  const { revalidateOnUpdate } = await import("../cache/cache-revalidate.js");
  await revalidateOnUpdate("plugin");
  const { clearPluginAdminAppCache } = await import("./plugin-admin-app.js");
  const { clearPluginAssetsCache } = await import("./plugin-assets.js");
  clearPluginAdminAppCache();
  clearPluginAssetsCache();
  const row = await getPlugin(actor.siteId, pluginId);
  const setupPath = row ? pluginToDto(row).setupPath : undefined;
  return { status: 200, body: { ok: true, ...(setupPath ? { setupPath } : {}) } };
}

/**
 * Another site cannot uninstall a plugin. When its delete-on-uninstall
 * settings are on, turning the plugin off here removes that site's rows and
 * owned CMS types. Tables stay for every other site.
 */
async function purgeSubsitedPluginData(
  siteId: string,
  pluginId: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const {
    shouldPurgePluginData,
    shouldPurgePluginContent,
    purgePluginContent,
    purgePluginStorage,
  } = await import("./plugin-purge.js");
  const row = await getPlugin(siteId, pluginId);
  const declared = row ? pluginToDto(row) : undefined;
  const shouldPurge = await shouldPurgePluginData(siteId, pluginId, declared);
  const shouldPurgeContent = await shouldPurgePluginContent(siteId, pluginId, declared);
  if (!shouldPurge && !shouldPurgeContent) return { ok: true };

  const { runtimeDeletePluginData } = await import("./plugin-runtime.js");
  let hookError: string | undefined;
  try {
    await runtimeDeletePluginData(siteId, pluginId);
  } catch (err) {
    const { sanitizeProbeError } = await import("../database/db-probe.js");
    hookError = sanitizeProbeError(err);
  }

  if (shouldPurgeContent) {
    const purgedContent = await purgePluginContent(siteId, pluginId, row?.manifest);
    if (!purgedContent.ok) {
      return {
        ok: false,
        error: purgedContent.error ?? hookError ?? "Plugin pages and posts could not be deleted",
      };
    }
  }

  if (shouldPurge) {
    const purged = await purgePluginStorage(siteId, pluginId);
    if (!purged.ok) {
      return { ok: false, error: purged.error ?? hookError ?? "Plugin data could not be deleted" };
    }
  }

  return { ok: true };
}

/**
 * Delete a sub-site's data for a plugin it just turned off, in the
 * background. Skipped when the plugin was turned on again in the meantime.
 * A failure is logged; the plugin stays off.
 */
async function purgeAfterDeactivate(siteId: string, pluginId: string): Promise<void> {
  try {
    const row = await getPlugin(siteId, pluginId);
    if (row?.status === "active") return;
    const purged = await purgeSubsitedPluginData(siteId, pluginId);
    if (!purged.ok) console.error("[justflows] plugin data purge failed:", JSON.stringify({ pluginId, error: purged.error.replace(/[\r\n]/g, " ") }));
  } catch (err) {
    console.error("[justflows] plugin data purge failed:", JSON.stringify({ pluginId, error: err instanceof Error ? err.message.replace(/[\r\n]/g, " ") : "failed" }));
  }
}

export async function deactivatePluginAdmin(
  pluginId: string,
  actor: PluginAdminActor,
): Promise<PluginAdminResult> {
  /** An active plugin on this site that `requires` this one would keep running without it. */
  const { pluginDependentsError } = await import("./plugin-requirements.js");
  const dependents = await pluginDependentsError(actor.siteId, pluginId, "deactivate");
  if (dependents) return { status: 409, body: { error: dependents } };
  const { runtimeDeactivatePlugin } = await import("./plugin-runtime.js");
  const { isInstallationRootSite } = await import("../tenancy/registry.js");
  const { otherSitesHaveActivePlugin } = await import("./plugin-multisite.js");
  const root = await isInstallationRootSite(actor.siteId);
  // The loaded module is shared by every site. Another site turning the plugin
  // off only changes its own row. Unload it when the main site turns it off
  // and no other site still has it on.
  if (root) {
    const others = await otherSitesHaveActivePlugin(pluginId, actor.siteId);
    if (!others) await runtimeDeactivatePlugin(actor.siteId, pluginId);
    await deactivatePlugin(actor.siteId, pluginId);
  } else {
    /**
     * A sub-site can always turn a plugin off, held or not: the row goes
     * inactive first, and deleting the site's data for it never blocks or
     * delays that. A large purge used to outlast the proxy timeout, or fail,
     * and leave the owner with an error.
     */
    await deactivatePlugin(actor.siteId, pluginId);
    void purgeAfterDeactivate(actor.siteId, pluginId);
  }
  // Sub-site deactivation does not fire plugin.deactivated (the module stays
  // loaded for the main site), so clear admin memos here every time.
  const { clearPluginAdminAppCache } = await import("./plugin-admin-app.js");
  const { clearPluginAssetsCache } = await import("./plugin-assets.js");
  clearPluginAdminAppCache();
  clearPluginAssetsCache();
  void auditLog({
    siteId: actor.siteId,
    action: "plugin.deactivated",
    actorId: actor.userId,
    actorRole: actor.role,
    ip: actor.ip ?? null,
    userAgent: actor.userAgent ?? null,
    target: pluginId,
  });
  const { revalidateOnUpdate } = await import("../cache/cache-revalidate.js");
  await revalidateOnUpdate("plugin");
  return { status: 200, body: { ok: true } };
}
