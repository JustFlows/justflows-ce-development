// SPDX-License-Identifier: MIT
/* eslint-disable @typescript-eslint/no-unnecessary-type-conversion, @typescript-eslint/no-unnecessary-condition -- rows come from three database drivers and input from plain-JavaScript plugins and operators; the types describe the contract, not what arrives at runtime */

import { PLUGIN_ID_RE } from "@justflows/sdk";
import { getControlDb, type DbClient } from "../database/db.js";
import { sqlTimestamp } from "../database/sql-time.js";
import { getTenantContext } from "./context.js";
import { multisiteEnabled } from "./multisite.js";
import { installationRootSiteId, loadHostRecords } from "./registry.js";

/**
 * Workspace plugin holds: a lock a platform operator, or a plugin with
 * `platform:tenancy` on the root site, puts on a plugin for a workspace. The
 * host does not know why a hold exists; it only stores and enforces it, next
 * to `<plugin id>.enabled`. Both must allow the plugin.
 */

/** The `tenant_id` of a row that holds the plugin in every workspace. */
export const EVERY_WORKSPACE = "*";

export type HoldEffect = "hold" | "release";

/** One stored row. `tenantId` is a workspace id or `*`. */
export interface PluginHoldRecord {
  tenantId: string;
  pluginId: string;
  effect: HoldEffect;
  startsAt: string | null;
  reason: string | null;
  actionPath: string | null;
  setBy: string;
  createdAt: string;
  updatedAt: string;
}

/** A hold in effect for one workspace, as the owner is told about it. */
export interface PluginHoldInEffect {
  pluginId: string;
  reason: string | null;
  actionPath: string | null;
}

export interface PluginHoldInput {
  tenantId: string;
  pluginId: string;
  effect?: HoldEffect;
  startsAt?: Date | string | null;
  reason?: string | null;
  actionPath?: string | null;
}

export class PluginHoldError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
    this.name = "PluginHoldError";
  }
}

const WORKSPACE_ID_RE = /^[A-Za-z0-9-]{1,64}$/;
/** A path on the same site: no scheme, no host, no `//`, no backslash, no dot segments. */
const ACTION_PATH_RE = /^\/(?!\/)[A-Za-z0-9\-._~/?=&%+:]*$/;

/** Control characters out, whitespace collapsed, at most `max` characters. */
function plainText(value: string | null | undefined, max: number): string | null {
  if (value === null || value === undefined) return null;
  // eslint-disable-next-line no-control-regex
  const cleaned = String(value).replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  return cleaned ? cleaned.slice(0, max) : null;
}

/** A same-site path for the owner to follow, or null. Anything else is refused. */
export function safeActionPath(value: string | null | undefined): string | null {
  if (value === null || value === undefined || value === "") return null;
  const path = String(value).trim();
  if (path.length > 255 || !ACTION_PATH_RE.test(path) || /(^|\/)\.\.?(\/|$|\?)/.test(path)) {
    throw new PluginHoldError("The action path must be a path on the same site, such as /admin/plugins/example.");
  }
  return path;
}

function asTimestamp(value: Date | string | null | undefined): string | null {
  if (value === null || value === undefined || value === "") return null;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) throw new PluginHoldError("The start time is not a valid date.");
  return sqlTimestamp(date);
}

/** Stored timestamps come back as Date, or as a string without a zone that is UTC. */
function asDate(value: unknown): Date | null {
  if (value === null || value === undefined || value === "") return null;
  if (value instanceof Date) return value;
  const text = typeof value === "string" ? value : typeof value === "number" ? new Date(value).toISOString() : "";
  const date = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(text) ? text : `${text.replace(" ", "T")}Z`);
  return Number.isNaN(date.getTime()) ? null : date;
}

function iso(value: unknown): string | null {
  return asDate(value)?.toISOString() ?? null;
}

interface HoldRow {
  tenant_id: string;
  plugin_id: string;
  effect: string;
  starts_at: unknown;
  reason: string | null;
  action_path: string | null;
  set_by: string;
  created_at: unknown;
  updated_at: unknown;
}

