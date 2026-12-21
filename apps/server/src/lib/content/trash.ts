// SPDX-License-Identifier: MIT

import { registerCoreJob } from "../jobs/core-jobs.js";
import { getDb } from "../database/db.js";
import {
  liveUploadKey,
  trashedUploadKey,
  trashedUploadKeyCandidates,
} from "../media/upload-paths.js";
import { getUploadStore, isS3UploadStore, localUploadStore } from "../media/upload-store.js";
import { getSiteSetting } from "../settings/site-settings.js";
import { auditLog } from "../security/audit-log.js";
import { moveVariantDir, removeVariantDir } from "../media/media-responsive.js";
import { notifyOnDemand } from "../static-export/on-demand-notify.js";
import { sqlTimestamp as nowSql } from "../database/sql-time.js";

export const TRASH_RETENTION_SETTING = "trash_retention_days";
export const DEFAULT_TRASH_RETENTION_DAYS = 30;
export type TrashType = "content" | "media" | "comment" | "menu";

export interface TrashItem {
  id: string;
  type: TrashType;
  label: string;
  detail: string | null;
  trashedAt: unknown;
  referenced?: boolean;
}

/**
 * Move the same key on local disk when the live store is S3.
 *
 * Switching the driver does not move historical files. Trashing only the
 * bucket would leave the public local copy in place.
 */
async function mirrorLocalMove(from: string, to: string): Promise<void> {
  const store = getUploadStore();
  if (!isS3UploadStore(store)) return;
  await localUploadStore().move(from, to).catch(() => undefined);
}

function dropPublicUploadCache(siteId: string): void {
  void import("../cdn/cdn-purge.js")
    .then((cdn) => cdn.purgeCdnCache({ siteId }))
    .catch(() => undefined);
}

export async function moveMediaStorage(storageKey: string, toTrash: boolean): Promise<void> {
  const live = liveUploadKey(storageKey);
  const trashed = trashedUploadKey(storageKey);
  if (!live || !trashed) throw new Error("Unsafe media storage key");
  const store = getUploadStore();
  if (toTrash) {
    await store.move(live, trashed);
    await mirrorLocalMove(live, trashed);
    return;
  }
  // Restore from the site's own trash, then the legacy shared one.
  for (const candidate of trashedUploadKeyCandidates(storageKey)) {
    if (await store.move(candidate, live)) {
      await mirrorLocalMove(candidate, live);
      return;
    }
  }
}

export async function trashRetentionDays(siteId: string): Promise<number> {
  const configured = await getSiteSetting<number>(siteId, TRASH_RETENTION_SETTING);
  const days = Number(configured ?? DEFAULT_TRASH_RETENTION_DAYS);
  return Number.isInteger(days) && days >= 1 && days <= 3650 ? days : DEFAULT_TRASH_RETENTION_DAYS;
}

/** Load and serialize each reference document once per operation. */
async function mediaReferenceDocuments(siteId: string): Promise<string[]> {
  const db = await getDb();
  // Inspect portable driver values: JSON casting differs between databases.
  const [content, menus] = await Promise.all([
    db.query<{ blocks: unknown; fields: unknown }>(
      "SELECT blocks, fields FROM content WHERE site_id = ?", [siteId],
    ),
    db.query<{ items: unknown }>("SELECT items FROM menus WHERE site_id = ?", [siteId]),
  ]);
  const documents: string[] = [];
  const append = (value: unknown) => documents.push(
    typeof value === "string" ? value : (JSON.stringify(value) ?? ""),
  );
  for (const row of content) { append(row.blocks); append(row.fields); }
  for (const row of menus) append(row.items);
  return documents;
}

function referencesMedia(documents: string[], url: string, storageKey: string): boolean {
  const needles = [url, storageKey].filter(Boolean);
  return documents.some((document) => needles.some((needle) => document.includes(needle)));
}

async function mediaIsReferenced(siteId: string, url: string, storageKey: string): Promise<boolean> {
  if (!url && !storageKey) return false;
  return referencesMedia(await mediaReferenceDocuments(siteId), url, storageKey);
}

