// SPDX-License-Identifier: MIT
/* eslint-disable @typescript-eslint/no-unnecessary-type-conversion -- rows come from several database drivers and input from plain-JavaScript plugins */

import { PLUGIN_ID_RE } from "@justflows/sdk";
import { getControlDb, type DbClient } from "../database/db.js";
import { sqlTimestamp } from "../database/sql-time.js";
import { multisiteEnabled } from "./multisite.js";

/**
 * Workspace feature holds (#408): a plugin on the root site with
 * `platform:tenancy` holds a website feature (a `feature.*` switch) off for
 * every site of a workspace, sites created later included. The quota layer
 * reads them where it works out a switch's effective limit, so a held
 * feature is off everywhere a switched-off one is: the menu, the API checks,
 * MCP and the public website. A hold never changes the stored limits, and the
 * root workspace is never held.
 */

/** One stored hold. */
export interface FeatureHoldRecord {
  tenantId: string;
  feature: string;
  pluginId: string;
  reason: string | null;
  createdAt: string;
  updatedAt: string;
}

export class FeatureHoldError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
    this.name = "FeatureHoldError";
  }
}

const WORKSPACE_ID_RE = /^[A-Za-z0-9-]{1,64}$/;
const FEATURE_RE = /^feature\.[A-Za-z][A-Za-z0-9.-]{0,110}$/;

interface HoldRow {
  tenant_id: string;
  feature_key: string;
  plugin_id: string;
  reason: string | null;
  created_at: unknown;
  updated_at: unknown;
}

function iso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value !== "string" || !value) return "";
  const date = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(value) ? value : `${value.replace(" ", "T")}Z`);
  return Number.isNaN(date.getTime()) ? "" : date.toISOString();
}

