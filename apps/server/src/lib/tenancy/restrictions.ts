// SPDX-License-Identifier: MIT
/* eslint-disable @typescript-eslint/no-unnecessary-type-conversion, @typescript-eslint/no-unnecessary-condition -- rows come from three database drivers and input from plain-JavaScript plugins; the types describe the contract, not what arrives at runtime */

import { PLUGIN_ID_RE } from "@justflows/sdk";
import { getControlDb, type DbClient } from "../database/db.js";
import { sqlTimestamp } from "../database/sql-time.js";
import { multisiteEnabled } from "./multisite.js";
import { installationRootSiteId } from "./registry.js";
import { getTenantContext } from "./context.js";

/**
 * Workspace restrictions: a plugin with `platform:tenancy` on the main site
 * restricts one workspace until a step is done, such as verifying who owns
 * it. A restricted workspace's staff keep the whole admin to prepare their
 * sites, but nothing goes public: content cannot be published or scheduled,
 * visitors of its sites get the coming-soon page, and plugins read the
 * restriction (`ctx.tenancy.current().restricted`) to stop taking orders or
 * listing it. The admin shows a notice linking to the restricting plugin's
 * screen. The platform's own workspace is never restricted. The host does not
 * know why a restriction exists; it stores and enforces it.
 */

/** One stored restriction. */
export interface WorkspaceRestrictionRecord {
  tenantId: string;
  pluginId: string;
  /** The screen under `/admin/plugins/<pluginId>/` the admin links to, such as `verify`. */
  adminPath: string;
  reason: string | null;
  setBy: string;
  createdAt: string;
  updatedAt: string;
}

/** A restriction in effect, as the admin tells staff about it. */
export interface WorkspaceRestriction {
  pluginId: string;
  adminPath: string;
  /** The full admin path of the screen, `/admin/plugins/<pluginId>/<adminPath>`. */
  url: string;
  reason: string | null;
}

export class RestrictionError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
    this.name = "RestrictionError";
  }
}

const WORKSPACE_ID_RE = /^[A-Za-z0-9-]{1,64}$/;
/** A plugin admin screen: lowercase segments, no dots, no query. */
const ADMIN_PATH_RE = /^[a-z0-9][a-z0-9-]*(?:\/[a-z0-9][a-z0-9-]*){0,4}$/;

function plainText(value: string | null | undefined, max: number): string | null {
  if (value === null || value === undefined) return null;
  // eslint-disable-next-line no-control-regex
  const cleaned = String(value).replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  return cleaned ? cleaned.slice(0, max) : null;
}

function iso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  const text = typeof value === "string" ? value : "";
  const date = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(text) ? text : `${text.replace(" ", "T")}Z`);
  return Number.isNaN(date.getTime()) ? "" : date.toISOString();
}

interface RestrictionRow {
  tenant_id: string;
  plugin_id: string;
  admin_path: string;
  reason: string | null;
  set_by: string;
  created_at: unknown;
  updated_at: unknown;
}

const COLUMNS = "r.tenant_id, r.plugin_id, r.admin_path, r.reason, r.set_by, r.created_at, r.updated_at";

