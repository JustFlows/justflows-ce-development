// SPDX-License-Identifier: MIT

import type { PluginDatabaseDriver, PluginDatabaseTarget } from "@justflows/sdk";
import { getControlDb, getDb, runWithDatabase, type DbClient } from "../database/db.js";
import { isLocalDatabaseHost, sanitizeProbeError } from "../database/db-probe.js";
import { isMissingTableError } from "../database/schema-errors.js";
import { decryptSecret } from "../security/secret-box.js";
import { multisiteEnabled } from "../tenancy/multisite.js";
import {
  getPluginHostItem,
  PLUGIN_HOST_COLLECTION,
  PLUGIN_HOST_SCHEMA_ITEM,
  PLUGIN_HOST_SCHEMA_PASSWORD_ITEM,
} from "./plugin-kv.js";
import { withPluginDatabase } from "./plugin-database-pools.js";
import { pluginTablesHoldOtherSites } from "./plugin-schema.js";
import type { AppliedPluginSchemaMeta } from "./plugin-purge.js";

/**
 * Where a plugin's tables are for one site (justflows-ce#431).
 *
 * The main site chooses a plugin's database. That database then holds the
 * plugin's rows of every site, so its data stays apart from the core data;
 * each row carries its `site_id`. An installation whose other sites already
 * had rows in the core databases when the main site chose keeps them there
 * (`allSites` is not set), so no site loses sight of its data.
 */
export interface PluginStorage {
  tables?: string[];
  /** Absent: the site's own core database. */
  target?: PluginDatabaseTarget;
  /** The target is the main site's choice, used by this other site. */
  inherited: boolean;
  /** On the main site: the target also holds the other sites' rows. */
  allSites: boolean;
}

function parsed(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return value;
  }
}

/** What the main site recorded for this plugin, or null on the main site itself and without multisite. */
async function mainSiteRecord(pluginId: string, siteId: string): Promise<{ meta: AppliedPluginSchemaMeta; password: string } | null> {
  /** Without multisite only the main site runs. */
  if (!multisiteEnabled()) return null;
  const control = await getControlDb();
  let rows: { site_id: string; item_id: string; payload: unknown }[];
  try {
    rows = await control.query(
      `SELECT site_id, item_id, payload FROM plugin_data
        WHERE plugin_id = ? AND collection = ? AND item_id IN (?, ?)
          AND site_id = (SELECT id FROM sites WHERE status <> 'deleted' ORDER BY created_at ASC, id ASC LIMIT 1)`,
      [pluginId, PLUGIN_HOST_COLLECTION, PLUGIN_HOST_SCHEMA_ITEM, PLUGIN_HOST_SCHEMA_PASSWORD_ITEM],
    );
  } catch (error) {
    if (isMissingTableError(error)) return null;
    throw error;
  }
  const item = (id: string) => rows.find((row) => row.item_id === id);
  const schema = item(PLUGIN_HOST_SCHEMA_ITEM);
  if (!schema || String(schema.site_id) === siteId) return null;
  const meta = parsed(schema.payload) as AppliedPluginSchemaMeta | null;
  if (!meta) return null;
  return { meta, password: String(parsed(item(PLUGIN_HOST_SCHEMA_PASSWORD_ITEM)?.payload) ?? "") };
}

/** The main site's database for this plugin when it holds every site's rows, else null. */
async function sharedTarget(pluginId: string, siteId: string): Promise<{ tables: string[]; target: PluginDatabaseTarget } | null> {
  const record = await mainSiteRecord(pluginId, siteId);
  if (!record?.meta.target || record.meta.allSites !== true) return null;
  return { tables: record.meta.tables, target: { ...record.meta.target, password: decryptSecret(record.password) } };
}

/**
 * Whether this site's workspace database may get the plugin's tables now: the
 * main site has set the plugin up, its rows belong in the core databases, and
 * this workspace's database was added after that.
 */
export async function workspaceMayCreateTables(pluginId: string, siteId: string): Promise<boolean> {
  if ((await getDb()) === (await getControlDb())) return false;
  const record = await mainSiteRecord(pluginId, siteId);
  return Boolean(record && record.meta.tables.length > 0 && record.meta.allSites !== true);
}