function toRecord(row: HoldRow): PluginHoldRecord {
  return {
    tenantId: String(row.tenant_id),
    pluginId: String(row.plugin_id),
    effect: row.effect === "release" ? "release" : "hold",
    startsAt: iso(row.starts_at),
    reason: row.reason ? String(row.reason) : null,
    actionPath: row.action_path ? String(row.action_path) : null,
    setBy: String(row.set_by),
    createdAt: iso(row.created_at) ?? "",
    updatedAt: iso(row.updated_at) ?? "",
  };
}

/**
 * The holds in effect for one workspace, from its own rows and the `*` rows.
 * A row for the workspace wins over `*`; a release lifts the hold; a hold
 * whose start time is still ahead is not in effect yet.
 */
export function resolveHolds(
  rows: readonly Pick<PluginHoldRecord, "tenantId" | "pluginId" | "effect" | "startsAt" | "reason" | "actionPath">[],
  tenantId: string,
  now: Date = new Date(),
): Map<string, PluginHoldInEffect> {
  const own = new Map<string, (typeof rows)[number]>();
  const every = new Map<string, (typeof rows)[number]>();
  for (const row of rows) {
    if (row.tenantId === tenantId) own.set(row.pluginId, row);
    else if (row.tenantId === EVERY_WORKSPACE) every.set(row.pluginId, row);
  }
  const held = new Map<string, PluginHoldInEffect>();
  for (const pluginId of new Set([...own.keys(), ...every.keys()])) {
    const row = own.get(pluginId) ?? every.get(pluginId);
    if (row?.effect !== "hold") continue;
    const startsAt = row.startsAt ? new Date(row.startsAt) : null;
    if (startsAt && startsAt.getTime() > now.getTime()) continue;
    held.set(pluginId, { pluginId, reason: row.reason, actionPath: row.actionPath });
  }
  return held;
}

/** The workspace of the installation's root site; holds never apply there. */
async function rootWorkspaceId(db: DbClient): Promise<string | null> {
  const rootSiteId = await installationRootSiteId(db).catch(() => null);
  if (!rootSiteId) return null;
  const rows = await db.query<{ tenant_id: string }>("SELECT tenant_id FROM sites WHERE id = ? LIMIT 1", [rootSiteId]);
  return rows[0] ? String(rows[0].tenant_id) : null;
}

/** The workspace a site belongs to, and whether it is the root site's. */
export async function workspaceOfSite(siteId: string): Promise<{ tenantId: string; root: boolean } | null> {
  const current = getTenantContext();
  if (current?.siteId === siteId && current.tenantId) {
    if (current.rootSite === true) return { tenantId: current.tenantId, root: true };
  }
  const loaded = await loadHostRecords().catch(() => null);
  const record = loaded?.records.find((entry) => entry.siteId === siteId);
  const rootRecord = loaded?.records.find((entry) => entry.rootSite);
  if (record && rootRecord) return { tenantId: record.tenantId, root: record.tenantId === rootRecord.tenantId };
  const db = await getControlDb();
  const rows = await db.query<{ tenant_id: string }>("SELECT tenant_id FROM sites WHERE id = ? LIMIT 1", [siteId]);
  if (!rows[0]) return null;
  const tenantId = String(rows[0].tenant_id);
  return { tenantId, root: tenantId === (await rootWorkspaceId(db)) };
}

function isMissingTable(error: unknown): boolean {
  const code = typeof error === "object" && error && "code" in error ? String(error.code) : "";
  return code === "42P01" || code === "ER_NO_SUCH_TABLE";
}

/** Holds in effect for a workspace. Nothing without multisite, and nothing for the root workspace. */
export async function heldPluginsForWorkspace(tenantId: string, root = false): Promise<Map<string, PluginHoldInEffect>> {
  if (!multisiteEnabled() || root || !tenantId) return new Map();
  const db = await getControlDb();
  let rows: HoldRow[];
  try {
    rows = await db.query<HoldRow>(
      `SELECT tenant_id, plugin_id, effect, starts_at, reason, action_path, set_by, created_at, updated_at
       FROM workspace_plugin_holds WHERE tenant_id IN (?, ?)`,
      [tenantId, EVERY_WORKSPACE],
    );
  } catch (error) {
    /** Before migration 0070 there is no table, and so no hold. */
    if (isMissingTable(error)) return new Map();
    throw error;
  }
  if (rows.length === 0) return new Map();
  return resolveHolds(rows.map(toRecord), tenantId);
}