function toRecord(row: RestrictionRow): WorkspaceRestrictionRecord {
  return {
    tenantId: String(row.tenant_id),
    pluginId: String(row.plugin_id),
    adminPath: String(row.admin_path),
    reason: row.reason ? String(row.reason) : null,
    setBy: String(row.set_by),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

/** The restriction as staff see it: the screen's full admin path. */
export function restrictionInEffect(record: Pick<WorkspaceRestrictionRecord, "pluginId" | "adminPath" | "reason">): WorkspaceRestriction {
  return {
    pluginId: record.pluginId,
    adminPath: record.adminPath,
    url: `/admin/plugins/${record.pluginId}/${record.adminPath}`,
    reason: record.reason,
  };
}

function isMissingTable(error: unknown): boolean {
  const code = typeof error === "object" && error && "code" in error ? String(error.code) : "";
  return code === "42P01" || code === "ER_NO_SUCH_TABLE";
}

async function rootWorkspaceId(db: DbClient): Promise<string | null> {
  const rootSiteId = await installationRootSiteId(db).catch(() => null);
  if (!rootSiteId) return null;
  const rows = await db.query<{ tenant_id: string }>("SELECT tenant_id FROM sites WHERE id = ? LIMIT 1", [rootSiteId]);
  return rows[0] ? String(rows[0].tenant_id) : null;
}

/**
 * Public pages ask on every request, so answers are kept for a few seconds.
 * A change in this process clears them at once; another process sees it
 * within `CACHE_MS`.
 */
const CACHE_MS = 10_000;
const cache = new Map<string, { value: WorkspaceRestriction | null; expires: number }>();

/** Forget every cached answer. For tests and after a change. */
export function clearRestrictionCache(): void {
  cache.clear();
}

async function readRestriction(tenantId: string): Promise<WorkspaceRestriction | null> {
  const db = await getControlDb();
  try {
    const rows = await db.query<RestrictionRow>(
      `SELECT ${COLUMNS} FROM workspace_restrictions r WHERE r.tenant_id = ? LIMIT 1`,
      [tenantId],
    );
    return rows[0] ? restrictionInEffect(toRecord(rows[0])) : null;
  } catch (error) {
    /** Before migration 0072 there is no table, and so no restriction. */
    if (isMissingTable(error)) return null;
    throw error;
  }
}

/** The restriction on a workspace, or null. Never one without multisite or for the root workspace. */
export async function restrictionForWorkspace(tenantId: string, root = false): Promise<WorkspaceRestriction | null> {
  if (!multisiteEnabled() || root || !tenantId) return null;
  const hit = cache.get(tenantId);
  if (hit && hit.expires > Date.now()) return hit.value;
  const value = await readRestriction(tenantId);
  cache.set(tenantId, { value, expires: Date.now() + CACHE_MS });
  return value;
}

/** The restriction on the workspace handling this request, or null. */
export async function restrictionForCurrentWorkspace(): Promise<WorkspaceRestriction | null> {
  const context = getTenantContext();
  if (!context?.tenantId) return null;
  return restrictionForWorkspace(context.tenantId, context.rootSite === true);
}

/**
 * The restriction on the workspace a site belongs to, read now (for writes
 * and jobs). Two reads, not a join: on PostgreSQL `sites.tenant_id` is a UUID
 * and `workspace_restrictions.tenant_id` a VARCHAR, which it does not compare
 * (justflows-ce#427).
 */
export async function restrictionForSite(siteId: string): Promise<WorkspaceRestriction | null> {
  if (!multisiteEnabled() || !siteId) return null;
  const db = await getControlDb();
  const sites = await db.query<{ tenant_id: string | null }>("SELECT tenant_id FROM sites WHERE id = ? LIMIT 1", [siteId]);
  const tenantId = sites[0]?.tenant_id;
  return tenantId ? readRestriction(String(tenantId)) : null;
}

/** Why publishing is refused on a restricted workspace. */
export const RESTRICTED_PUBLISH_ERROR =
  "This workspace cannot publish yet. Finish the step the admin shows first; drafts are kept.";

/** The refusal to publish or schedule content on a site, or null when it may. */
export async function publishRefusal(siteId: string): Promise<{ error: string; code: "workspace_restricted"; url: string } | null> {
  const restriction = await restrictionForSite(siteId);
  return restriction ? { error: RESTRICTED_PUBLISH_ERROR, code: "workspace_restricted", url: restriction.url } : null;
}

/** Every stored restriction, optionally of one plugin. */
export async function listRestrictions(filter: { pluginId?: string } = {}): Promise<WorkspaceRestrictionRecord[]> {
  const db = await getControlDb();
  try {
    const rows = await db.query<RestrictionRow>(
      `SELECT ${COLUMNS} FROM workspace_restrictions r${filter.pluginId ? " WHERE r.plugin_id = ?" : ""}
       ORDER BY r.tenant_id ASC LIMIT 10000`,
      filter.pluginId ? [filter.pluginId] : [],
    );
    return rows.map(toRecord);
  } catch (error) {
    if (isMissingTable(error)) return [];
    throw error;
  }
}

/**
 * Restrict a workspace for a plugin, replacing that plugin's own restriction.
 * One another plugin holds is never replaced: one restriction per workspace.
 */
export async function setRestriction(input: { tenantId: string; pluginId: string; adminPath: string; reason?: string | null }, setBy: string): Promise<WorkspaceRestrictionRecord> {
  const db = await getControlDb();
  const tenantId = String(input.tenantId ?? "").trim();
  const pluginId = String(input.pluginId ?? "").trim();
  const adminPath = String(input.adminPath ?? "").trim().replace(/^\/+|\/+$/g, "");
  if (!PLUGIN_ID_RE.test(pluginId)) throw new RestrictionError("That plugin id is not valid.");
  if (!WORKSPACE_ID_RE.test(tenantId)) throw new RestrictionError("That workspace id is not valid.");
  if (adminPath.length > 100 || !ADMIN_PATH_RE.test(adminPath)) throw new RestrictionError("The admin path must be one of the plugin's screens, such as verify.");
  const tenants = await db.query<{ id: string }>("SELECT id FROM tenants WHERE id = ? LIMIT 1", [tenantId]);
  if (!tenants[0]) throw new RestrictionError("That workspace was not found.", 404);
  if (tenantId === (await rootWorkspaceId(db))) throw new RestrictionError("The platform's own workspace cannot be restricted.");
  const reason = plainText(input.reason, 500);
  const by = plainText(setBy, 300) ?? "unknown";
  const stamp = sqlTimestamp();
  await db.transaction(async (tx) => {
    const held = await tx.query<{ plugin_id: string }>("SELECT plugin_id FROM workspace_restrictions WHERE tenant_id = ? LIMIT 1", [tenantId]);
    if (held[0] && String(held[0].plugin_id) !== pluginId) throw new RestrictionError("Another plugin already restricts this workspace.", 409);
    await tx.run("DELETE FROM workspace_restrictions WHERE tenant_id = ?", [tenantId]);
    await tx.run(
      "INSERT INTO workspace_restrictions (tenant_id, plugin_id, admin_path, reason, set_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      [tenantId, pluginId, adminPath, reason, by, stamp, stamp],
    );
  });
  cache.delete(tenantId);
  const saved = (await listRestrictions({ pluginId })).find((restriction) => restriction.tenantId === tenantId);
  if (!saved) throw new RestrictionError("The restriction could not be saved.", 500);
  return saved;
}

/** Remove a plugin's own restriction on a workspace. True when there was one. */
export async function clearRestriction(tenantId: string, pluginId: string): Promise<boolean> {
  if (!PLUGIN_ID_RE.test(pluginId)) throw new RestrictionError("That plugin id is not valid.");
  if (!WORKSPACE_ID_RE.test(tenantId)) throw new RestrictionError("That workspace id is not valid.");
  const db = await getControlDb();
  cache.delete(tenantId);
  try {
    return (await db.execute("DELETE FROM workspace_restrictions WHERE tenant_id = ? AND plugin_id = ?", [tenantId, pluginId])) > 0;
  } catch (error) {
    if (isMissingTable(error)) return false;
    throw error;
  }
}

/** Drop a purged workspace's restriction. */
export async function clearWorkspaceRestriction(db: Pick<DbClient, "run">, tenantId: string): Promise<void> {
  cache.delete(tenantId);
  try {
    await db.run("DELETE FROM workspace_restrictions WHERE tenant_id = ?", [tenantId]);
  } catch (error) {
    if (!isMissingTable(error)) throw error;
  }
}
