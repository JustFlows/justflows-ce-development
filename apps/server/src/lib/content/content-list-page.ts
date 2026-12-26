// SPDX-License-Identifier: MIT
import type { DbClient } from "../database/db.js";
import { serializeContentRow } from "./content-api.js";

/** A bound SQL parameter. */
type SqlParam = string | number | boolean | null;

/**
 * One numbered page of the admin content list (`GET /api/content?page=`),
 * with every filter of the Content screen in SQL so `total` and the status
 * tab counts are exact:
 *
 * - The visible set is what the cursor list shows without a status: this
 *   site, not trashed, the caller's type, read scope and editorial reach.
 * - `group` lists each translation group once, as the Content screen and the
 *   plugin content lists do: the entry in the site's default language, else
 *   the group's source entry (its id is the group id), else the newest one.
 * - Status, author, "updated within" and language then narrow those rows. A
 *   category or tag matches when the entry or any of its translations carries
 *   it, because terms sit on one language's entry.
 *
 * Runs on PostgreSQL and MySQL/MariaDB: plain `LIMIT ? OFFSET ?`, `COUNT`,
 * `SUM(CASE ...)` and a correlated `NOT EXISTS`, no window functions.
 */

export const CONTENT_PAGE_SIZE_DEFAULT = 50;
export const CONTENT_PAGE_SIZE_MAX = 100;
/** Deepest page a request may ask for; later pages clamp to the last one anyway. */
const MAX_PAGE = 100_000;

/** The status tabs of the Content screen. */
export type ContentStatusCounts = { all: number; published: number; draft: number; scheduled: number };

export interface ContentListPageInput {
  siteId: string;
  userId: string;
  page: number;
  pageSize: number;
  type?: string;
  /** A resolved content locale: only entries in that language, and no grouping. */
  locale?: string;
  /** `all` (or empty) for every status, `scheduled` for entries with a publish or unpublish time, else `c.status`. */
  status?: string;
  /** Only the caller's own entries. */
  mine?: boolean;
  /** `YYYY-MM-DD HH:MM:SS`: only entries updated at or after this time. */
  updatedSince?: string;
  /** A term id: entries carrying it, directly or on a translation. */
  term?: string;
  /** One row per translation group (ignored when `locale` is set). */
  group?: boolean;
  /** The site's default language, preferred as a group's row. */
  defaultLocale: string;
  /** The read scope's locales, resolved; empty for none. */
  scopeLocales?: string[];
  /** The read scope only covers the caller's own entries. */
  ownOnly?: boolean;
  /** Content types switched off for the site (#408): their entries are left out. */
  hiddenTypes?: string[];
  /** `editorialListFilter()` for no status: SQL on alias `c`, with its leading AND. */
  editorial: { sql: string; params: SqlParam[] };
  /** The working-revision column, its join, and the select's parameters (see the cursor list). */
  revisionSelect: string;
  revisionJoin: string;
  revisionParams: SqlParam[];
}

export interface ContentListPage {
  items: Array<ReturnType<typeof serializeContentRow> & { translations: Array<{ id: string; locale: string }> }>;
  total: number;
  page: number;
  pageSize: number;
  statusCounts: ContentStatusCounts;
}

/** A page number or size from the query string, clamped to its range. */
export function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const n = Math.trunc(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(n, min), max);
}

export function contentPageParams(query: { page?: unknown; pageSize?: unknown; limit?: unknown }): { page: number; pageSize: number } {
  return {
    page: clampInt(query.page, 1, 1, MAX_PAGE),
    pageSize: clampInt(query.pageSize ?? query.limit, CONTENT_PAGE_SIZE_DEFAULT, 1, CONTENT_PAGE_SIZE_MAX),
  };
}

/** A translation group's key: its group id, or the entry's own id when it has none. */
const groupKey = (alias: string) => `COALESCE(${alias}.translation_group_id, ${alias}.id)`;

/** How strongly an entry represents its group: 0 default language, 1 source entry, 2 any other. */
const groupRank = (alias: string) =>
  `CASE WHEN ${alias}.locale = ? THEN 0 WHEN ${alias}.id = ${groupKey(alias)} THEN 1 ELSE 2 END`;

/**
 * The visible set on `alias`: this site, not trashed, the type, the read
 * scope and the editorial reach. `editorial` is written on alias `c`.
 */
function visibleWhere(input: ContentListPageInput, alias: string): { sql: string; params: SqlParam[] } {
  let sql = `${alias}.site_id = ? AND ${alias}.trashed_at IS NULL`;
  const params: SqlParam[] = [input.siteId];
  if (input.type) {
    sql += ` AND ${alias}.type = ?`;
    params.push(input.type);
  }
  if (input.hiddenTypes?.length) {
    sql += ` AND ${alias}.type NOT IN (${input.hiddenTypes.map(() => "?").join(", ")})`;
    params.push(...input.hiddenTypes);
  }
  if (input.scopeLocales?.length) {
    sql += ` AND ${alias}.locale IN (${input.scopeLocales.map(() => "?").join(", ")})`;
    params.push(...input.scopeLocales);
  }
  if (input.ownOnly) {
    sql += ` AND ${alias}.author_id = ?`;
    params.push(input.userId);
  }
  sql += alias === "c" ? input.editorial.sql : input.editorial.sql.replace(/\bc\./g, `${alias}.`);
  params.push(...input.editorial.params);
  return { sql, params };
}

