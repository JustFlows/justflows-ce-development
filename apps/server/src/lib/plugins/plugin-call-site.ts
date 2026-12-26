// SPDX-License-Identifier: MIT

import type { PluginHttpResponse } from "@justflows/sdk";
import { getControlDb, getDb, runWithDatabase } from "../database/db.js";
import { getTenantContext, runWithTenant, type TenantRequestContext } from "../tenancy/context.js";
import { installationRootSiteId } from "../tenancy/registry.js";
import { pluginsTurnedOff } from "../tenancy/site-features.js";
import { runWithSiteDatabase, SiteDatabaseUnavailableError } from "../tenancy/provision.js";
import { auditLog } from "../security/audit-log.js";
import { currentDelegate } from "../security/delegated-call.js";
import type { PluginCallingSite, PluginSiteCall } from "@justflows/plugin-api";

/** A plugin call may read another site only when both belong to the active workspace. */
export function siblingCallAllowed(
  currentTenantId: string,
  site: { tenantId: string; status: string; tenantStatus: string } | null,
): boolean {
  return (
    currentTenantId.length > 0 &&
    site !== null &&
    site.tenantId === currentTenantId &&
    site.status === "active" &&
    site.tenantStatus === "active"
  );
}

/**
 * From the installation's main site, a plugin call may also reach a site of
 * another workspace (#164): only a person's request or the plugin's own work,
 * never an AI agent or API key, and only a site and workspace that are active.
 */
export function crossWorkspaceCallAllowed(
  current: { siteId: string },
  rootId: string | null,
  delegated: boolean,
  site: { status: string; tenantStatus: string } | null,
): boolean {
  return (
    !delegated &&
    rootId !== null &&
    current.siteId === rootId &&
    site !== null &&
    site.status === "active" &&
    site.tenantStatus === "active"
  );
}

function refused(): PluginHttpResponse {
  return { status: 403, body: { error: { code: "forbidden", message: "That site is not in this workspace." } } };
}

/** The target site needs its own database and that cannot be opened now. */
function siteUnavailable(): PluginHttpResponse {
  return { status: 503, body: { error: { code: "site_unavailable", message: "That site is not available right now." } } };
}

/**
 * Run `fn` with plugin row calls bound to `siteId`. The same site keeps the
 * request as it is. Another site must be active in the same workspace or, when
 * the call starts on the installation's main site, in any active workspace;
 * such a cross-workspace call is written to the main site's audit log.
 */
export async function runPluginCallForSite(
  siteId: string,
  fn: () => Promise<PluginHttpResponse>,
  call?: PluginSiteCall,
): Promise<PluginHttpResponse> {
  const current = getTenantContext();
  if (!current?.tenantId) return refused();
  if (siteId === current.siteId) return fn();

  const control = await getControlDb();
  const rows = await control.query<{
    id: string;
    tenant_id: string;
    status: string;
    tenant_status: string;
    name: string;
    hostname: string | null;
    user_mode: string;
    database_mode: string;
  }>(
    `SELECT s.id, s.tenant_id, s.status, s.name, t.status AS tenant_status, t.user_mode, t.database_mode, d.hostname
     FROM sites s
     JOIN tenants t ON t.id = s.tenant_id
     LEFT JOIN site_domains d ON d.site_id = s.id AND d.is_primary = ?
     WHERE s.id = ?
     LIMIT 1`,
    [true, siteId],
  );
  const row = rows[0];
  const site = row
    ? {
        tenantId: String(row.tenant_id),
        status: String(row.status),
        tenantStatus: String(row.tenant_status),
      }
    : null;
  if (!row || !site) return refused();
  const root = await installationRootSiteId(control).catch(() => null);
  const sibling = siblingCallAllowed(current.tenantId, site);
  if (!sibling) {
    if (!crossWorkspaceCallAllowed(current, root, currentDelegate() !== undefined, site)) return refused();
    await auditLog({
      siteId: current.siteId,
      action: "plugin.cross_workspace_call",
      outcome: "success",
      actorId: null,
      actorRole: "plugin",
      target: siteId,
      detail: call ? `${call.callerId} -> ${call.targetId} ${call.method} ${call.path}`.slice(0, 500) : null,
    });
  }

  const context: TenantRequestContext = {
    tenantId: site.tenantId,
    siteId,
    hostname: row.hostname ? String(row.hostname) : String(row.name),
    ...(row.hostname ? { primaryHostname: String(row.hostname).toLowerCase() } : {}),
    userMode: row.user_mode === "shared" ? "shared" : "isolated",
    databaseMode: row.database_mode === "separate" ? "separate" : "current",
    rootSite: root === null || root === siteId,
    activePluginIds: null,
    /** Keep the dev port, so site links built for the target (`ctx.network.site`) still work on loopback names. */
    ...(current?.devPort ? { devPort: current.devPort } : {}),
  };

  return runWithSiteDatabase(siteId, async () => {
    try {
      const plugins = await (await getDb()).query<{ plugin_id: string }>(
        "SELECT plugin_id FROM plugins WHERE site_id = ? AND status = 'active'",
        [siteId],
      );
      context.activePluginIds = new Set(plugins.map((plugin) => String(plugin.plugin_id)));
      context.disabledPluginIds = await pluginsTurnedOff(siteId).catch(() => new Set<string>());
    } catch {
      context.activePluginIds = null;
    }
    return runWithTenant(context, fn);
  }).catch((err: unknown) => {
    if (err instanceof SiteDatabaseUnavailableError) return siteUnavailable();
    throw err;
  });
}

