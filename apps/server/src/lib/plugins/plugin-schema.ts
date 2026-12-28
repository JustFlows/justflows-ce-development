// SPDX-License-Identifier: MIT

import type {
  PluginColumnType,
  PluginDatabaseDriver,
  PluginDatabaseTarget,
  PluginSchemaApplyResult,
  PluginSchemaColumn,
  PluginSchemaTable,
} from "@justflows/sdk";
import { PG_UTC_TIMESTAMP, type DbClient } from "../database/db.js";
import { isIgnorableMigrationError } from "../database/run-migrations.js";
import { isLocalDatabaseHost, sanitizeProbeError } from "../database/db-probe.js";
import { mysqlTransport } from "../database/mysql-transport.js";

const IDENT = /^[a-z][a-z0-9_]{0,47}$/;

export function pluginTablePrefix(pluginId: string): string {
  const last = pluginId.split(".").pop() ?? pluginId;
  const slug = last.replace(/-/g, "_");
  if (!IDENT.test(slug)) {
    throw new Error(`Plugin "${pluginId}" cannot own schema tables — slug "${slug}" is not a safe identifier.`);
  }
  return slug;
}

export function pluginTableName(pluginId: string, table: string): string {
  return `${pluginTablePrefix(pluginId)}_${assertIdent("table", table)}`;
}

function assertIdent(kind: string, value: string): string {
  if (!IDENT.test(value)) {
    throw new Error(`Invalid ${kind} "${value}". Use a lowercase letter followed by letters, digits, or underscores.`);
  }
  return value;
}

function quoteIdent(value: string, driver: PluginDatabaseDriver): string {
  const name = assertIdent("identifier", value);
  return driver === "postgres" ? `"${name}"` : `\`${name}\``;
}

/** True when `tableName` is `{pluginSlug}_…` and a safe identifier. */
export function isPluginOwnedTable(pluginId: string, tableName: string): boolean {
  const prefix = pluginTablePrefix(pluginId);
  if (!IDENT.test(tableName)) return false;
  return tableName.startsWith(`${prefix}_`) && tableName.length > prefix.length + 1;
}

/**
 * LIKE pattern for plugin-owned tables. `!` is the ESCAPE character, so a
 * prefix of `hello_world` matches `hello_world_*` and not `helloXworld_*`.
 */
export function pluginOwnedTableLikePattern(pluginId: string): string {
  return `${pluginTablePrefix(pluginId)}!_%`;
}

export function compileDropPluginTables(
  pluginId: string,
  tableNames: string[],
  driver: PluginDatabaseDriver,
): string[] {
  const owned = tableNames.filter((name) => isPluginOwnedTable(pluginId, name));
  if (owned.length === 0) return [];
  if (driver === "postgres") {
    const quoted = owned.map((name) => quoteIdent(name, driver));
    return [`DROP TABLE IF EXISTS ${quoted.join(", ")} CASCADE`];
  }
  return [
    "SET FOREIGN_KEY_CHECKS=0",
    ...owned.map((name) => `DROP TABLE IF EXISTS ${quoteIdent(name, driver)}`),
    "SET FOREIGN_KEY_CHECKS=1",
  ];
}

function asTableName(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof Buffer !== "undefined" && Buffer.isBuffer(value)) return value.toString("utf8");
  return "";
}

function tableNameFromRow(row: Record<string, unknown>): string {
  const value = row.table_name ?? row.TABLE_NAME ?? row.tablename ?? Object.values(row)[0];
  return asTableName(value);
}