export async function listTrash(siteId: string): Promise<TrashItem[]> {
  const db = await getDb();
  const [content, media, comments, menus] = await Promise.all([
    db.query<Record<string, unknown>>(
      "SELECT id, title, type, trashed_at FROM content WHERE site_id = ? AND trashed_at IS NOT NULL",
      [siteId],
    ),
    db.query<Record<string, unknown>>(
      "SELECT id, filename, mime_type, url, storage_key, trashed_at FROM media WHERE site_id = ? AND trashed_at IS NOT NULL",
      [siteId],
    ),
    db.query<Record<string, unknown>>(
      "SELECT id, author_name, body, trashed_at FROM comments WHERE site_id = ? AND trashed_at IS NOT NULL",
      [siteId],
    ),
    db.query<Record<string, unknown>>(
      "SELECT id, name, trashed_at FROM menus WHERE site_id = ? AND trashed_at IS NOT NULL",
      [siteId],
    ),
  ]);
  const documents = media.length ? await mediaReferenceDocuments(siteId) : [];
  return [
    ...content.map((row) => toTrashItem("content", row, documents)),
    ...media.map((row) => toTrashItem("media", row, documents)),
    ...comments.map((row) => toTrashItem("comment", row, documents)),
    ...menus.map((row) => toTrashItem("menu", row, documents)),
  ].sort((a, b) => String(b.trashedAt).localeCompare(String(a.trashedAt)));
}

/** One numbered page of the trash, newest first, with the totals the screen needs. */
export interface TrashPage {
  items: TrashItem[];
  total: number;
  page: number;
  pageSize: number;
  /** Trashed media still used by content or menus, across the whole trash (for the Empty trash warning). */
  referencedTotal: number;
}

/** Trash tables, the list's `type` for each, and the columns a list row needs. */
const TRASH_SOURCES = [
  { type: "content", table: "content", columns: "id, title, type, trashed_at" },
  { type: "media", table: "media", columns: "id, filename, mime_type, url, storage_key, trashed_at" },
  { type: "comment", table: "comments", columns: "id, author_name, body, trashed_at" },
  { type: "menu", table: "menus", columns: "id, name, trashed_at" },
] as const;

/**
 * A numbered page of everything in the trash, newest first. The four trash
 * tables are merged in one UNION ALL, so only the rows of this page are read
 * in full. `page` counts from 1 and moves back to the last page when it runs
 * past the end.
 */
export async function pageTrash(siteId: string, options: { page: number; pageSize?: number }): Promise<TrashPage> {
  const pageSize = Math.max(1, Math.min(Number.isFinite(options.pageSize) ? Math.floor(options.pageSize!) : 50, 200));
  const db = await getDb();
  const [counts, trashedMedia] = await Promise.all([
    Promise.all(
      TRASH_SOURCES.map((source) =>
        db.query<{ total: number | string }>(
          `SELECT COUNT(*) AS total FROM ${source.table} WHERE site_id = ? AND trashed_at IS NOT NULL`,
          [siteId],
        ),
      ),
    ),
    db.query<{ url: unknown; storage_key: unknown }>(
      "SELECT url, storage_key FROM media WHERE site_id = ? AND trashed_at IS NOT NULL",
      [siteId],
    ),
  ]);
  const total = counts.reduce((sum, rows) => sum + Number(rows[0]?.total ?? 0), 0);
  const documents = trashedMedia.length ? await mediaReferenceDocuments(siteId) : [];
  const referencedTotal = trashedMedia.filter((row) =>
    referencesMedia(documents, String(row.url ?? ""), String(row.storage_key ?? "")),
  ).length;
  const last = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(Math.max(1, Math.floor(Number(options.page)) || 1), last);
  if (!total) return { items: [], total, page, pageSize, referencedTotal };

  const union = TRASH_SOURCES.map(
    (source) => `SELECT '${source.type}' AS kind, id, trashed_at FROM ${source.table} WHERE site_id = ? AND trashed_at IS NOT NULL`,
  ).join(" UNION ALL ");
  const keys = await db.query<{ kind: string; id: unknown }>(
    `SELECT kind, id, trashed_at FROM (${union}) trash_rows ORDER BY trashed_at DESC, kind, id LIMIT ? OFFSET ?`,
    [...TRASH_SOURCES.map(() => siteId), pageSize, (page - 1) * pageSize],
  );
  const byType = new Map<string, Record<string, unknown>>();
  await Promise.all(
    TRASH_SOURCES.map(async (source) => {
      const ids = keys.filter((key) => key.kind === source.type).map((key) => String(key.id));
      if (!ids.length) return;
      const rows = await db.query<Record<string, unknown>>(
        `SELECT ${source.columns} FROM ${source.table} WHERE site_id = ? AND id IN (${ids.map(() => "?").join(", ")})`,
        [siteId, ...ids],
      );
      for (const row of rows) byType.set(`${source.type}:${String(row.id)}`, row);
    }),
  );
  const items: TrashItem[] = [];
  for (const key of keys) {
    const row = byType.get(`${key.kind}:${String(key.id)}`);
    if (row) items.push(toTrashItem(key.kind as TrashType, row, documents));
  }
  return { items, total, page, pageSize, referencedTotal };
}