/**
 * Run a plugin's durable emit as another site (SDK 1.12.0), so that site's
 * webhook endpoints get the event. Only from the installation's main site,
 * and only for a site {@link runPluginCallForSite} would open; a site of
 * another workspace is written to the audit log there. False when refused.
 */
export async function runPluginEmitForSite(
  siteId: string,
  emit: () => Promise<void>,
  call: PluginSiteCall,
): Promise<boolean> {
  const current = getTenantContext();
  const root = await installationRootSiteId(await getControlDb()).catch(() => null);
  if (!current?.siteId || !root || current.siteId !== root) return false;
  const answer = await runPluginCallForSite(siteId, async () => {
    await emit();
    return { status: 204 };
  }, call);
  return answer.status === 204;
}

/**
 * Run a plugin's call to its own route as the installation's main site
 * (`PluginCallRequest.mainSite`), handing the route the calling site as the
 * host knows it (`req.site`), so the main site acts for that workspace only.
 * Refused for AI agents and API keys, and without a request site.
 */
export async function runPluginCallOnMainSite(
  fn: (site: PluginCallingSite) => Promise<PluginHttpResponse>,
  _call: PluginSiteCall,
): Promise<PluginHttpResponse> {
  const current = getTenantContext();
  if (!current?.tenantId || !current.siteId || currentDelegate() !== undefined) {
    return { status: 403, body: { error: { code: "forbidden", message: "This call cannot open the main site." } } };
  }
  const site: PluginCallingSite = { siteId: current.siteId, tenantId: current.tenantId, rootSite: current.rootSite === true };
  return runAsMainSite(() => fn(site));
}

/**
 * Run a `{ network: true }` route's handler as the installation's main site:
 * plugin storage, settings, secrets, and files resolve there, wherever the
 * request arrived. On the main site, or without sites, `fn` runs as it is.
 */
export async function runAsMainSite<T>(fn: () => Promise<T>): Promise<T> {
  const current = getTenantContext();
  const control = await getControlDb();
  const rootId = await installationRootSiteId(control).catch(() => null);
  if (!current || !rootId || current.siteId === rootId) return fn();
  const rows = await control.query<{
    tenant_id: string;
    name: string;
    hostname: string | null;
    user_mode: string;
    database_mode: string;
  }>(
    `SELECT s.tenant_id, s.name, t.user_mode, t.database_mode, d.hostname
     FROM sites s
     JOIN tenants t ON t.id = s.tenant_id
     LEFT JOIN site_domains d ON d.site_id = s.id AND d.is_primary = ?
     WHERE s.id = ?
     LIMIT 1`,
    [true, rootId],
  );
  const row = rows[0];
  if (!row) throw new Error("The main site could not be loaded.");
  const context: TenantRequestContext = {
    tenantId: String(row.tenant_id),
    siteId: rootId,
    hostname: row.hostname ? String(row.hostname) : String(row.name),
    ...(row.hostname ? { primaryHostname: String(row.hostname).toLowerCase() } : {}),
    userMode: row.user_mode === "shared" ? "shared" : "isolated",
    databaseMode: row.database_mode === "separate" ? "separate" : "current",
    rootSite: true,
    activePluginIds: current.networkPluginIds ?? null,
    ...(current.networkPluginIds ? { networkPluginIds: current.networkPluginIds } : {}),
    ...(current.devPort ? { devPort: current.devPort } : {}),
  };
  /**
   * Start from the installation's database: the calling site may have its
   * own, and `runWithSiteDatabase` keeps the current scope when the main
   * site has no separate database.
   */
  return runWithDatabase(control, () => runWithSiteDatabase(rootId, () => runWithTenant(context, fn)));
}
