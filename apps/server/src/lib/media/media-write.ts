// SPDX-License-Identifier: MIT

import { withSiteStorageLock, enforceStorageGrowth } from "../storage/storage-quota.js";

import { randomUUID } from "node:crypto";
import { getDb } from "../database/db.js";
import { getUploadStore, readUpload } from "./upload-store.js";
import { contentMatchesMimeType } from "./file-type.js";
import { checkLibraryQuota, formatMb } from "./media-quota.js";
import { createKeyedLock } from "../security/upload-admission.js";
import { isRasterImageMimeType } from "@justflows/media";
import { moveMediaStorage } from "../content/trash.js";
import { auditLog } from "../security/audit-log.js";
import {
  derivativeBytes,
  generateAndStoreVariants,
  createPhaseTimer,
  moveVariantDir,
  variantBudgetFor,
  type PhaseTimer,
  type MediaDerivatives,
} from "./media-responsive.js";
import { sqlTimestamp as now } from "../database/sql-time.js";

/**
 * Shared media-library write logic behind both `routes/media.ts` (cookie auth)
 * and the federated management API. The multipart parsing stays with the
 * callers; this module validates the bytes, enforces the quota, writes the file
 * and the row, and moves storage to trash on delete.
 */

export const MEDIA_ALLOWED_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp",
  "image/avif",
  "image/x-icon",
  "image/vnd.microsoft.icon",
  "image/ico",
  "application/pdf",
  "video/mp4",
  "video/webm",
  "audio/mpeg",
  "audio/ogg",
  "font/woff2",
  "font/woff",
]);

const MIME_TO_EXT: Record<string, string> = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/gif": ".gif",
  "image/webp": ".webp",
  "image/avif": ".avif",
  "image/x-icon": ".ico",
  "image/vnd.microsoft.icon": ".ico",
  "image/ico": ".ico",
  "application/pdf": ".pdf",
  "video/mp4": ".mp4",
  "video/webm": ".webm",
  "audio/mpeg": ".mp3",
  "audio/ogg": ".ogg",
  "font/woff2": ".woff2",
  "font/woff": ".woff",
};

export interface MediaActor {
  siteId: string;
  userId: string;
  role?: string;
  ip?: string | null;
  userAgent?: string | null;
}

export interface MediaItem {
  id: unknown;
  filename: unknown;
  mimeType: unknown;
  sizeBytes: unknown;
  url: unknown;
  altText: unknown;
  caption: unknown;
  width: unknown;
  height: unknown;
  focalX?: number | null;
  focalY?: number | null;
  hasVariants?: boolean;
  variantsPending?: boolean;
  uploadedAt: unknown;
}

/** Media kinds the library can be filtered to, by MIME type prefix. */
export const MEDIA_LIST_KINDS = ["image", "video", "audio"] as const;
export type MediaListKind = (typeof MEDIA_LIST_KINDS)[number];

export function isMediaListKind(value: unknown): value is MediaListKind {
  return typeof value === "string" && (MEDIA_LIST_KINDS as readonly string[]).includes(value);
}

/**
 * The newest media items, optionally only one kind. Filtering happens in the
 * query, so a picker for videos still finds them on a site whose recent
 * uploads are all images.
 */
export async function listMediaItems(siteId: string, limit: number, kind?: MediaListKind): Promise<MediaItem[]> {
  const bounded = Math.max(1, Math.min(Number.isFinite(limit) ? Math.floor(limit) : 40, 200));
  const rows = await (
    await getDb()
  ).query<Record<string, unknown>>(
    `SELECT ${MEDIA_LIST_COLUMNS} FROM media WHERE site_id = ? AND trashed_at IS NULL${kind ? " AND mime_type LIKE ?" : ""} ORDER BY uploaded_at DESC LIMIT ?`,
    kind ? [siteId, `${kind}/%`, bounded] : [siteId, bounded],
  );
  return rows.map(toMediaItem);
}