export async function listPluginOwnedTables(
  db: Pick<DbClient, "query">,
  pluginId: string,
  driver: PluginDatabaseDriver,
  strict = false,
): Promise<string[]> {
  const fromSchema = async (): Promise<string[]> => {
    const pattern = pluginOwnedTableLikePattern(pluginId);
    const sql =
      driver === "postgres"
        ? "SELECT tablename AS table_name FROM pg_catalog.pg_tables WHERE schemaname = current_schema() AND tablename LIKE ? ESCAPE '!'"
        : "SELECT TABLE_NAME AS table_name FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_TYPE = 'BASE TABLE' AND TABLE_NAME LIKE ? ESCAPE '!'";
    const rows = await db.query<Record<string, unknown>>(sql, [pattern]);
    return rows.map(tableNameFromRow).filter((name) => isPluginOwnedTable(pluginId, name));
  };

  try {
    const names = await fromSchema();
    if (names.length > 0 || driver === "postgres") return names;
  } catch (error) {
    if (strict) throw error;
    if (driver === "postgres") return [];
  }

  /**
   * Plain `SHOW TABLES`, filtered here. MariaDB refuses `SHOW TABLES LIKE ?` as a prepared
   * statement, which failed the purge of any workspace holding a plugin without tables; this
   * form takes no parameter and builds no SQL from the plugin id.
   */
  pluginTablePrefix(pluginId);
  const rows = await db.query<Record<string, unknown>>("SHOW TABLES");
  return rows.map(tableNameFromRow).filter((name) => isPluginOwnedTable(pluginId, name));
}

async function tableHasSiteId(
  db: Pick<DbClient, "query">,
  tableName: string,
  driver: PluginDatabaseDriver,
  strict = false,
): Promise<boolean> {
  try {
    const sql =
      driver === "postgres"
        ? "SELECT column_name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = ? AND column_name = 'site_id' LIMIT 1"
        : "SELECT COLUMN_NAME AS column_name FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = 'site_id' LIMIT 1";
    const rows = await db.query<Record<string, unknown>>(sql, [tableName]);
    return rows.length > 0;
  } catch (error) {
    if (strict) throw error;
    return false;
  }
}

/** True when a site other than `siteId` has rows in one of the plugin's tables. Throws when a table cannot be read. */
export async function pluginTablesHoldOtherSites(
  db: Pick<DbClient, "query">,
  pluginId: string,
  siteId: string,
  driver: PluginDatabaseDriver,
): Promise<boolean> {
  for (const name of await listPluginOwnedTables(db, pluginId, driver, true)) {
    if (!(await tableHasSiteId(db, name, driver, true))) continue;
    const rows = await db.query<Record<string, unknown>>(
      `SELECT 1 AS found FROM ${quoteIdent(name, driver)} WHERE ${quoteIdent("site_id", driver)} <> ? LIMIT 1`,
      [siteId],
    );
    if (rows.length > 0) return true;
  }
  return false;
}

/** Delete one site's rows. Tables that have no `site_id` column are left untouched. */
export async function deletePluginSiteRows(
  db: Pick<DbClient, "run" | "query">,
  pluginId: string,
  siteId: string,
  driver: PluginDatabaseDriver,
  knownTables: string[] = [],
  strict = false,
): Promise<string[]> {
  let tables: string[] = [];
  try {
    tables = await listPluginOwnedTables(db, pluginId, driver, strict);
  } catch (error) {
    if (strict) throw error;
    tables = [];
  }
  if (tables.length === 0) {
    tables = knownTables.filter((name) => isPluginOwnedTable(pluginId, name));
  }
  const cleared: string[] = [];
  for (const name of tables) {
    if (!isPluginOwnedTable(pluginId, name)) continue;
    if (!(await tableHasSiteId(db, name, driver, strict))) continue;
    await db.run(
      `DELETE FROM ${quoteIdent(name, driver)} WHERE ${quoteIdent("site_id", driver)} = ?`,
      [siteId],
    );
    cleared.push(name);
  }
  return cleared;
}

export async function dropPluginOwnedTables(
  db: Pick<DbClient, "run" | "query">,
  pluginId: string,
  driver: PluginDatabaseDriver,
  knownTables: string[] = [],
): Promise<string[]> {
  let tables: string[] = [];
  try {
    tables = await listPluginOwnedTables(db, pluginId, driver);
  } catch {
    tables = [];
  }
  if (tables.length === 0) {
    tables = knownTables.filter((name) => isPluginOwnedTable(pluginId, name));
  }
  for (const statement of compileDropPluginTables(pluginId, tables, driver)) {
    try {
      await db.run(statement);
    } catch (err) {
      if (statement.startsWith("SET FOREIGN_KEY_CHECKS")) continue;
      throw err;
    }
  }
  return tables;
}