/** The database that holds this site's rows of the plugin. Throws when that cannot be read. */
export async function resolvePluginStorage(pluginId: string, siteId: string): Promise<PluginStorage> {
  const own = await getPluginHostItem<AppliedPluginSchemaMeta>(pluginId, siteId, PLUGIN_HOST_SCHEMA_ITEM);
  if (own?.target) {
    const stored = await getPluginHostItem<string>(pluginId, siteId, PLUGIN_HOST_SCHEMA_PASSWORD_ITEM);
    return {
      tables: own.tables,
      target: { ...own.target, password: decryptSecret(stored ?? "") },
      inherited: false,
      allSites: own.allSites === true,
    };
  }
  const shared = await sharedTarget(pluginId, siteId);
  if (shared) return { ...shared, inherited: true, allSites: false };
  return { tables: own?.tables, inherited: false, allSites: false };
}

/** True when another site than `siteId` has rows in the plugin's tables on `target`. */
export async function targetHoldsOtherSites(pluginId: string, siteId: string, target: PluginDatabaseTarget): Promise<boolean> {
  return withPluginDatabase(target, (db) => pluginTablesHoldOtherSites(db, pluginId, siteId, target.driver));
}

function sameDatabase(a: Omit<PluginDatabaseTarget, "password">, b: Omit<PluginDatabaseTarget, "password">): boolean {
  const host = (value: string) => (isLocalDatabaseHost(value) ? "localhost" : value.trim().toLowerCase());
  return a.driver === b.driver && host(a.host) === host(b.host) && Number(a.port) === Number(b.port) && a.database === b.database;
}

function installationDriver(): PluginDatabaseDriver {
  return (process.env.DB_DRIVER as PluginDatabaseDriver | undefined) || "mysql";
}

/** Run on the installation database and on every workspace database; one that cannot be read throws. */
async function onEveryCoreDatabase<T>(fn: (db: DbClient) => Promise<T>): Promise<T[]> {
  const { runAcrossDatabasesStrict } = await import("../tenancy/connections.js");
  return runWithDatabase(await getControlDb(), () => runAcrossDatabasesStrict(async () => fn(await getDb())));
}

/**
 * Whether the database the main site is about to use holds the rows of every
 * site. Refuses a change that would leave other sites' rows behind.
 */
export async function planPluginStorage(
  pluginId: string,
  rootSiteId: string,
  target: PluginDatabaseTarget | undefined,
): Promise<{ ok: true; allSites: boolean } | { ok: false; error: string }> {
  const previous = await resolvePluginStorage(pluginId, rootSiteId);
  const unchanged = Boolean(previous.target && target && sameDatabase(previous.target, target));
  if (unchanged && previous.allSites) return { ok: true, allSites: true };

  if (previous.target && previous.allSites) {
    let occupied = false;
    try {
      occupied = await targetHoldsOtherSites(pluginId, rootSiteId, previous.target);
    } catch (error) {
      /** The old database is lost. Its rows cannot be moved, and refusing would block a recovery. */
      console.warn("[justflows] the previous plugin database cannot be read:", JSON.stringify(sanitizeProbeError(error)));
    }
    if (occupied) {
      return {
        ok: false,
        error: "Other sites keep their data for this plugin in the current database. Move their rows to the new database first, or keep using this one.",
      };
    }
  }
  if (!target) return { ok: true, allSites: false };
  if (!multisiteEnabled()) {
    /** Decided again on the first start with multisite on, when other sites can have rows. */
    return { ok: true, allSites: false };
  }

  try {
    const occupied = await onEveryCoreDatabase((db) => pluginTablesHoldOtherSites(db, pluginId, rootSiteId, installationDriver()));
    return { ok: true, allSites: !occupied.includes(true) };
  } catch (error) {
    /** Unknown is not "no rows": an existing choice stays as it was, a new one waits. */
    if (unchanged) return { ok: true, allSites: false };
    return { ok: false, error: `Could not check the other sites' databases for data of this plugin: ${sanitizeProbeError(error)}` };
  }
}