/** One numbered page of the media library, with the total of the whole library (or of one kind). */
export interface MediaPage {
  items: MediaItem[];
  total: number;
  page: number;
  pageSize: number;
}

/**
 * A numbered page of media items, newest first. `page` counts from 1 and
 * moves back to the last page when it runs past the end.
 */
export async function pageMediaItems(
  siteId: string,
  options: { page: number; pageSize?: number; kind?: MediaListKind },
): Promise<MediaPage> {
  const pageSize = Math.max(1, Math.min(Number.isFinite(options.pageSize) ? Math.floor(options.pageSize!) : 40, 200));
  const where = `site_id = ? AND trashed_at IS NULL${options.kind ? " AND mime_type LIKE ?" : ""}`;
  const params: string[] = options.kind ? [siteId, `${options.kind}/%`] : [siteId];
  const db = await getDb();
  const counted = await db.query<{ total: number | string }>(`SELECT COUNT(*) AS total FROM media WHERE ${where}`, params);
  const total = Number(counted[0]?.total ?? 0);
  const last = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(Math.max(1, Math.floor(Number(options.page)) || 1), last);
  const rows = total
    ? await db.query<Record<string, unknown>>(
        `SELECT ${MEDIA_LIST_COLUMNS} FROM media WHERE ${where} ORDER BY uploaded_at DESC, id DESC LIMIT ? OFFSET ?`,
        [...params, pageSize, (page - 1) * pageSize],
      )
    : [];
  return { items: rows.map(toMediaItem), total, page, pageSize };
}

const MEDIA_LIST_COLUMNS =
  "id, filename, mime_type, size_bytes, url, alt_text, caption, width, height, focal_x, focal_y, variants_generated_at, derivative_bytes, uploaded_at";

/**
 * A media row as the list returns it. camelCase mapping happens here rather
 * than via `AS`: an unquoted alias folds to lowercase on PostgreSQL.
 */
function toMediaItem(r: Record<string, unknown>): MediaItem {
  return {
    id: r.id,
    filename: r.filename,
    mimeType: r.mime_type,
    sizeBytes: r.size_bytes,
    url: r.url,
    altText: r.alt_text,
    caption: r.caption,
    width: r.width,
    height: r.height,
    focalX: r.focal_x == null ? null : Number(r.focal_x),
    focalY: r.focal_y == null ? null : Number(r.focal_y),
    hasVariants: r.variants_generated_at != null,
    /** Room is still reserved but no set recorded: a variant job is pending. */
    variantsPending: r.variants_generated_at == null && Number(r.derivative_bytes) > 0,
    uploadedAt: r.uploaded_at,
  };
}