function sqlType(column: PluginSchemaColumn, driver: PluginDatabaseDriver): string {
  const type: PluginColumnType = column.type;
  if (type === "varchar") {
    const length = column.length && column.length > 0 ? Math.min(column.length, 2048) : 255;
    return `VARCHAR(${length})`;
  }
  if (driver === "postgres") {
    if (type === "uuid") return "UUID";
    if (type === "json") return "JSONB";
    if (type === "boolean") return "BOOLEAN";
    if (type === "timestamptz") return "TIMESTAMPTZ";
    if (type === "bigint") return "BIGINT";
    if (type === "int") return "INTEGER";
    return "TEXT";
  }
  if (type === "uuid") return "CHAR(36)";
  if (type === "json") return "JSON";
  if (type === "boolean") return "TINYINT(1)";
  if (type === "timestamptz") return "DATETIME";
  if (type === "bigint") return "BIGINT";
  if (type === "int") return "INT";
  return "TEXT";
}

function columnSql(column: PluginSchemaColumn, driver: PluginDatabaseDriver): string {
  const name = quoteIdent(column.name, driver);
  const parts = [`${name} ${sqlType(column, driver)}`];
  if (column.primary) {
    parts.push("PRIMARY KEY");
  } else {
    if (column.notNull) parts.push("NOT NULL");
    if (column.unique) parts.push("UNIQUE");
  }
  return parts.join(" ");
}

export function compilePluginSchema(
  pluginId: string,
  tables: PluginSchemaTable[],
  driver: PluginDatabaseDriver,
): { tableName: string; sql: string[] }[] {
  const prefix = pluginTablePrefix(pluginId);
  return tables.map((table) => {
    const name = assertIdent("table", table.name);
    const tableName = `${prefix}_${name}`;
    const quotedTable = quoteIdent(tableName, driver);
    if (table.columns.length === 0) {
      throw new Error(`Table "${table.name}" must declare at least one column.`);
    }
    const columns = table.columns.map((column) => columnSql(column, driver));
    const extras: string[] = [];
    for (const index of table.indexes ?? []) {
      const indexName = assertIdent("index", index.name);
      const cols = index.columns.map((col) => quoteIdent(col, driver));
      const quotedIndex = quoteIdent(`idx_${tableName}_${indexName}`, driver);
      if (driver === "postgres") {
        extras.push(
          `CREATE ${index.unique ? "UNIQUE " : ""}INDEX IF NOT EXISTS ${quotedIndex} ON ${quotedTable} (${cols.join(", ")})`,
        );
      } else {
        columns.push(`${index.unique ? "UNIQUE " : ""}KEY ${quotedIndex} (${cols.join(", ")})`);
      }
    }
    const body = columns.join(",\n  ");
    const create =
      driver === "postgres"
        ? `CREATE TABLE IF NOT EXISTS ${quotedTable} (\n  ${body}\n)`
        : `CREATE TABLE IF NOT EXISTS ${quotedTable} (\n  ${body}\n) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`;
    return { tableName, sql: [create, ...extras] };
  });
}

/** Columns and index names an existing plugin table already has. */
export interface ExistingPluginTable {
  columns: Set<string>;
  indexes: Set<string>;
}

export interface PluginTableUpgrade {
  tableName: string;
  /** `ALTER TABLE … ADD COLUMN` statements; run before the table's indexes. */
  columns: string[];
  /** `CREATE INDEX` statements for declared indexes the table lacks. */
  indexes: string[];
  columnNames: string[];
  indexNames: string[];
}

/**
 * Statements that bring tables that already exist up to their declaration.
 * Only additions: a declared column the table lacks is added as nullable, with
 * no UNIQUE constraint (existing rows have no value for it; declare a unique
 * index instead), and a declared index it lacks is created. Changed types,
 * removed columns, and removed indexes are left alone.
 * PostgreSQL indexes already use `CREATE INDEX IF NOT EXISTS` on every apply.
 */