/** Holds in effect for the workspace this site belongs to. */
export async function heldPluginsForSite(siteId: string): Promise<Map<string, PluginHoldInEffect>> {
  if (!multisiteEnabled() || !siteId) return new Map();
  const workspace = await workspaceOfSite(siteId);
  if (!workspace) return new Map();
  return heldPluginsForWorkspace(workspace.tenantId, workspace.root);
}

/** The hold on this plugin for this site's workspace, or null. */
export async function pluginHoldForSite(siteId: string, pluginId: string): Promise<PluginHoldInEffect | null> {
  return (await heldPluginsForSite(siteId)).get(pluginId) ?? null;
}

/** The JSON body the host answers with when a held plugin is asked to work. */
export function heldResponseBody(hold: PluginHoldInEffect): { error: string; code: "plugin_held"; pluginId: string; reason: string | null; actionPath: string | null } {
  return {
    error: hold.reason ?? "This plugin is on hold for this workspace.",
    code: "plugin_held",
    pluginId: hold.pluginId,
    reason: hold.reason,
    actionPath: hold.actionPath,
  };
}

export async function listHolds(filter: { tenantId?: string; pluginId?: string } = {}): Promise<PluginHoldRecord[]> {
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
      `SELECT tenant_id, plugin_id, effect, starts_at, reason, action_path, set_by, created_at, updated_at
       FROM workspace_plugin_holds${where.length ? ` WHERE ${where.join(" AND ")}` : ""}
       ORDER BY plugin_id ASC, tenant_id ASC LIMIT 5000`,
      params,
    );
    return rows.map(toRecord);
  } catch (error) {
    if (isMissingTable(error)) return [];
    throw error;
  }
}

/** Checks a write, and refuses the root workspace and workspaces that do not exist. */
async function checkTarget(db: DbClient, tenantId: string, pluginId: string): Promise<void> {
  if (!PLUGIN_ID_RE.test(pluginId)) throw new PluginHoldError("That plugin id is not valid.");
  if (tenantId === EVERY_WORKSPACE) return;
  if (!WORKSPACE_ID_RE.test(tenantId)) throw new PluginHoldError("That workspace id is not valid.");
  const rows = await db.query<{ id: string }>("SELECT id FROM tenants WHERE id = ? LIMIT 1", [tenantId]);
  if (!rows[0]) throw new PluginHoldError("That workspace was not found.", 404);
  if (tenantId === (await rootWorkspaceId(db))) {
    throw new PluginHoldError("The platform's own workspace cannot be held.");
  }
}

