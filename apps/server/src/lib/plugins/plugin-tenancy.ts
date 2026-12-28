// SPDX-License-Identifier: MIT

import type {
  PluginAddSiteInput,
  PluginCreateWorkspaceInput,
  PluginPermission,
  PluginTenancyApi,
  PluginTenancyResult,
  PluginWorkspace,
  PluginWorkspaceContext,
  PluginWorkspaceSite,
} from "@justflows/sdk";
import { getControlDb } from "../database/db.js";
import { refuseDelegated } from "../security/delegated-call.js";
import { getSiteId } from "../settings/site-settings.js";
import { installationRootSiteId } from "../tenancy/registry.js";
import { multisiteEnabled } from "../tenancy/multisite.js";
import { getTenantContext } from "../tenancy/context.js";
import { restrictionForWorkspace } from "../tenancy/restrictions.js";
import {
  createAdditionalSite,
  createWorkspace,
  deleteTenant,
  reactivateTenant,
  suspendTenant,
} from "../tenancy/provision.js";

/**
 * Every workspace operation needs three things, checked by the host whatever
 * the plugin's own code does: the `platform:tenancy` permission, the
 * installation's root site (a plugin on a hosted site must never reach other
 * workspaces, or its own), and a person rather than an AI agent or API key
 * behind the call.
 */
export async function requireTenancy(pluginId: string, permissions: ReadonlySet<PluginPermission>, action: string): Promise<void> {
  if (!permissions.has("platform:tenancy")) {
    throw new Error(`Plugin "${pluginId}" requires the "platform:tenancy" permission`);
  }
  if (!multisiteEnabled()) {
    throw new Error(`${action} needs multisite. Set JF_MULTISITE=true to enable it.`);
  }
  refuseDelegated(action);
  const root = await installationRootSiteId();
  if (root !== null && root !== (await getSiteId())) {
    throw new Error(`Plugin "${pluginId}" can only manage workspaces from the root site.`);
  }
}

/**
 * Fill in the database the operator chose for new workspaces when a plugin
 * asks for a separate one without naming it (justflows-ce#434). The plugin
 * never sees the connection.
 */
async function withChosenDatabase(
  input: PluginCreateWorkspaceInput,
): Promise<{ ok: true; input: PluginCreateWorkspaceInput } | { ok: false; status: number; error: string }> {
  if (input.databaseMode !== "separate" || input.database) return { ok: true, input };
  const { readSaasSettings, readSignupDatabaseTarget } = await import("../tenancy/saas-settings.js");
  const db = await getControlDb();
  const rows = await db.query<{ value: unknown }>("SELECT value FROM platform_settings WHERE setting_key = 'saas' LIMIT 1");
  if (readSaasSettings(rows[0]?.value)?.signupDatabaseMode !== "separate") {
    return { ok: false, status: 412, error: "No separate database is chosen for new workspaces." };
  }
  const database = readSignupDatabaseTarget(rows[0]?.value);
  if (!database) return { ok: false, status: 503, error: "The database for new workspaces is not set up completely." };
  return { ok: true, input: { ...input, database } };
}

function asResult(result: PluginTenancyResult): PluginTenancyResult {
  return result;
}