export function compilePluginSchemaUpgrade(
  pluginId: string,
  tables: PluginSchemaTable[],
  driver: PluginDatabaseDriver,
  existing: Map<string, ExistingPluginTable>,
): PluginTableUpgrade[] {
  const prefix = pluginTablePrefix(pluginId);
  const upgrades: PluginTableUpgrade[] = [];
  for (const table of tables) {
    const tableName = `${prefix}_${assertIdent("table", table.name)}`;
    const current = existing.get(tableName);
    if (!current) continue;
    const quotedTable = quoteIdent(tableName, driver);
    const upgrade: PluginTableUpgrade = { tableName, columns: [], indexes: [], columnNames: [], indexNames: [] };
    for (const column of table.columns) {
      if (current.columns.has(column.name)) continue;
      if (column.primary) {
        throw new Error(`Table "${tableName}" exists without its primary key column "${column.name}"; it cannot be added.`);
      }
      upgrade.columns.push(
        `ALTER TABLE ${quotedTable} ADD COLUMN ${quoteIdent(column.name, driver)} ${sqlType(column, driver)}`,
      );
      upgrade.columnNames.push(column.name);
    }
    if (driver !== "postgres") {
      for (const index of table.indexes ?? []) {
        const indexName = `idx_${tableName}_${assertIdent("index", index.name)}`;
        if (current.indexes.has(indexName)) continue;
        const cols = index.columns.map((col) => quoteIdent(col, driver));
        upgrade.indexes.push(
          `CREATE ${index.unique ? "UNIQUE " : ""}INDEX ${quoteIdent(indexName, driver)} ON ${quotedTable} (${cols.join(", ")})`,
        );
        upgrade.indexNames.push(indexName);
      }
    }
    if (upgrade.columns.length > 0 || upgrade.indexes.length > 0) upgrades.push(upgrade);
  }
  return upgrades;
}

function rowText(row: Record<string, unknown>, ...keys: string[]): string {
  for (const key of keys) {
    if (row[key] !== undefined) return asTableName(row[key]);
  }
  return "";
}

/** Columns and indexes of this plugin's existing tables, in two queries. */
export async function readExistingPluginTables(
  db: Pick<DbClient, "query">,
  pluginId: string,
  driver: PluginDatabaseDriver,
): Promise<Map<string, ExistingPluginTable>> {
  const pattern = pluginOwnedTableLikePattern(pluginId);
  const columnsSql =
    driver === "postgres"
      ? "SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name LIKE ? ESCAPE '!'"
      : "SELECT TABLE_NAME AS table_name, COLUMN_NAME AS column_name FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME LIKE ? ESCAPE '!'";
  const indexesSql =
    driver === "postgres"
      ? "SELECT tablename AS table_name, indexname AS index_name FROM pg_catalog.pg_indexes WHERE schemaname = current_schema() AND tablename LIKE ? ESCAPE '!'"
      : "SELECT DISTINCT TABLE_NAME AS table_name, INDEX_NAME AS index_name FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME LIKE ? ESCAPE '!'";
  const existing = new Map<string, ExistingPluginTable>();
  const entry = (name: string): ExistingPluginTable => {
    let found = existing.get(name);
    if (!found) {
      found = { columns: new Set(), indexes: new Set() };
      existing.set(name, found);
    }
    return found;
  };
  for (const row of await db.query<Record<string, unknown>>(columnsSql, [pattern])) {
    const name = rowText(row, "table_name", "TABLE_NAME");
    if (isPluginOwnedTable(pluginId, name)) entry(name).columns.add(rowText(row, "column_name", "COLUMN_NAME"));
  }
  for (const row of await db.query<Record<string, unknown>>(indexesSql, [pattern])) {
    const name = rowText(row, "table_name", "TABLE_NAME");
    if (existing.has(name)) entry(name).indexes.add(rowText(row, "index_name", "INDEX_NAME"));
  }
  return existing;
}

/** A concurrent apply already added it. Duplicate data under a new unique index is not ignored. */
function isAlreadyApplied(err: unknown): boolean {
  const msg = String(err).toLowerCase();
  return msg.includes("duplicate column") || msg.includes("duplicate key name") || msg.includes("already exists");
}