/** Write one hold or release, replacing the row for that workspace and plugin. */
export async function setHold(input: PluginHoldInput, setBy: string): Promise<PluginHoldRecord> {
  const db = await getControlDb();
  const tenantId = String(input.tenantId ?? "").trim();
  const pluginId = String(input.pluginId ?? "").trim();
  await checkTarget(db, tenantId, pluginId);
  const effect: HoldEffect = input.effect === "release" ? "release" : "hold";
  if (input.effect !== undefined && input.effect !== "hold" && input.effect !== "release") {
    throw new PluginHoldError("The effect must be hold or release.");
  }
  if (tenantId === EVERY_WORKSPACE && effect === "release") {
    throw new PluginHoldError("Release one workspace at a time; clear the every-workspace hold instead.");
  }
  const startsAt = asTimestamp(input.startsAt);
  const reason = plainText(input.reason, 500);
  const actionPath = safeActionPath(input.actionPath);
  const by = plainText(setBy, 300) ?? "unknown";
  const stamp = sqlTimestamp();
  await db.transaction(async (tx) => {
    await tx.run("DELETE FROM workspace_plugin_holds WHERE tenant_id = ? AND plugin_id = ?", [tenantId, pluginId]);
    await tx.run(
      `INSERT INTO workspace_plugin_holds
         (tenant_id, plugin_id, effect, starts_at, reason, action_path, set_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [tenantId, pluginId, effect, startsAt, reason, actionPath, by, stamp, stamp],
    );
  });
  const [saved] = await listHolds({ tenantId, pluginId });
  if (!saved) throw new PluginHoldError("The hold could not be saved.", 500);
  return saved;
}

/** Remove the row for that workspace (or `*`) and plugin. Returns whether one existed. */
export async function clearHold(tenantId: string, pluginId: string): Promise<boolean> {
  const db = await getControlDb();
  if (!PLUGIN_ID_RE.test(pluginId)) throw new PluginHoldError("That plugin id is not valid.");
  if (tenantId !== EVERY_WORKSPACE && !WORKSPACE_ID_RE.test(tenantId)) throw new PluginHoldError("That workspace id is not valid.");
  try {
    const changed = await db.execute("DELETE FROM workspace_plugin_holds WHERE tenant_id = ? AND plugin_id = ?", [tenantId, pluginId]);
    return changed > 0;
  } catch (error) {
    if (isMissingTable(error)) return false;
    throw error;
  }
}

/** Drop a purged workspace's rows. The `*` rows stay. */
export async function clearWorkspaceHolds(db: Pick<DbClient, "run">, tenantId: string): Promise<void> {
  try {
    await db.run("DELETE FROM workspace_plugin_holds WHERE tenant_id = ?", [tenantId]);
  } catch (error) {
    if (!isMissingTable(error)) throw error;
  }
}

/**
 * True when the plugin is active on at least one site of this workspace. Reads
 * only that workspace's sites, so it is cheap enough for a request.
 */
export async function pluginUsedInWorkspace(tenantId: string, pluginId: string): Promise<boolean> {
  if (!PLUGIN_ID_RE.test(pluginId)) throw new PluginHoldError("That plugin id is not valid.");
  if (!WORKSPACE_ID_RE.test(tenantId)) throw new PluginHoldError("That workspace id is not valid.");
  const { eachActiveSite } = await import("./connections.js");
  const { getDb } = await import("../database/db.js");
  let used = false;
  await eachActiveSite(async (siteId) => {
    if (used) return;
    const db = await getDb();
    const rows = await db
      .query<{ plugin_id: string }>("SELECT plugin_id FROM plugins WHERE site_id = ? AND plugin_id = ? AND status = 'active' LIMIT 1", [siteId, pluginId])
      .catch(() => []);
    if (rows.length > 0) used = true;
  }, { tenantId });
  return used;
}

/**
 * The workspaces where this plugin is active on at least one site, root
 * workspace left out. Sites with their own database are read there.
 */
export async function workspacesUsingPlugin(pluginId: string): Promise<string[]> {
  if (!PLUGIN_ID_RE.test(pluginId)) throw new PluginHoldError("That plugin id is not valid.");
  const db = await getControlDb();
  const rootSiteId = await installationRootSiteId(db).catch(() => null);
  const root = await rootWorkspaceId(db);
  const { activePluginsOnOtherSites } = await import("../plugins/plugin-multisite.js");
  const bySite = await activePluginsOnOtherSites(rootSiteId ?? "");
  const siteIds = [...bySite].filter(([, ids]) => ids.includes(pluginId)).map(([siteId]) => siteId);
  if (siteIds.length === 0) return [];
  const tenants = new Set<string>();
  for (let index = 0; index < siteIds.length; index += 200) {
    const chunk = siteIds.slice(index, index + 200);
    const rows = await db.query<{ tenant_id: string }>(
      `SELECT DISTINCT tenant_id FROM sites WHERE id IN (${chunk.map(() => "?").join(", ")})`,
      chunk,
    );
    for (const row of rows) if (String(row.tenant_id) !== root) tenants.add(String(row.tenant_id));
  }
  return [...tenants].sort();
}
