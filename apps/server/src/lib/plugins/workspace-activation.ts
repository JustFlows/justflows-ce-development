// SPDX-License-Identifier: MIT

import { PLUGIN_ID_RE, type PluginAvailableToWorkspaces, type PluginWorkspaceActivation } from "@justflows/sdk";
import { getControlDb } from "../database/db.js";
import { installationRootSiteId } from "../tenancy/registry.js";

/**
 * A platform plugin activating another plugin on the sites of a workspace (`ctx.holds.activateIn`),
 * such as a marketplace giving every merchant workspace its Shop. It goes through the same steps as
 * a workspace administrator's activation, run as that site: the plugin must be offered to other
 * sites by the main site, then the site's plugin quota, the plugin's own switch, workspace holds and
 * requirements all apply. Nothing here knows about any particular plugin.
 */

const SITE_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const WORKSPACE_ID_RE = /^[A-Za-z0-9-]{1,64}$/;
/** Sites of one workspace handled in one call. */
const MAX_SITES = 200;
const MAX_EXCEPT = 500;

export class WorkspaceActivationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkspaceActivationError";
  }
}

/** The plugins the main site offers to other sites, by manifest name. Never `exceptPluginId`. */
export async function pluginsAvailableToWorkspaces(exceptPluginId: string): Promise<PluginAvailableToWorkspaces[]> {
  const rootId = await installationRootSiteId().catch(() => null);
  if (!rootId) return [];
  const { listPlugins } = await import("./plugins-db.js");
  const { isPluginOfferedToOtherSites } = await import("./plugin-multisite.js");
  const out: PluginAvailableToWorkspaces[] = [];
  for (const plugin of await listPlugins(rootId)) {
    if (plugin.id === exceptPluginId) continue;
    if (!(await isPluginOfferedToOtherSites(plugin.id, rootId))) continue;
    out.push({ pluginId: plugin.id, name: plugin.name, version: plugin.version });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** The reason an activation answer gave, as plain text for the calling plugin. */
function reasonOf(body: unknown, fallback: string): string {
  const error = body && typeof body === "object" ? (body as { error?: unknown }).error : undefined;
  const text = typeof error === "string" ? error : error && typeof error === "object" && typeof (error as { message?: unknown }).message === "string" ? (error as { message: string }).message : fallback;
  return text.slice(0, 300);
}

/**
 * Activate `targetPluginId` on every active site of `tenantId` where it is not active, sites in
 * `exceptSiteIds` left out. Refused sites are reported, not thrown; a bad input or the main site's
 * workspace throws.
 */
export async function activatePluginInWorkspace(
  input: { tenantId: string; pluginId: string; exceptSiteIds?: readonly string[] },
  callerPluginId: string,
): Promise<PluginWorkspaceActivation> {
  const tenantId = String(input.tenantId ?? "");
  const targetPluginId = String(input.pluginId ?? "");
  if (!WORKSPACE_ID_RE.test(tenantId)) throw new WorkspaceActivationError("That workspace id is not valid.");
  if (!PLUGIN_ID_RE.test(targetPluginId)) throw new WorkspaceActivationError("That plugin id is not valid.");
  if (targetPluginId === callerPluginId) throw new WorkspaceActivationError("A plugin cannot activate itself in other workspaces.");
  const except = new Set((Array.isArray(input.exceptSiteIds) ? input.exceptSiteIds : []).slice(0, MAX_EXCEPT).map(String));

  const control = await getControlDb();
  const rootId = await installationRootSiteId(control).catch(() => null);
  if (!rootId) throw new WorkspaceActivationError("Activating plugins in workspaces needs multisite.");
  const rootTenant = (await control.query<{ tenant_id: string }>("SELECT tenant_id FROM sites WHERE id = ? LIMIT 1", [rootId]))[0];
  if (rootTenant && String(rootTenant.tenant_id) === tenantId) throw new WorkspaceActivationError("The main site's workspace manages its own plugins.");

  const sites = await control.query<{ id: string }>(
    `SELECT s.id FROM sites s JOIN tenants t ON t.id = s.tenant_id
     WHERE s.tenant_id = ? AND s.status = 'active' AND t.status = 'active'
     ORDER BY s.id LIMIT ${String(MAX_SITES)}`,
    [tenantId],
  );
  const result: PluginWorkspaceActivation = { activated: [], alreadyActive: [], refused: [] };
  const { runPluginCallForSite } = await import("./plugin-call-site.js");
  const { prepareSubsitedActivation } = await import("./plugin-multisite.js");
  const { getPlugin } = await import("./plugins-db.js");
  const { activatePluginAdmin } = await import("./plugins-admin.js");

  for (const site of sites) {
    const siteId = String(site.id);
    if (!SITE_ID_RE.test(siteId) || siteId === rootId || except.has(siteId)) continue;
    try {
      /** Run as that site: its database, its tenant context, so the plugin's `activate()` sees the site. */
      const answer = await runPluginCallForSite(siteId, async () => {
        if ((await getPlugin(siteId, targetPluginId))?.status === "active") return { status: 200, body: { already: true } };
        const ready = await prepareSubsitedActivation(siteId, targetPluginId);
        if (!ready.ok) return { status: 403, body: { error: ready.error } };
        const done = await activatePluginAdmin(targetPluginId, { siteId, userId: null, role: "plugin", via: callerPluginId });
        return { status: done.status, body: (done.body ?? {}) as Record<string, unknown> };
      }, { callerId: callerPluginId, targetId: targetPluginId, method: "POST", path: "activate" });
      const status = answer.status ?? 200;
      const body = answer.body as { already?: boolean } | undefined;
      if (status === 200 && body?.already) result.alreadyActive.push(siteId);
      else if (status === 200) result.activated.push(siteId);
      else result.refused.push({ siteId, reason: reasonOf(answer.body, "The site refused the activation.") });
    } catch (error) {
      result.refused.push({ siteId, reason: (error instanceof Error ? error.message : String(error)).slice(0, 300) });
    }
  }
  return result;
}