export async function applyCompiledSchema(
  db: Pick<DbClient, "run">,
  compiled: { tableName: string; sql: string[] }[],
  upgrades: PluginTableUpgrade[] = [],
): Promise<string[]> {
  const byTable = new Map(upgrades.map((upgrade) => [upgrade.tableName, upgrade]));
  const created: string[] = [];
  for (const table of compiled) {
    const upgrade = byTable.get(table.tableName);
    // CREATE TABLE first, then missing columns, then indexes that may use them.
    const statements = [
      ...table.sql.slice(0, 1),
      ...(upgrade?.columns ?? []),
      ...table.sql.slice(1),
      ...(upgrade?.indexes ?? []),
    ];
    for (const statement of statements) {
      try {
        await db.run(statement);
      } catch (err) {
        const added = upgrade && (upgrade.columns.includes(statement) || upgrade.indexes.includes(statement));
        if (added ? !isAlreadyApplied(err) : !isIgnorableMigrationError(err)) throw err;
      }
    }
    created.push(table.tableName);
  }
  return created;
}

export async function openTargetDatabase(target: PluginDatabaseTarget): Promise<DbClient> {
  const { useSsl, rejectUnauthorized } = {
    useSsl: target.ssl ?? !isLocalDatabaseHost(target.host),
    rejectUnauthorized: target.rejectUnauthorized ?? true,
  };
  if (target.driver === "postgres") {
    const { default: postgres } = await import("postgres");
    const url = `postgres://${encodeURIComponent(target.username)}:${encodeURIComponent(target.password)}@${target.host}:${target.port}/${target.database}`;
    const sql = postgres(url, {
      max: 1,
      types: { utcTimestamp: PG_UTC_TIMESTAMP },
      ssl: useSsl ? { rejectUnauthorized } : false,
    });
    return {
      run: async (query, params = []) => {
        let i = 0;
        const pgQuery = query.replace(/\?/g, () => `$${++i}`);
        await sql.unsafe(pgQuery, params as Parameters<typeof sql.unsafe>[1]);
      },
      query: async <T>(query: string, params: (string | number | boolean | null)[] = []) => {
        let i = 0;
        const pgQuery = query.replace(/\?/g, () => `$${++i}`);
        const rows = await sql.unsafe(pgQuery, params as Parameters<typeof sql.unsafe>[1]);
        return rows as unknown as T[];
      },
      execute: async (query, params = []) => {
        let i = 0;
        const pgQuery = query.replace(/\?/g, () => `$${++i}`);
        const rows = await sql.unsafe(pgQuery, params as Parameters<typeof sql.unsafe>[1]);
        return Number((rows as { count?: number }).count ?? 0);
      },
      transaction: async (fn) => {
        const value = await sql.begin(async (txSql) => {
          const exec = (query: string, params: (string | number | boolean | null)[]) => {
            let i = 0;
            const pgQuery = query.replace(/\?/g, () => `$${++i}`);
            return txSql.unsafe(pgQuery, params as Parameters<typeof txSql.unsafe>[1]);
          };
          return fn({
            run: async (query, params = []) => {
              await exec(query, params);
            },
            query: async <T>(query: string, params: (string | number | boolean | null)[] = []) =>
              (await exec(query, params)) as unknown as T[],
            execute: async (query, params = []) =>
              Number(((await exec(query, params)) as { count?: number }).count ?? 0),
          });
        });
        return value as Awaited<ReturnType<typeof fn>>;
      },
      close: () => sql.end({ timeout: 2 }),
    };
  }
  const mysql = await import("mysql2/promise");
  const conn = await mysql.createConnection({
    host: target.host,
    port: target.port,
    user: target.username,
    password: target.password,
    database: target.database,
    timezone: "Z",
    ...mysqlTransport(useSsl, rejectUnauthorized),
  });
  return {
    run: async (query, params = []) => {
      if (params.length === 0) {
        await conn.query(query);
        return;
      }
      await conn.execute(query, params);
    },
    query: async <T>(query: string, params: (string | number | boolean | null)[] = []) => {
      const [rows] =
        params.length === 0 ? await conn.query(query) : await conn.execute(query, params);
      return rows as T[];
    },
    execute: async (query, params = []) => {
      const [result] = await conn.execute(query, params);
      return Number((result as { affectedRows?: number }).affectedRows ?? 0);
    },
    // One connection per handle, so a transaction owns it until it ends.
    transaction: async (fn) => {
      await conn.beginTransaction();
      try {
        const value = await fn({
          run: async (query, params = []) => {
            await conn.execute(query, params);
          },
          query: async <T>(query: string, params: (string | number | boolean | null)[] = []) => {
            const [rows] = await conn.execute(query, params);
            return rows as T[];
          },
          execute: async (query, params = []) => {
            const [result] = await conn.execute(query, params);
            return Number((result as { affectedRows?: number }).affectedRows ?? 0);
          },
        });
        await conn.commit();
        return value;
      } catch (err) {
        await conn.rollback();
        throw err;
      }
    },
    close: async () => {
      await conn.end();
    },
  };
}