export function createPluginTenancyApi(
  pluginId: string,
  permissions: ReadonlySet<PluginPermission>,
): PluginTenancyApi {
  return {
    async current(): Promise<PluginWorkspaceContext | null> {
      const current = getTenantContext();
      if (!current) return null;
      return {
        tenantId: current.tenantId,
        siteId: current.siteId,
        hostname: current.hostname,
        ...(current.primaryHostname ? { primaryHostname: current.primaryHostname } : {}),
        userMode: current.userMode,
        databaseMode: current.databaseMode,
        rootSite: current.rootSite === true,
        restricted: await restrictionForWorkspace(current.tenantId, current.rootSite === true).then((found) => found !== null, () => false),
      };
    },

    async listWorkspaces(): Promise<PluginWorkspace[]> {
      await requireTenancy(pluginId, permissions, "Listing workspaces");
      const db = await getControlDb();
      const rows = await db.query<{
        id: string;
        name: string;
        slug: string;
        status: PluginWorkspace["status"];
        user_mode: PluginWorkspace["userMode"];
        database_mode: PluginWorkspace["databaseMode"];
        owner_user_id: string | null;
        created_at: Date | string | null;
      }>(
        `SELECT id, name, slug, status, user_mode, database_mode, owner_user_id, created_at FROM tenants
         WHERE status <> 'deleted' ORDER BY created_at ASC`,
      );
      const rootSiteId = await installationRootSiteId(db).catch(() => null);
      const rootRows = rootSiteId
        ? await db.query<{ tenant_id: string }>("SELECT tenant_id FROM sites WHERE id = ? LIMIT 1", [rootSiteId])
        : [];
      const rootTenantId = rootRows[0] ? String(rootRows[0].tenant_id) : null;
      return rows.map((row) => {
        const createdAt = row.created_at instanceof Date ? row.created_at : row.created_at ? new Date(`${String(row.created_at).replace(" ", "T")}Z`) : null;
        return {
          id: String(row.id),
          ownerUserId: row.owner_user_id ? String(row.owner_user_id) : null,
          name: String(row.name),
          slug: String(row.slug),
          status: row.status,
          userMode: row.user_mode,
          databaseMode: row.database_mode,
          ...(createdAt && !Number.isNaN(createdAt.getTime()) ? { createdAt: createdAt.toISOString() } : {}),
          root: String(row.id) === rootTenantId,
        };
      });
    },

    async siblingSites(): Promise<PluginWorkspaceSite[]> {
      if (!permissions.has("platform:tenancy")) {
        throw new Error(`Plugin "${pluginId}" requires the "platform:tenancy" permission`);
      }
      refuseDelegated("Listing sites in this workspace");
      const current = getTenantContext();
      if (!current?.tenantId) return [];
      const db = await getControlDb();
      const rows = await db.query<{
        id: string;
        tenant_id: string;
        name: string;
        hostname: string | null;
        status: string;
        database_choice: PluginWorkspaceSite["databaseChoice"];
      }>(
        `SELECT s.id, s.tenant_id, s.name, s.status, s.database_choice, d.hostname
         FROM sites s
         LEFT JOIN site_domains d ON d.site_id = s.id AND d.is_primary = ?
         WHERE s.tenant_id = ? AND s.status = 'active'
         ORDER BY s.created_at ASC
         LIMIT 50`,
        [true, current.tenantId],
      );
      /** With multisite off a site has no siblings: leftover subsites are not reachable. */
      return rows.filter((row) => multisiteEnabled() || row.id === current.siteId).map((row) => ({
        id: String(row.id),
        tenantId: String(row.tenant_id),
        name: String(row.name),
        hostname: row.hostname ? String(row.hostname) : null,
        status: String(row.status),
        databaseChoice: row.database_choice,
      }));
    },

    async listSites(tenantId: string): Promise<PluginWorkspaceSite[]> {
      await requireTenancy(pluginId, permissions, "Listing workspace sites");
      const db = await getControlDb();
      const rows = await db.query<{
        id: string;
        tenant_id: string;
        name: string;
        hostname: string | null;
        status: string;
        database_choice: PluginWorkspaceSite["databaseChoice"];
      }>(
        `SELECT s.id, s.tenant_id, s.name, s.status, s.database_choice, d.hostname
         FROM sites s
         LEFT JOIN site_domains d ON d.site_id = s.id AND d.is_primary = ?
         WHERE s.tenant_id = ? AND s.status <> 'deleted'
         ORDER BY s.created_at ASC`,
        [true, tenantId],
      );
      return rows.map((row) => ({
        id: String(row.id),
        tenantId: String(row.tenant_id),
        name: String(row.name),
        hostname: row.hostname ? String(row.hostname) : null,
        status: String(row.status),
        databaseChoice: row.database_choice,
      }));
    },

    async createWorkspace(input: PluginCreateWorkspaceInput): Promise<PluginTenancyResult> {
      await requireTenancy(pluginId, permissions, "Creating a workspace");
      const chosen = await withChosenDatabase(input);
      if (!chosen.ok) return chosen;
      return asResult(await createWorkspace({ ...chosen.input, actorId: null, platformOperator: false }));
    },

    async addSite(tenantId: string, input: PluginAddSiteInput): Promise<PluginTenancyResult> {
      await requireTenancy(pluginId, permissions, "Adding a site");
      /** Plugins never copy another account's password hash, so `adminFrom` is dropped. */
      return asResult(await createAdditionalSite({ tenantId, ...input, adminFrom: undefined, actorId: `plugin:${pluginId}` }));
    },

    async suspend(tenantId: string): Promise<PluginTenancyResult> {
      await requireTenancy(pluginId, permissions, "Suspending a workspace");
      return asResult(await suspendTenant(tenantId, `plugin:${pluginId}`));
    },

    async reactivate(tenantId: string): Promise<PluginTenancyResult> {
      await requireTenancy(pluginId, permissions, "Reactivating a workspace");
      return asResult(await reactivateTenant(tenantId, `plugin:${pluginId}`));
    },

    async deleteWorkspace(tenantId: string, options?: { dropDatabase?: boolean }): Promise<PluginTenancyResult> {
      await requireTenancy(pluginId, permissions, "Deleting a workspace");
      return asResult(await deleteTenant(tenantId, `plugin:${pluginId}`, options?.dropDatabase === true));
    },
  };
}