function parseDerivatives(raw: unknown): MediaDerivatives | null {
  if (!raw) return null;
  let value: unknown = raw;
  if (typeof raw === "string") {
    if (raw === "" || raw === "{}") return null;
    try {
      value = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (value && typeof value === "object" && Array.isArray((value as MediaDerivatives).variants)) {
    return value as MediaDerivatives;
  }
  return null;
}

export interface MediaDetail extends MediaItem {
  storageKey: unknown;
  focalX: number | null;
  focalY: number | null;
  originalFormat: unknown;
  derivatives: MediaDerivatives | null;
}

export async function getMediaItem(siteId: string, id: string): Promise<MediaDetail | null> {
  const rows = await (
    await getDb()
  ).query<Record<string, unknown>>(
    "SELECT id, filename, mime_type, size_bytes, storage_key, url, alt_text, caption, width, height, focal_x, focal_y, original_format, derivatives, uploaded_at FROM media WHERE id = ? AND site_id = ? AND trashed_at IS NULL LIMIT 1",
    [id, siteId],
  );
  const r = rows[0];
  if (!r) return null;
  return {
    id: r.id,
    filename: r.filename,
    mimeType: r.mime_type,
    sizeBytes: r.size_bytes,
    url: r.url,
    storageKey: r.storage_key,
    altText: r.alt_text,
    caption: r.caption,
    width: r.width,
    height: r.height,
    focalX: r.focal_x == null ? null : Number(r.focal_x),
    focalY: r.focal_y == null ? null : Number(r.focal_y),
    originalFormat: r.original_format,
    derivatives: parseDerivatives(r.derivatives),
    uploadedAt: r.uploaded_at,
  };
}

export interface MediaMetadataPatch {
  altText?: string | null;
  caption?: string | null;
  focalX?: number | null;
  focalY?: number | null;
}

/**
 * Update editable media metadata. Changing the focal point rebuilds that one
 * item's variant set inline so the art-directed thumbnail follows the subject.
 */
export async function updateMediaMetadata(
  id: string,
  actor: MediaActor,
  patch: MediaMetadataPatch,
): Promise<MediaWriteResult> {
  const current = await getMediaItem(actor.siteId, id);
  if (!current) return { status: 404, body: { error: "Media not found" } };

  const sets: string[] = [];
  const params: (string | number | null)[] = [];
  if (patch.altText !== undefined) {
    sets.push("alt_text = ?");
    params.push(patch.altText === null ? null : String(patch.altText).slice(0, 2000));
  }
  if (patch.caption !== undefined) {
    sets.push("caption = ?");
    params.push(patch.caption === null ? null : String(patch.caption).slice(0, 2000));
  }

  const clamp01 = (n: number): number => Math.min(1, Math.max(0, n));
  const focalChanged =
    (patch.focalX !== undefined && patch.focalX !== null) ||
    (patch.focalY !== undefined && patch.focalY !== null);
  let focalX = current.focalX;
  let focalY = current.focalY;
  if (patch.focalX !== undefined) {
    focalX = patch.focalX === null ? null : clamp01(Number(patch.focalX));
    sets.push("focal_x = ?");
    params.push(focalX);
  }
  if (patch.focalY !== undefined) {
    focalY = patch.focalY === null ? null : clamp01(Number(patch.focalY));
    sets.push("focal_y = ?");
    params.push(focalY);
  }

  if (sets.length === 0) return { status: 200, body: { ok: true, unchanged: true } };

  sets.push("updated_at = ?");
  params.push(now());
  params.push(id, actor.siteId);
  await (
    await getDb()
  ).run(`UPDATE media SET ${sets.join(", ")} WHERE id = ? AND site_id = ?`, params);

  let derivatives = current.derivatives;
  if (focalChanged && String(current.mimeType).startsWith("image/")) {
    const originalBytes = await readOriginal(String(current.storageKey));
    if (originalBytes) {
      try {
        const rebuilt = await rebuildVariantsWithinQuota(actor.siteId, id, {
          filename: String(current.filename),
          mimeType: String(current.mimeType),
          buffer: originalBytes,
          focal: focalX != null && focalY != null ? { x: focalX, y: focalY } : null,
        });
        if (rebuilt && rebuilt !== "skipped") derivatives = rebuilt;
      } catch (err) {
        // The failed set was removed and the row's variants cleared.
        derivatives = null;
        console.error("[justflows] focal-point variant rebuild failed:", stripNewlines(err));
      }
    }
  }

  return {
    status: 200,
    body: {
      ok: true,
      id,
      altText: patch.altText !== undefined ? patch.altText : current.altText,
      caption: patch.caption !== undefined ? patch.caption : current.caption,
      focalX,
      focalY,
      derivatives,
    },
  };
}

async function readOriginal(storageKey: string): Promise<Buffer | null> {
  return readUpload(storageKey);
}

function stripNewlines(value: unknown): string {
  return (value instanceof Error ? value.message : String(value)).replace(/[\r\n]+/g, " ");
}

export interface UploadInput {
  originalname: string;
  mimetype: string;
  size: number;
  buffer: Buffer;
}

export interface MediaWriteResult {
  status: number;
  body: unknown;
}

const uploadLock = createKeyedLock();

/** Record a generated variant set on its row, or release the reservation when none was made. */
export async function recordVariants(siteId: string, mediaId: string, derivatives: MediaDerivatives | null): Promise<void> {
  const db = await getDb();
  if (!derivatives) {
    await db.run("UPDATE media SET derivative_bytes = 0 WHERE id = ? AND site_id = ?", [mediaId, siteId]);
    return;
  }
  await db.run(
    "UPDATE media SET derivatives = ?, derivative_bytes = ?, width = ?, height = ?, original_format = ?, variants_generated_at = ?, updated_at = ? WHERE id = ? AND site_id = ?",
    [
      JSON.stringify(derivatives),
      derivativeBytes(derivatives),
      derivatives.base.w,
      derivatives.base.h,
      derivatives.base.format,
      now(),
      now(),
      mediaId,
      siteId,
    ],
  );
}

/**
 * Regenerate one image's variants without letting them grow past the media
 * limits. The new set may take at most the original's size, and only when
 * the library has room for that over what the old set used. On success the
 * row records the real size; on failure the generator has removed the files,
 * so the row's variants are cleared. Returns "skipped" when there is no room.
 */
export async function rebuildVariantsWithinQuota(siteId: string, mediaId: string, input: { filename: string; mimeType: string; buffer: Buffer; focal: { x: number; y: number } | null }): Promise<MediaDerivatives | null | "skipped"> {
  return withSiteStorageLock(siteId, () => rebuildVariantsWithinQuotaLocked(siteId, mediaId, input));
}

async function rebuildVariantsWithinQuotaLocked(
  siteId: string,
  mediaId: string,
  input: { filename: string; mimeType: string; buffer: Buffer; focal: { x: number; y: number } | null },
): Promise<MediaDerivatives | null | "skipped"> {
  const db = await getDb();
  const budget = variantBudgetFor(input.buffer.length);
  return uploadLock(siteId, async () => {
    const rows = await db.query<{ derivative_bytes: number | string | null }>(
      "SELECT derivative_bytes FROM media WHERE id = ? AND site_id = ? LIMIT 1",
      [mediaId, siteId],
    );
    const growth = Math.max(0, budget - (Number(rows[0]?.derivative_bytes ?? 0) || 0));
    if (growth > 0) {
      if (!(await checkLibraryQuota(siteId, growth)).ok) return "skipped";
      const { enforceQuota } = await import("../tenancy/quotas.js");
      if (await enforceQuota("media.bytes", siteId, growth)) return "skipped";
    }
    await enforceStorageGrowth(siteId, budget);
    try {
      const rebuilt = await generateAndStoreVariants({ siteId, mediaId, ...input, maxBytes: budget });
      if (rebuilt) {
        await db.run(
          "UPDATE media SET derivatives = ?, derivative_bytes = ?, width = ?, height = ?, original_format = ?, variants_generated_at = ?, updated_at = ? WHERE id = ? AND site_id = ?",
          [JSON.stringify(rebuilt), derivativeBytes(rebuilt), rebuilt.base.w, rebuilt.base.h, rebuilt.base.format, now(), now(), mediaId, siteId],
        );
      }
      return rebuilt;
    } catch (err) {
      await db.run(
        // `derivatives` is NOT NULL; '{}' is the schema's "no variants" value.
        "UPDATE media SET derivatives = '{}', derivative_bytes = 0, variants_generated_at = NULL, updated_at = ? WHERE id = ? AND site_id = ?",
        [now(), mediaId, siteId],
      );
      throw err;
    }
  });
}

export async function storeMediaUpload(file: UploadInput, actor: MediaActor): Promise<MediaWriteResult> {
  const timer = createPhaseTimer();
  try { return await withSiteStorageLock(actor.siteId, () => storeMediaUploadLocked(file, actor, timer)); }
  catch (err) {
    const { QuotaRefusalError } = await import("../tenancy/quotas.js");
    if (err instanceof QuotaRefusalError) return { status: err.status, body: { error: err.message, code: err.code, meter: err.meter } };
    throw err;
  } finally {
    // Slow uploads log where the time went (lock wait, quota, storage, encode).
    if (timer.totalMs() > 5000) {
      console.warn("[justflows] slow media upload:", {
        size: file.size,
        mimetype: JSON.stringify(file.mimetype.replace(/\n/g, "").replace(/\r/g, "")),
        timing: timer.summary(),
      });
    }
  }
}

async function storeMediaUploadLocked(
  file: UploadInput,
  actor: MediaActor,
  timer: PhaseTimer,
): Promise<MediaWriteResult> {
  timer.mark("lock");
  if (file.size !== file.buffer.length) return { status: 400, body: { error: "Upload size does not match its contents" } };
  if (!MEDIA_ALLOWED_TYPES.has(file.mimetype)) {
    return { status: 415, body: { error: `File type not allowed: ${file.mimetype}` } };
  }
  const ext = MIME_TO_EXT[file.mimetype];
  if (!ext) {
    return { status: 415, body: { error: `File type not allowed: ${file.mimetype}` } };
  }
  // file.mimetype is the client's claim; confirm the bytes agree.
  if (!contentMatchesMimeType(file.buffer, file.mimetype)) {
    return {
      status: 415,
      body: { error: `File contents do not match the declared type (${file.mimetype})` },
    };
  }
  // Quota check, store and insert run one upload at a time per site, so
  // concurrent uploads cannot all pass against the same remaining budget.
  // Raster images reserve room for their generated variants as well.
  const variantBudget = isRasterImageMimeType(file.mimetype) ? variantBudgetFor(file.size) : 0;
  const reserved = file.size + variantBudget;
  const admitted = await uploadLock(actor.siteId, async (): Promise<MediaWriteResult | { storageKey: string; url: string; id: string }> => {
    timer.mark("uploadLock");
    // Checked after the type checks, so a rejected type never reports a quota figure.
    const quota = await checkLibraryQuota(actor.siteId, reserved);
    if (!quota.ok) {
      return {
        status: 413,
        body: {
          error:
            `The media library is full (${formatMb(quota.usedBytes)} of ${formatMb(quota.limitBytes)} used). ` +
            "Delete something, or raise JF_MAX_LIBRARY_MB.",
        },
      };
    }
    const { enforceQuota } = await import("../tenancy/quotas.js");
    const countLimit = await enforceQuota("media.files", actor.siteId, 1);
    if (countLimit) return { status: countLimit.status, body: countLimit };
    const configured = await enforceQuota("media.bytes", actor.siteId, reserved);
    if (configured) {
      return { status: configured.status, body: { error: configured.error, code: configured.code, meter: configured.meter } };
    }

    timer.mark("mediaQuota");
    await enforceStorageGrowth(actor.siteId, reserved);
    timer.mark("storageQuota");
    const storageKey = `${actor.siteId}/${randomUUID()}${ext}`;
    await getUploadStore().put(storageKey, file.buffer, file.mimetype);
    timer.mark("putOriginal");

    const url = `/uploads/${storageKey}`;
    const id = randomUUID();
    try {
      await (
        await getDb()
      ).run(
        `INSERT INTO media (id, site_id, filename, mime_type, size_bytes, derivative_bytes, storage_key, url, uploaded_by, uploaded_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          actor.siteId,
          file.originalname,
          file.mimetype,
          file.size,
          // The variant reservation is recorded with the row, so it counts
          // against the quota until the real size replaces it.
          variantBudget,
          storageKey,
          url,
          actor.userId,
          now(),
          now(),
        ],
      );
    } catch (err) {
      // Never leave a stored file no row accounts for.
      await getUploadStore().delete(storageKey).catch(() => undefined);
      throw err;
    }
    // Check again with the row in place. Another worker process may have
    // admitted an upload at the same time; if together they no longer fit,
    // this one is withdrawn, so usage can never end above the limit.
    timer.mark("insert");
    const after = await checkLibraryQuota(actor.siteId, 0);
    const afterConfigured = after.ok ? await enforceQuota("media.bytes", actor.siteId, 0) : null;
    if (!after.ok || afterConfigured) {
      await (await getDb()).run("DELETE FROM media WHERE id = ? AND site_id = ?", [id, actor.siteId]);
      await getUploadStore().delete(storageKey).catch(() => undefined);
      return afterConfigured
        ? { status: afterConfigured.status, body: { error: afterConfigured.error, code: afterConfigured.code, meter: afterConfigured.meter } }
        : { status: 413, body: { error: "The media library is full. Delete something, or raise JF_MAX_LIBRARY_MB." } };
    }
    timer.mark("recheck");
    return { storageKey, url, id };
  });
  if ("status" in admitted) return admitted;
  const { url, id } = admitted;

  // Responsive derivatives (resized variants + WebP/AVIF) take seconds to tens
  // of seconds to encode, so they are built by a background job; the
  // reservation recorded with the row holds their room until it finishes.
  // Without the job table (before migrations ran) they are built inline. A
  // failure is non-fatal either way — the original is stored and Tools →
  // Regenerate can backfill.
  if (variantBudget > 0) {
    const { queueMediaVariants } = await import("./media-variant-jobs.js");
    if (await queueMediaVariants(actor.siteId, id)) {
      timer.mark("queueVariants");
      return {
        status: 201,
        body: {
          id,
          filename: file.originalname,
          mimeType: file.mimetype,
          sizeBytes: file.size,
          url,
          uploadedAt: now(),
          variantsPending: true,
        },
      };
    }
  }

  let derivatives: MediaDerivatives | null = null;
  try {
    derivatives = await generateAndStoreVariants({
      siteId: actor.siteId,
      mediaId: id,
      filename: file.originalname,
      mimeType: file.mimetype,
      buffer: file.buffer,
      focal: null,
      maxBytes: variantBudget,
      timer,
    });
    await recordVariants(actor.siteId, id, derivatives);
  } catch (err) {
    console.error("[justflows] media derivative generation failed:", stripNewlines(err));
    // The generator removed anything it wrote; release the reservation.
    await (await getDb())
      .run("UPDATE media SET derivative_bytes = 0 WHERE id = ? AND site_id = ?", [id, actor.siteId])
      .catch(() => undefined);
  }
  timer.mark("saveVariants");

  return {
    status: 201,
    body: {
      id,
      filename: file.originalname,
      mimeType: file.mimetype,
      sizeBytes: file.size,
      url,
      uploadedAt: now(),
      ...(derivatives
        ? {
            width: derivatives.base.w,
            height: derivatives.base.h,
            derivatives,
          }
        : {}),
    },
  };
}

export async function trashMediaItem(id: string, actor: MediaActor): Promise<MediaWriteResult> {
  const db = await getDb();
  const rows = await db.query<{ id: string; storage_key: string }>(
    "SELECT id, storage_key FROM media WHERE id = ? AND site_id = ? AND trashed_at IS NULL LIMIT 1",
    [id, actor.siteId],
  );
  if (!rows[0]) return { status: 404, body: { error: "Media not found" } };
  await moveMediaStorage(rows[0].storage_key, true);
  await moveVariantDir(actor.siteId, id, true).catch(() => undefined);
  void import("../cdn/cdn-purge.js")
    .then((cdn) => cdn.purgeCdnCache({ siteId: actor.siteId }))
    .catch(() => undefined);
  await db.run(
    "UPDATE media SET trashed_at = ?, trashed_by = ?, updated_at = ? WHERE id = ? AND site_id = ?",
    [now(), actor.userId, now(), id, actor.siteId],
  );
  void auditLog({
    siteId: actor.siteId,
    action: "trash.trashed",
    actorId: actor.userId,
    actorRole: actor.role ?? null,
    ip: actor.ip ?? null,
    userAgent: actor.userAgent ?? null,
    target: id,
    detail: "type=media",
  });
  return { status: 200, body: { ok: true } };
}