export async function applyPluginSchema(options: {
  pluginId: string;
  tables: PluginSchemaTable[];
  target?: PluginDatabaseTarget;
  allowRemote: boolean;
  rebuild?: string[];
}): Promise<PluginSchemaApplyResult> {
  try {
    const driver: PluginDatabaseDriver = options.target?.driver
      ?? ((process.env.DB_DRIVER as PluginDatabaseDriver | undefined) || "mysql");
    const compiled = compilePluginSchema(options.pluginId, options.tables, driver);
    let db: DbClient;
    let close = false;
    if (options.target) {
      if (!isLocalDatabaseHost(options.target.host) && !options.allowRemote) {
        return {
          ok: false,
          tables: [],
          error: `Plugin "${options.pluginId}" cannot create tables on a remote database without the "network:outbound" permission.`,
        };
      }
      db = await openTargetDatabase(options.target);
      close = true;
    } else {
      const { getDb } = await import("../database/db.js");
      db = await getDb();
    }
    try {
      if (options.rebuild?.length) {
        const rebuildNames = options.rebuild.map((name) => pluginTableName(options.pluginId, name));
        for (const statement of compileDropPluginTables(options.pluginId, rebuildNames, driver)) {
          try {
            await db.run(statement);
          } catch (err) {
            if (statement.startsWith("SET FOREIGN_KEY_CHECKS")) continue;
            if (!isIgnorableMigrationError(err)) throw err;
          }
        }
      }
      const upgrades = compilePluginSchemaUpgrade(
        options.pluginId,
        options.tables,
        driver,
        await readExistingPluginTables(db, options.pluginId, driver),
      );
      const tables = await applyCompiledSchema(db, compiled, upgrades);
      const columnsAdded = upgrades.flatMap((u) => u.columnNames.map((name) => `${u.tableName}.${name}`));
      const indexesAdded = upgrades.flatMap((u) => u.indexNames);
      return {
        ok: true,
        tables,
        ...(columnsAdded.length > 0 ? { columnsAdded } : {}),
        ...(indexesAdded.length > 0 ? { indexesAdded } : {}),
      };
    } finally {
      if (close) await db.close();
    }
  } catch (err) {
    return { ok: false, tables: [], error: sanitizeProbeError(err) };
  }
}

export async function dropPluginSchema(options: {
  pluginId: string;
  tables?: PluginSchemaTable[];
  target?: PluginDatabaseTarget;
  allowRemote: boolean;
  knownTables?: string[];
}): Promise<PluginSchemaApplyResult> {
  try {
    const driver: PluginDatabaseDriver = options.target?.driver
      ?? ((process.env.DB_DRIVER as PluginDatabaseDriver | undefined) || "mysql");
    const known = options.tables?.length
      ? compilePluginSchema(options.pluginId, options.tables, driver).map((table) => table.tableName)
      : (options.knownTables ?? []);
    let db: DbClient;
    let close = false;
    if (options.target) {
      if (!isLocalDatabaseHost(options.target.host) && !options.allowRemote) {
        return {
          ok: false,
          tables: [],
          error: `Plugin "${options.pluginId}" cannot drop tables on a remote database without the "network:outbound" permission.`,
        };
      }
      db = await openTargetDatabase(options.target);
      close = true;
    } else {
      const { getDb } = await import("../database/db.js");
      db = await getDb();
    }
    try {
      const tables = await dropPluginOwnedTables(db, options.pluginId, driver, known);
      return { ok: true, tables };
    } finally {
      if (close) await db.close();
    }
  } catch (err) {
    return { ok: false, tables: [], error: sanitizeProbeError(err) };
  }
}
