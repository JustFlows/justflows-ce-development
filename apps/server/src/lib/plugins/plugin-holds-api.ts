// SPDX-License-Identifier: MIT
/* eslint-disable @typescript-eslint/no-unnecessary-type-conversion, @typescript-eslint/no-unnecessary-condition -- it validates what plugins pass at runtime; the types describe the contract, not what a plain-JavaScript plugin may send */

import type { PluginAuditApi, PluginHold, PluginHoldsApi, PluginPermission, PluginWorkspaceRestriction } from "@justflows/sdk";
import { clearRestriction, listRestrictions, setRestriction } from "../tenancy/restrictions.js";
import {
  clearHold,
  listHolds,
  pluginUsedInWorkspace,
  setHold,
  workspacesUsingPlugin,
  type PluginHoldRecord,
} from "../tenancy/plugin-holds.js";
import { auditLog } from "../security/audit-log.js";
import { getTenantContext } from "../tenancy/context.js";
import { requireTenancy } from "./plugin-tenancy.js";

function asHold(record: PluginHoldRecord): PluginHold {
  return { ...record };
}

/** Write an audit row on the main site for a hold change. */
function auditHold(pluginId: string, detail: string, target: string): void {
  const siteId = getTenantContext()?.siteId;
  if (!siteId) return;
  void auditLog({ siteId, action: "plugin.hold_changed", actorId: null, actorRole: "plugin", target, detail: `${pluginId}: ${detail}` });
}

/**
 * `ctx.holds`: the same checks as every other platform call (`platform:tenancy`,
 * multisite, the main site, a person and not an agent or key), applied by the
 * host on every call whatever the plugin's code does.
 */
export function createPluginHoldsApi(pluginId: string, permissions: ReadonlySet<PluginPermission>): PluginHoldsApi {
  return {
    async list(filter) {
      await requireTenancy(pluginId, permissions, "Listing plugin holds");
      return (await listHolds(filter ?? {})).map(asHold);
    },
    async set(input) {
      await requireTenancy(pluginId, permissions, "Changing a plugin hold");
      const saved = await setHold(input, `plugin:${pluginId}`);
      auditHold(pluginId, `${saved.effect} for ${saved.tenantId}${saved.startsAt ? ` from ${saved.startsAt}` : ""}`, saved.pluginId);
      return asHold(saved);
    },
    async clear(tenantId, targetPluginId) {
      await requireTenancy(pluginId, permissions, "Clearing a plugin hold");
      const removed = await clearHold(String(tenantId), String(targetPluginId));
      if (removed) auditHold(pluginId, `cleared for ${String(tenantId)}`, String(targetPluginId));
      return removed;
    },
    async workspacesUsing(targetPluginId) {
      await requireTenancy(pluginId, permissions, "Listing plugin use");
      return workspacesUsingPlugin(String(targetPluginId));
    },
    async usedInWorkspace(tenantId, targetPluginId) {
      await requireTenancy(pluginId, permissions, "Checking plugin use");
      return pluginUsedInWorkspace(String(tenantId), String(targetPluginId));
    },
    /** A plugin sets, lifts and lists only its own restrictions. */
    async restrict(input) {
      await requireTenancy(pluginId, permissions, "Restricting a workspace");
      const saved = await setRestriction({ tenantId: String(input?.tenantId ?? ""), pluginId, adminPath: String(input?.adminPath ?? ""), reason: input?.reason ?? null }, `plugin:${pluginId}`);
      auditHold(pluginId, `workspace restricted for ${saved.tenantId} (screen ${saved.adminPath})`, saved.tenantId);
      return { ...saved } satisfies PluginWorkspaceRestriction;
    },
    async unrestrict(tenantId) {
      await requireTenancy(pluginId, permissions, "Lifting a workspace restriction");
      const removed = await clearRestriction(String(tenantId), pluginId);
      if (removed) auditHold(pluginId, `workspace restriction lifted for ${String(tenantId)}`, String(tenantId));
      return removed;
    },
    async restrictions() {
      await requireTenancy(pluginId, permissions, "Listing workspace restrictions");
      return (await listRestrictions({ pluginId })).map((restriction) => ({ ...restriction }));
    },
  };
}

const EVENT_RE = /^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*){0,3}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** `ctx.audit`: one host audit row on the site handling the call, never thrown into the plugin. */
export function createPluginAuditApi(pluginId: string): PluginAuditApi {
  return {
    async log(entry) {
      const siteId = getTenantContext()?.siteId;
      const event = typeof entry?.event === "string" ? entry.event.trim() : "";
      if (!siteId || !EVENT_RE.test(event) || event.length > 80) return;
      await auditLog({
        siteId,
        action: "plugin.event",
        outcome: entry.outcome === "failure" ? "failure" : "success",
        actorId: typeof entry.actorId === "string" && UUID_RE.test(entry.actorId) ? entry.actorId : null,
        actorRole: "plugin",
        target: typeof entry.target === "string" ? entry.target : null,
        detail: `${pluginId}:${event}${typeof entry.detail === "string" && entry.detail.trim() ? ` ${entry.detail.slice(0, 500)}` : ""}`,
      });
    },
  };
}
