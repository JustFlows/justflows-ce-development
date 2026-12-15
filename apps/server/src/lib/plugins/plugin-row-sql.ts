// SPDX-License-Identifier: MIT

import type {
  PluginDatabaseDriver,
  PluginRowFindOptions,
  PluginRowIncrementOptions,
  PluginRowMatch,
  PluginRowValue,
} from "@justflows/sdk";

/** SQL for plugin row operations. Every statement is scoped to one site. */

const IDENT = /^[a-z][a-z0-9_]{0,47}$/;
const MAX_LIMIT = 500;
/** The furthest a page may start, so a numbered page cannot ask the database to skip without bound. */
export const MAX_OFFSET = 100_000;
/** Columns one text search may look through. */
const MAX_CONTAINS_COLUMNS = 8;

export type RowStatement = { sql: string; params: PluginRowValue[] };

export function quoteIdent(value: string, driver: PluginDatabaseDriver): string {
  if (!IDENT.test(value)) {
    throw new Error(`Invalid identifier "${value}"`);
  }
  return driver === "postgres" ? `"${value}"` : `\`${value}\``;
}

function entries(values: PluginRowMatch | undefined): [string, PluginRowValue][] {
  return Object.entries(values ?? {}).filter(([, value]) => value !== undefined);
}

/** `site_id = ? AND col = ? AND other IS NULL`. Throws on an invalid column. */
export function whereClause(
  siteId: string,
  where: PluginRowMatch | undefined,
  driver: PluginDatabaseDriver,
): RowStatement {
  const parts = [`${quoteIdent("site_id", driver)} = ?`];
  const params: PluginRowValue[] = [siteId];
  for (const [col, value] of entries(where)) {
    if (col === "site_id") continue;
    if (value === null) {
      parts.push(`${quoteIdent(col, driver)} IS NULL`);
    } else {
      parts.push(`${quoteIdent(col, driver)} = ?`);
      params.push(value);
    }
  }
  return { sql: parts.join(" AND "), params };
}

function requireFilter(where: PluginRowMatch | undefined, action: string): void {
  if (entries(where).every(([col]) => col === "site_id")) {
    throw new Error(`Cannot ${action} rows without a column match`);
  }
}

const RANGE_OPS = { gt: ">", gte: ">=", lt: "<", lte: "<=" } as const;

/** `col >= ? AND col < ?` for each bounded column. Throws on a null bound. */
function rangeClause(
  range: PluginRowFindOptions["range"],
  driver: PluginDatabaseDriver,
): RowStatement {
  const parts: string[] = [];
  const params: PluginRowValue[] = [];
  for (const [col, bounds] of Object.entries(range ?? {})) {
    for (const [key, op] of Object.entries(RANGE_OPS) as [keyof typeof RANGE_OPS, string][]) {
      const value = bounds?.[key];
      if (value === undefined) continue;
      if (value === null) throw new Error(`Range bound "${key}" for "${col}" cannot be null`);
      parts.push(`${quoteIdent(col, driver)} ${op} ?`);
      params.push(value);
    }
  }
  return { sql: parts.join(" AND "), params };
}

/**
 * Keyset condition for "after this row" in `orderBy` order:
 * `(a > ?) OR (a = ? AND b > ?)`, with `<` for descending columns.
 */
function afterClause(
  after: PluginRowMatch | undefined,
  orderBy: PluginRowFindOptions["orderBy"],
  driver: PluginDatabaseDriver,
): RowStatement {
  if (!after) return { sql: "", params: [] };
  const order = orderBy ?? [];
  if (order.length === 0) throw new Error("`after` needs `orderBy`");
  for (const item of order) {
    const value = after[item.column];
    if (value === undefined || value === null) {
      throw new Error(`\`after\` needs a non-null value for orderBy column "${item.column}"`);
    }
  }
  const branches: string[] = [];
  const params: PluginRowValue[] = [];
  order.forEach((item, index) => {
    const terms: string[] = [];
    for (const earlier of order.slice(0, index)) {
      terms.push(`${quoteIdent(earlier.column, driver)} = ?`);
      params.push(after[earlier.column] as PluginRowValue);
    }
    terms.push(`${quoteIdent(item.column, driver)} ${item.direction === "desc" ? "<" : ">"} ?`);
    params.push(after[item.column] as PluginRowValue);
    branches.push(`(${terms.join(" AND ")})`);
  });
  return { sql: `(${branches.join(" OR ")})`, params };
}

/** Values one `in` list may hold. */
export const MAX_IN_VALUES = 500;
/** Columns one statement may match against lists. */
const MAX_IN_COLUMNS = 4;

/**
 * `col IN (?, ?, …)` for each listed column, so a page of rows can read their
 * related rows in one statement. An empty list matches nothing (`1 = 0`).
 * Throws on a null value, too many values, or too many columns.
 */