function toRecord(row: HoldRow): FeatureHoldRecord {
  return {
    tenantId: String(row.tenant_id),
    feature: String(row.feature_key),
    pluginId: String(row.plugin_id),
    reason: row.reason ? String(row.reason) : null,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

function isMissingTable(error: unknown): boolean {
  const code = typeof error === "object" && error && "code" in error ? String(error.code) : "";
  return code === "42P01" || code === "ER_NO_SUCH_TABLE";
}

/** Control characters out, whitespace collapsed, at most 500 characters. */
function plainReason(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  // eslint-disable-next-line no-control-regex
  const cleaned = String(value).replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  return cleaned ? cleaned.slice(0, 500) : null;
}

/** Holds change rarely and are read on every switch check, so each workspace's set is kept briefly. */
const TTL_MS = 10_000;
const cache = new Map<string, { keys: Set<string>; expires: number }>();

/** The features held off for a workspace. Empty without multisite, before migration 0075, or on a read failure. */
export async function heldFeaturesForWorkspace(tenantId: string): Promise<Set<string>> {
  if (!multisiteEnabled() || !tenantId) return new Set();
  const hit = cache.get(tenantId);
  if (hit && hit.expires > Date.now()) return hit.keys;
  let keys = new Set<string>();
  try {
    const db = await getControlDb();
    const rows = await db.query<{ feature_key: string }>("SELECT DISTINCT feature_key FROM workspace_feature_holds WHERE tenant_id = ?", [tenantId]);
    keys = new Set(rows.map((row) => String(row.feature_key)));
  } catch (error) {
    if (!isMissingTable(error)) {
      console.error("[justflows] feature holds could not be read:", JSON.stringify(error instanceof Error ? error.message.replace(/[\r\n]/g, " ") : "failed"));
    }
    return new Set();
  }
  if (!cache.has(tenantId) && cache.size >= 1000) cache.delete(cache.keys().next().value!);
  cache.set(tenantId, { keys, expires: Date.now() + TTL_MS });
  return keys;
}

/** The features held off for this site's workspace. Never for the root workspace. */
export async function heldFeaturesForSite(siteId: string): Promise<Set<string>> {
  if (!multisiteEnabled() || !siteId) return new Set();
  const { workspaceOfSite } = await import("./plugin-holds.js");
  const workspace = await workspaceOfSite(siteId).catch(() => null);
  if (!workspace || workspace.root) return new Set();
  return heldFeaturesForWorkspace(workspace.tenantId);
}

export async function listFeatureHolds(filter: { tenantId?: string; pluginId?: string } = {}): Promise<FeatureHoldRecord[]> {
  const db = await getControlDb();
  const where: string[] = [];
  const params: string[] = [];
  if (filter.tenantId) {
    where.push("tenant_id = ?");
    params.push(filter.tenantId);
  }
  if (filter.pluginId) {
    where.push("plugin_id = ?");
    params.push(filter.pluginId);
  }
  try {
    const rows = await db.query<HoldRow>(
      `SELECT tenant_id, feature_key, plugin_id, reason, created_at, updated_at FROM workspace_feature_holds${where.length ? ` WHERE ${where.join(" AND ")}` : ""}
       ORDER BY tenant_id ASC, feature_key ASC, plugin_id ASC LIMIT 5000`,
      params,
    );
    return rows.map(toRecord);
  } catch (error) {
    if (isMissingTable(error)) return [];
    throw error;
  }
}

async function rootWorkspace(db: DbClient): Promise<string | null> {
  const { installationRootSiteId } = await import("./registry.js");
  const rootSiteId = await installationRootSiteId(db).catch(() => null);
  if (!rootSiteId) return null;
  const rows = await db.query<{ tenant_id: string }>("SELECT tenant_id FROM sites WHERE id = ? LIMIT 1", [rootSiteId]);
  return rows[0] ? String(rows[0].tenant_id) : null;
}

/** A feature switch a hold may name: a site flag of the feature registry or a content type. */
async function checkFeature(feature: string): Promise<void> {
  const { isSiteFlag } = await import("./quotas.js");
  if (!FEATURE_RE.test(feature) || !isSiteFlag(feature)) throw new FeatureHoldError(`"${feature}" is not a website feature switch.`);
}

/** After a change: the next check reads the holds again, and a public website held on or off reaches the CDN. */
async function changed(db: DbClient, tenantId: string, feature: string): Promise<void> {
  cache.delete(tenantId);
  const { PUBLIC_THEME_FEATURE, refreshPublicTheme } = await import("./public-theme.js");
  if (feature !== PUBLIC_THEME_FEATURE) return;
  const sites = await db.query<{ id: string }>("SELECT id FROM sites WHERE tenant_id = ? AND status <> 'deleted'", [tenantId]).catch(() => []);
  for (const site of sites) await refreshPublicTheme(String(site.id));
}

/** Hold a feature off in a workspace for a plugin, replacing that plugin's earlier hold on it. */
export async function setFeatureHold(input: { tenantId: string; feature: string; reason?: string | null }, pluginId: string): Promise<FeatureHoldRecord> {
  if (!multisiteEnabled()) throw new FeatureHoldError("Feature holds need multisite.");
  const tenantId = String(input?.tenantId ?? "").trim();
  const feature = String(input?.feature ?? "").trim();
  if (!PLUGIN_ID_RE.test(pluginId)) throw new FeatureHoldError("That plugin id is not valid.");
  if (!WORKSPACE_ID_RE.test(tenantId)) throw new FeatureHoldError("That workspace id is not valid.");
  await checkFeature(feature);
  const db = await getControlDb();
  const found = await db.query<{ id: string }>("SELECT id FROM tenants WHERE id = ? LIMIT 1", [tenantId]);
  if (!found[0]) throw new FeatureHoldError("That workspace was not found.", 404);
  if (tenantId === (await rootWorkspace(db))) throw new FeatureHoldError("The platform's own workspace cannot be held.");
  const reason = plainReason(input?.reason);
  const stamp = sqlTimestamp();
  await db.transaction(async (tx) => {
    await tx.run("DELETE FROM workspace_feature_holds WHERE tenant_id = ? AND feature_key = ? AND plugin_id = ?", [tenantId, feature, pluginId]);
    await tx.run(
      "INSERT INTO workspace_feature_holds (tenant_id, feature_key, plugin_id, reason, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
      [tenantId, feature, pluginId, reason, stamp, stamp],
    );
  });
  await changed(db, tenantId, feature);
  const saved = (await listFeatureHolds({ tenantId, pluginId })).find((hold) => hold.feature === feature);
  if (!saved) throw new FeatureHoldError("The hold could not be saved.", 500);
  return saved;
}

/** Lift this plugin's hold on a feature in a workspace. Other plugins' holds on it stay. */
export async function clearFeatureHold(tenantId: string, feature: string, pluginId: string): Promise<boolean> {
  if (!WORKSPACE_ID_RE.test(tenantId)) throw new FeatureHoldError("That workspace id is not valid.");
  if (!FEATURE_RE.test(feature)) throw new FeatureHoldError(`"${feature}" is not a website feature switch.`);
  const db = await getControlDb();
  try {
    const removed = (await db.execute("DELETE FROM workspace_feature_holds WHERE tenant_id = ? AND feature_key = ? AND plugin_id = ?", [tenantId, feature, pluginId])) > 0;
    if (removed) await changed(db, tenantId, feature);
    return removed;
  } catch (error) {
    if (isMissingTable(error)) return false;
    throw error;
  }
}

/** Drop a purged workspace's holds. */
export async function clearWorkspaceFeatureHolds(db: Pick<DbClient, "run">, tenantId: string): Promise<void> {
  cache.delete(tenantId);
  try {
    await db.run("DELETE FROM workspace_feature_holds WHERE tenant_id = ?", [tenantId]);
  } catch (error) {
    if (!isMissingTable(error)) throw error;
  }
}

/** Tests only. */
export function clearFeatureHoldCache(): void {
  cache.clear();
}