/** A trash table row as the list shows it. */
function toTrashItem(type: TrashType, row: Record<string, unknown>, documents: string[]): TrashItem {
  if (type === "content") {
    return { id: String(row.id), type, label: String(row.title), detail: String(row.type), trashedAt: row.trashed_at };
  }
  if (type === "media") {
    return {
      id: String(row.id),
      type,
      label: String(row.filename),
      detail: String(row.mime_type),
      trashedAt: row.trashed_at,
      referenced: referencesMedia(documents, String(row.url), String(row.storage_key)),
    };
  }
  if (type === "comment") {
    return {
      id: String(row.id),
      type,
      label: `Comment by ${String(row.author_name)}`,
      detail: String(row.body).slice(0, 120),
      trashedAt: row.trashed_at,
    };
  }
  return { id: String(row.id), type, label: String(row.name), detail: null, trashedAt: row.trashed_at };
}

export async function restoreTrashItem(siteId: string, type: TrashType, id: string): Promise<void> {
  const db = await getDb();
  if (type === "content" || type === "menu") {
    const table = type === "content" ? "content" : "menus";
    const rows = await db.query<{ original_slug: string | null; slug: string }>(
      `SELECT original_slug, slug FROM ${table} WHERE id = ? AND site_id = ? AND trashed_at IS NOT NULL LIMIT 1`,
      [id, siteId],
    );
    const row = rows[0];
    if (!row) throw new Error("Trash item not found");
    const slug = row.original_slug ?? row.slug;
    const collision = await db.query<{ id: string }>(
      `SELECT id FROM ${table} WHERE site_id = ? AND slug = ? AND id != ? AND trashed_at IS NULL LIMIT 1`,
      [siteId, slug, id],
    );
    if (collision[0]) throw new Error(`The slug \"${slug}\" is already in use`);
    if (type === "content") {
      await db.run(
        "UPDATE content SET slug = ?, original_slug = NULL, status = COALESCE(original_status, 'draft'), original_status = NULL, trashed_at = NULL, trashed_by = NULL, updated_at = ? WHERE id = ? AND site_id = ?",
        [slug, nowSql(), id, siteId],
      );
      await (await import("../search/search-db.js")).indexSearchContent(siteId, id).catch(() => console.error("[justflows] Search index update after trash operation failed"));
      /** A restored live entry is back in lists, and its URL builds again on the next visit. */
      await notifyOnDemand((onDemand) => onDemand.noteOnDemandContentChange("updated", { contentId: id, siteId }));
    } else {
      await db.run(
        "UPDATE menus SET slug = ?, original_slug = NULL, trashed_at = NULL, trashed_by = NULL WHERE id = ? AND site_id = ?",
        [slug, id, siteId],
      );
      await (await import("../navigation/menus-db.js")).emitMenuEvent("menu.created", siteId, slug);
    }
    return;
  }
  const table = type === "media" ? "media" : "comments";
  if (type === "comment") {
    await db.run(
      "UPDATE comments SET status = COALESCE(original_status, 'pending'), original_status = NULL, trashed_at = NULL, trashed_by = NULL, updated_at = ? WHERE id = ? AND site_id = ?",
      [nowSql(), id, siteId],
    );
    await notifyOnDemand((onDemand) => onDemand.noteOnDemandCommentChange({ commentIds: [id], siteId }));
  } else {
    const rows = await db.query<{ storage_key: string }>(
      "SELECT storage_key FROM media WHERE id = ? AND site_id = ? AND trashed_at IS NOT NULL LIMIT 1",
      [id, siteId],
    );
    if (!rows[0]) throw new Error("Trash item not found");
    await moveMediaStorage(rows[0].storage_key, false);
    await moveVariantDir(siteId, id, false).catch(() => undefined);
    dropPublicUploadCache(siteId);
    await db.run(
      `UPDATE ${table} SET trashed_at = NULL, trashed_by = NULL, updated_at = ? WHERE id = ? AND site_id = ?`,
      [nowSql(), id, siteId],
    );
  }
}