function inClause(
  lists: PluginRowFindOptions["in"],
  driver: PluginDatabaseDriver,
): RowStatement {
  const columns = Object.entries(lists ?? {});
  if (columns.length > MAX_IN_COLUMNS) throw new Error(`\`in\` takes at most ${MAX_IN_COLUMNS} columns`);
  const parts: string[] = [];
  const params: PluginRowValue[] = [];
  for (const [col, values] of columns) {
    if (!Array.isArray(values)) throw new Error(`\`in\` for "${col}" needs a list`);
    if (values.length > MAX_IN_VALUES) throw new Error(`\`in\` for "${col}" takes at most ${MAX_IN_VALUES} values`);
    const unique = [...new Set(values)];
    if (unique.some((value) => value === null || value === undefined)) throw new Error(`\`in\` for "${col}" cannot hold null`);
    if (unique.length === 0) {
      parts.push("1 = 0");
      continue;
    }
    parts.push(`${quoteIdent(col, driver)} IN (${unique.map(() => "?").join(", ")})`);
    params.push(...unique);
  }
  return { sql: parts.join(" AND "), params };
}

/** Words one text search may hold; more are ignored. */
const MAX_CONTAINS_WORDS = 8;

/**
 * Case-insensitive text search: every word of the text must appear in one of
 * the columns, `(LOWER(a) LIKE ? OR LOWER(b) LIKE ?) AND (…)`. Words are
 * matched literally (`%`, `_` and the backslash are escaped), anywhere in the
 * value. Empty text adds no condition.
 */