/** The status tab's condition on `c`, with its parameters. */
function statusCondition(status: string | undefined): { sql: string; params: SqlParam[] } {
  if (!status || status === "all") return { sql: "1 = 1", params: [] };
  if (status === "scheduled") return { sql: "(c.publish_on IS NOT NULL OR c.unpublish_on IS NOT NULL)", params: [] };
  return { sql: "c.status = ?", params: [status] };
}

/** Every condition except the status tab: visible, grouped, and the other filters. */
function filteredWhere(input: ContentListPageInput): { sql: string; params: SqlParam[] } {
  const visible = visibleWhere(input, "c");
  let sql = visible.sql;
  const params = [...visible.params];
  if (input.group && !input.locale) {
    /** No better entry of the same group is visible: this one is the group's row. */
    const other = visibleWhere(input, "o");
    sql += ` AND NOT EXISTS (SELECT 1 FROM content o WHERE ${other.sql}
      AND ${groupKey("o")} = ${groupKey("c")} AND o.id <> c.id
      AND (${groupRank("o")} < ${groupRank("c")}
        OR (${groupRank("o")} = ${groupRank("c")}
          AND (o.updated_at > c.updated_at OR (o.updated_at = c.updated_at AND o.id > c.id)))))`;
    params.push(...other.params);
    params.push(input.defaultLocale, input.defaultLocale, input.defaultLocale, input.defaultLocale);
  }
  if (input.locale) {
    sql += " AND c.locale = ?";
    params.push(input.locale);
  }
  if (input.mine) {
    sql += " AND c.author_id = ?";
    params.push(input.userId);
  }
  if (input.updatedSince) {
    sql += " AND c.updated_at >= ?";
    params.push(input.updatedSince);
  }
  if (input.term) {
    sql += ` AND ${groupKey("c")} IN (SELECT ${groupKey("t")} FROM content t JOIN content_terms ct ON ct.content_id = t.id
      WHERE t.site_id = ? AND t.trashed_at IS NULL AND ct.term_id = ?)`;
    params.push(input.siteId, input.term);
  }
  return { sql, params };
}

export async function pageContentList(db: Pick<DbClient, "query">, input: ContentListPageInput): Promise<ContentListPage> {
  const where = filteredWhere(input);
  const status = statusCondition(input.status);
  const [counts] = await db.query<Record<string, unknown>>(
    `SELECT COUNT(*) AS all_count,
            SUM(CASE WHEN c.status = 'published' THEN 1 ELSE 0 END) AS published_count,
            SUM(CASE WHEN c.status = 'draft' THEN 1 ELSE 0 END) AS draft_count,
            SUM(CASE WHEN c.publish_on IS NOT NULL OR c.unpublish_on IS NOT NULL THEN 1 ELSE 0 END) AS scheduled_count,
            SUM(CASE WHEN ${status.sql} THEN 1 ELSE 0 END) AS matched_count
       FROM content c
      WHERE ${where.sql}`,
    [...status.params, ...where.params],
  );
  const statusCounts: ContentStatusCounts = {
    all: Number(counts?.all_count ?? 0) || 0,
    published: Number(counts?.published_count ?? 0) || 0,
    draft: Number(counts?.draft_count ?? 0) || 0,
    scheduled: Number(counts?.scheduled_count ?? 0) || 0,
  };
  const total = Number(counts?.matched_count ?? 0) || 0;
  const lastPage = Math.max(1, Math.ceil(total / input.pageSize));
  const page = Math.min(input.page, lastPage);
  if (total === 0) return { items: [], total, page, pageSize: input.pageSize, statusCounts };

  const rows = await db.query<Record<string, unknown>>(
    `SELECT c.id, c.type, c.title, c.slug, c.locale, c.translation_group_id, c.excerpt, c.status,
            c.author_id, c.publish_on, c.unpublish_on, c.published_at, c.created_at, c.updated_at, c.version,
            au.display_name AS author_name,
            ${input.revisionSelect}
       FROM content c
       ${input.revisionJoin}
       LEFT JOIN users au ON au.id = c.author_id
      WHERE ${where.sql} AND ${status.sql}
      ORDER BY c.updated_at DESC, c.id DESC
      LIMIT ? OFFSET ?`,
    [...input.revisionParams, ...where.params, ...status.params, input.pageSize, (page - 1) * input.pageSize],
  );

  /** Every visible translation of the page's groups, for the language column and the home/blog badges. */
  const keys = [...new Set(rows.map((row) => String(row.translation_group_id ?? row.id)))];
  const byGroup = new Map<string, Array<{ id: string; locale: string }>>();
  if (keys.length > 0) {
    const visible = visibleWhere(input, "c");
    const siblings = await db.query<{ id: unknown; locale: unknown; translation_group_id: unknown }>(
      `SELECT c.id, c.locale, c.translation_group_id FROM content c
        WHERE ${visible.sql} AND ${groupKey("c")} IN (${keys.map(() => "?").join(", ")})
        ORDER BY c.locale, c.id`,
      [...visible.params, ...keys],
    );
    for (const row of siblings) {
      const key = String(row.translation_group_id ?? row.id);
      byGroup.set(key, [...(byGroup.get(key) ?? []), { id: String(row.id), locale: String(row.locale ?? "") }]);
    }
  }
  const items = rows.map((row) => {
    const item = serializeContentRow(row);
    return { ...item, translations: byGroup.get(String(row.translation_group_id ?? row.id)) ?? [{ id: item.id, locale: item.locale }] };
  });
  return { items, total, page, pageSize: input.pageSize, statusCounts };
}