export async function purgeTrashItem(
  siteId: string,
  type: TrashType,
  id: string,
  allowReferencedMedia = false,
): Promise<void> {
  const db = await getDb();
  if (type === "media") {
    const rows = await db.query<{ storage_key: string; url: string }>(
      "SELECT storage_key, url FROM media WHERE id = ? AND site_id = ? AND trashed_at IS NOT NULL LIMIT 1",
      [id, siteId],
    );
    const row = rows[0];
    if (!row) throw new Error("Trash item not found");
    if (!allowReferencedMedia && (await mediaIsReferenced(siteId, row.url, row.storage_key))) {
      throw new Error(
        "This media file is still referenced; confirm permanent deletion to continue",
      );
    }
    await db.run("DELETE FROM media WHERE id = ? AND site_id = ? AND trashed_at IS NOT NULL", [
      id,
      siteId,
    ]);
    const store = getUploadStore();
    const live = liveUploadKey(row.storage_key);
    for (const key of trashedUploadKeyCandidates(row.storage_key)) await store.delete(key);
    if (isS3UploadStore(store)) {
      const local = localUploadStore();
      if (live) await local.delete(live).catch(() => undefined);
      for (const key of trashedUploadKeyCandidates(row.storage_key)) await local.delete(key).catch(() => undefined);
    }
    await removeVariantDir(siteId, id).catch(() => undefined);
    return;
  }
  const table = type === "content" ? "content" : type === "comment" ? "comments" : "menus";
  await db.run(`DELETE FROM ${table} WHERE id = ? AND site_id = ? AND trashed_at IS NOT NULL`, [
    id,
    siteId,
  ]);
  if (type === "content") await (await import("../search/search-db.js")).indexSearchContent(siteId, id).catch(() => console.error("[justflows] Search index update after trash operation failed"));
}

export async function purgeExpiredTrash(): Promise<number> {
  const db = await getDb();
  const sites = await db.query<{ id: string }>("SELECT id FROM sites");
  let purged = 0;
  for (const site of sites) {
    const cutoffTime = Date.now() - (await trashRetentionDays(site.id)) * 86_400_000;
    const items = (await listTrash(site.id)).filter(
      (item) => new Date(String(item.trashedAt)).getTime() <= cutoffTime,
    );
    for (const item of items) {
      await purgeTrashItem(site.id, item.type, item.id, true);
      await auditLog({
        siteId: site.id,
        action: "trash.purged",
        target: item.id,
        detail: `type=${item.type}; retention=true`,
      });
      purged++;
    }
  }
  return purged;
}

export function startTrashPurgeJob(): void {
  registerCoreJob({
    name: "trash.purge-expired",
    schedule: "17 3 * * *",
    handler: async () => ({
      success: true,
      message: `Purged ${await purgeExpiredTrash()} expired items`,
    }),
  });
}