function containsClause(
  contains: PluginRowFindOptions["contains"],
  driver: PluginDatabaseDriver,
): RowStatement {
  const text = (contains?.text ?? "").trim().toLowerCase().slice(0, 200);
  if (!contains || !text) return { sql: "", params: [] };
  const columns = [...new Set(contains.columns)];
  if (columns.length === 0 || columns.length > MAX_CONTAINS_COLUMNS) {
    throw new Error(`\`contains\` needs 1 to ${MAX_CONTAINS_COLUMNS} columns`);
  }
  const escape = driver === "postgres" ? " ESCAPE '\\'" : "";
  const words = [...new Set(text.split(/\s+/).filter(Boolean))].slice(0, MAX_CONTAINS_WORDS);
  const groups: string[] = [];
  const params: PluginRowValue[] = [];
  for (const word of words) {
    const pattern = `%${word.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
    groups.push(`(${columns.map((col) => `LOWER(${quoteIdent(col, driver)}) LIKE ?${escape}`).join(" OR ")})`);
    params.push(...columns.map(() => pattern));
  }
  return { sql: groups.join(" AND "), params };
}

/** The shared WHERE of `find` and `count`: site, equality, range, keyset and text search. */
function filterClause(
  siteId: string,
  where: PluginRowMatch | undefined,
  options: Pick<PluginRowFindOptions, "range" | "after" | "orderBy" | "contains" | "in"> | undefined,
  driver: PluginDatabaseDriver,
): RowStatement {
  const parts = [
    whereClause(siteId, where, driver),
    inClause(options?.in, driver),
    rangeClause(options?.range, driver),
    afterClause(options?.after, options?.orderBy, driver),
    containsClause(options?.contains, driver),
  ];
  return {
    sql: parts.map((part) => part.sql).filter(Boolean).join(" AND "),
    params: parts.flatMap((part) => part.params),
  };
}

/** How many rows match, for a total under a paged list. */
export function countRows(
  table: string,
  siteId: string,
  where: PluginRowMatch | undefined,
  options: Pick<PluginRowFindOptions, "range" | "contains" | "in"> | undefined,
  driver: PluginDatabaseDriver,
): RowStatement {
  const filter = filterClause(siteId, where, {
    ...(options?.range ? { range: options.range } : {}),
    ...(options?.contains ? { contains: options.contains } : {}),
    ...(options?.in ? { in: options.in } : {}),
  }, driver);
  return { sql: `SELECT COUNT(*) AS n FROM ${quoteIdent(table, driver)} WHERE ${filter.sql}`, params: filter.params };
}

export function selectRows(
  table: string,
  siteId: string,
  where: PluginRowMatch | undefined,
  options: PluginRowFindOptions | undefined,
  driver: PluginDatabaseDriver,
): RowStatement {
  const filter = filterClause(siteId, where, options, driver);
  const limit = Math.min(Math.max(1, Math.trunc(options?.limit ?? 100) || 100), MAX_LIMIT);
  const offset = Math.min(Math.max(0, Math.trunc(options?.offset ?? 0) || 0), MAX_OFFSET);
  if (offset && !(options?.orderBy ?? []).length) throw new Error("`offset` needs `orderBy`");
  const order = (options?.orderBy ?? []).map(
    (item) => `${quoteIdent(item.column, driver)} ${item.direction === "desc" ? "DESC" : "ASC"}`,
  );
  return {
    sql:
      `SELECT * FROM ${quoteIdent(table, driver)} WHERE ${filter.sql}` +
      (order.length ? ` ORDER BY ${order.join(", ")}` : "") +
      ` LIMIT ${limit}` +
      (offset ? ` OFFSET ${offset}` : "") +
      (options?.lock ? " FOR UPDATE" : ""),
    params: filter.params,
  };
}

/**
 * Insert one row. PostgreSQL skips a unique conflict with `ON CONFLICT DO
 * NOTHING`; MySQL and MariaDB report it as a duplicate-key error, which the
 * caller treats as "not inserted".
 */
export function insertRow(
  table: string,
  siteId: string,
  row: PluginRowMatch,
  driver: PluginDatabaseDriver,
): RowStatement {
  const values = entries({ ...row, site_id: siteId });
  const cols = values.map(([col]) => quoteIdent(col, driver));
  return {
    sql:
      `INSERT INTO ${quoteIdent(table, driver)} (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})` +
      (driver === "postgres" ? " ON CONFLICT DO NOTHING" : ""),
    params: values.map(([, value]) => value),
  };
}

export function updateRows(
  table: string,
  siteId: string,
  where: PluginRowMatch,
  values: PluginRowMatch,
  driver: PluginDatabaseDriver,
): RowStatement | null {
  requireFilter(where, "update");
  const sets = entries(values).filter(([col]) => col !== "site_id" && col !== "id");
  if (sets.length === 0) return null;
  const filter = whereClause(siteId, where, driver);
  return {
    sql:
      `UPDATE ${quoteIdent(table, driver)} SET ${sets.map(([col]) => `${quoteIdent(col, driver)} = ?`).join(", ")}` +
      ` WHERE ${filter.sql}`,
    params: [...sets.map(([, value]) => value), ...filter.params],
  };
}

export function incrementRows(
  table: string,
  siteId: string,
  where: PluginRowMatch,
  deltas: Record<string, number>,
  options: PluginRowIncrementOptions | undefined,
  driver: PluginDatabaseDriver,
): RowStatement | null {
  requireFilter(where, "increment");
  const changes = Object.entries(deltas).filter(([col]) => col !== "site_id" && col !== "id");
  for (const [col, delta] of changes) {
    if (!Number.isSafeInteger(delta)) throw new Error(`Increment for "${col}" must be an integer`);
  }
  const sets = entries(options?.set).filter(
    ([col]) => col !== "site_id" && col !== "id" && !(col in deltas),
  );
  if (changes.length === 0 && sets.length === 0) return null;
  const filter = whereClause(siteId, where, driver);
  const guards: string[] = [];
  const guardParams: PluginRowValue[] = [];
  for (const [col, min] of Object.entries(options?.min ?? {})) {
    if (!Number.isSafeInteger(min)) throw new Error(`Minimum for "${col}" must be an integer`);
    const delta = deltas[col] ?? 0;
    guards.push(`${quoteIdent(col, driver)} + ? >= ?`);
    guardParams.push(delta, min);
  }
  return {
    sql:
      `UPDATE ${quoteIdent(table, driver)} SET ` +
      [
        ...changes.map(([col]) => `${quoteIdent(col, driver)} = ${quoteIdent(col, driver)} + ?`),
        ...sets.map(([col]) => `${quoteIdent(col, driver)} = ?`),
      ].join(", ") +
      ` WHERE ${filter.sql}` +
      guards.map((guard) => ` AND ${guard}`).join(""),
    params: [
      ...changes.map(([, delta]) => delta),
      ...sets.map(([, value]) => value),
      ...filter.params,
      ...guardParams,
    ],
  };
}

export function deleteRows(
  table: string,
  siteId: string,
  where: PluginRowMatch,
  driver: PluginDatabaseDriver,
): RowStatement {
  requireFilter(where, "delete");
  const filter = whereClause(siteId, where, driver);
  return { sql: `DELETE FROM ${quoteIdent(table, driver)} WHERE ${filter.sql}`, params: filter.params };
}

/** MySQL/MariaDB duplicate key. */
export function isDuplicateKeyError(err: unknown): boolean {
  const e = err as { code?: unknown; errno?: unknown } | null;
  return e?.code === "ER_DUP_ENTRY" || e?.errno === 1062;
}

/** Deadlock or serialization failure: the whole transaction may be retried. */
export function isRetryableTransactionError(err: unknown): boolean {
  const e = err as { code?: unknown; errno?: unknown } | null;
  return (
    e?.code === "40001" ||
    e?.code === "40P01" ||
    e?.code === "ER_LOCK_DEADLOCK" ||
    e?.errno === 1213
  );
}
