// SPDX-License-Identifier: MIT

import { randomUUID } from "node:crypto";
import { hostname } from "node:os";
import { getControlDb } from "../database/db.js";
import { sqlTime } from "../jobs/job-queue-db.js";
import type { ImportPhase } from "./wordpress/importer.js";

export type ImportJobKind = "wordpress";
export type ImportJobStatus = "running" | "done" | "failed" | "cancelled";

export interface ImportJob {
  id: string;
  siteId: string;
  kind: ImportJobKind;
  status: ImportJobStatus;
  phase: ImportPhase;
  done: number;
  total: number;
  progress: number;
  options: unknown;
  report: unknown;
  error: string | null;
  startedBy: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface ImportJobContext {
  jobId: string;
  signal: AbortSignal;
  progress(phase: ImportPhase, done: number, total: number): void;
}

/** The error saved on a job whose worker stopped; the admin translates it. */
export const INTERRUPTED = "interrupted";
const HEARTBEAT_MS = 2_000;
const CANCEL_POLL_MS = 2_000;
/** A running job whose worker has not reported for this long has stopped. */
export const STALE_AFTER_MS = 90_000;
/** Finished jobs, with their reports, are removed after this long. */
export const RETAIN_MS = 24 * 60 * 60 * 1000;
const WORKER = `${hostname()}:${process.pid}`;

/** Where each phase sits on the overall bar, as [start, end] percent. */
const PHASE_RANGE: Record<ImportPhase, [number, number]> = {
  parsing: [1, 2],
  terms: [2, 5],
  media: [5, 50],
  entries: [50, 92],
  design: [92, 96],
  redirects: [96, 99],
};

/** Overall percent for a phase and its done/total count, between 1 and 99. */
export function importProgressPercent(phase: ImportPhase, done: number, total: number): number {
  const [start, end] = PHASE_RANGE[phase] ?? [1, 99];
  const share = total > 0 ? Math.min(1, Math.max(0, done / total)) : 0;
  return Math.max(1, Math.min(99, Math.round(start + (end - start) * share)));
}

function time(value: unknown): number {
  if (value instanceof Date) return value.getTime();
  const text = String(value ?? "");
  const parsed = Date.parse(text.includes("T") ? text : `${text.replace(" ", "T")}Z`);
  return Number.isNaN(parsed) ? 0 : parsed;
}

function json(value: unknown): unknown {
  if (typeof value !== "string" || !value) return null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function fromRow(row: Record<string, unknown>): ImportJob {
  return {
    id: String(row.id),
    siteId: String(row.site_id),
    kind: String(row.kind) as ImportJobKind,
    status: String(row.status) as ImportJobStatus,
    phase: String(row.phase ?? "parsing") as ImportPhase,
    done: Number(row.done) || 0,
    total: Number(row.total) || 0,
    progress: Number(row.progress) || 0,
    options: json(row.options_json),
    report: json(row.report_json),
    error: row.error ? String(row.error) : null,
    startedBy: row.started_by ? String(row.started_by) : null,
    createdAt: time(row.created_at),
    updatedAt: time(row.updated_at),
  };
}

async function patch(id: string, values: Record<string, string | number | boolean | null>): Promise<void> {
  const columns = Object.keys(values);
  const now = sqlTime(Date.now());
  await (await getControlDb()).run(
    `UPDATE import_jobs SET ${columns.map((column) => `${column} = ?`).join(", ")}, updated_at = ?, heartbeat_at = ? WHERE id = ?`,
    [...columns.map((column) => values[column]!), now, now, id],
  );
}

export async function getImportJob(id: string, siteId: string): Promise<ImportJob | null> {
  const rows = await (await getControlDb()).query<Record<string, unknown>>("SELECT * FROM import_jobs WHERE id = ? AND site_id = ? LIMIT 1", [id, siteId]);
  return rows[0] ? fromRow(rows[0]) : null;
}

export async function runningImportJob(siteId: string): Promise<ImportJob | null> {
  const rows = await (await getControlDb()).query<Record<string, unknown>>(
    "SELECT * FROM import_jobs WHERE site_id = ? AND status = 'running' ORDER BY created_at DESC LIMIT 1",
    [siteId],
  );
  return rows[0] ? fromRow(rows[0]) : null;
}

/** The site's running import, or else its latest finished one that is still kept. */
export async function currentImportJob(siteId: string): Promise<ImportJob | null> {
  await cleanupImportJobs();
  const running = await runningImportJob(siteId);
  if (running) return running;
  const rows = await (await getControlDb()).query<Record<string, unknown>>(
    "SELECT * FROM import_jobs WHERE site_id = ? ORDER BY created_at DESC LIMIT 1",
    [siteId],
  );
  return rows[0] ? fromRow(rows[0]) : null;
}

export async function requestImportJobCancel(id: string, siteId: string): Promise<boolean> {
  const changed = await (await getControlDb()).execute(
    "UPDATE import_jobs SET cancel_requested = ? WHERE id = ? AND site_id = ? AND status = 'running'",
    [true, id, siteId],
  );
  return changed > 0;
}

/** Remove a finished job and its report. A running job is left alone. */
export async function deleteImportJob(id: string, siteId: string): Promise<boolean> {
  const changed = await (await getControlDb()).execute("DELETE FROM import_jobs WHERE id = ? AND site_id = ? AND status <> 'running'", [id, siteId]);
  return changed > 0;
}

/** The `worker` of an import waiting in the job queue for a jobs process (`JF_PROCESS_ROLE`). */
export const QUEUED_WORKER = "queued";
/** A queued import no jobs process has taken for this long has stopped. */
export const QUEUED_STALE_AFTER_MS = 60 * 60 * 1000;

async function insertImportJob(
  input: { siteId: string; kind: ImportJobKind; startedBy: string | null; options: unknown },
  worker: string,
): Promise<string> {
  await cleanupImportJobs();
  const id = randomUUID();
  const now = sqlTime(Date.now());
  await (await getControlDb()).run(
    `INSERT INTO import_jobs (id, site_id, kind, status, phase, done, total, progress, options_json, cancel_requested, started_by, worker, heartbeat_at, created_at, updated_at)
     VALUES (?, ?, ?, 'running', 'parsing', 0, 0, 1, ?, ?, ?, ?, ?, ?, ?)`,
    [id, input.siteId, input.kind, JSON.stringify(input.options ?? null), false, input.startedBy, worker, now, now, now],
  );
  return id;
}

/**
 * Run an import in this process while its state lives in the control
 * database. The caller's async context (site and database) carries into the
 * work. The worker refreshes a heartbeat with the latest progress and polls
 * for a cancel request made on any worker. The work returns the report;
 * a report with `cancelled: true` ends the job as cancelled.
 */
export async function startImportJob(
  input: { siteId: string; kind: ImportJobKind; startedBy: string | null; options: unknown },
  work: (context: ImportJobContext) => Promise<unknown>,
): Promise<string> {
  const id = await insertImportJob(input, WORKER);
  void runImportJob(id, work);
  return id;
}

/**
 * Store an import that a jobs process runs (`JF_PROCESS_ROLE=web`): it shows
 * as running, waiting for a worker, until {@link runImportJob} takes it there.
 */
export async function queueImportJob(input: { siteId: string; kind: ImportJobKind; startedBy: string | null; options: unknown }): Promise<string> {
  return insertImportJob(input, QUEUED_WORKER);
}

/**
 * Run the work of a stored import here and resolve when it has ended. An
 * import cancelled, or given up as stopped, before it started does not run.
 */
export async function runImportJob(id: string, work: (context: ImportJobContext) => Promise<unknown>): Promise<void> {
  const rows = await (await getControlDb()).query<{ status: string; cancel_requested: boolean | number }>(
    "SELECT status, cancel_requested FROM import_jobs WHERE id = ? LIMIT 1",
    [id],
  );
  const row = rows[0];
  if (!row || row.status !== "running") return;
  if (row.cancel_requested === true || Number(row.cancel_requested) === 1) {
    await patch(id, { status: "cancelled", worker: WORKER });
    return;
  }
  await patch(id, { worker: WORKER });
  const controller = new AbortController();
  let state: { phase: ImportPhase; done: number; total: number } = { phase: "parsing", done: 0, total: 0 };
  let dirty = false;
  const heartbeat = setInterval(() => {
    const values: Record<string, string | number | boolean | null> = dirty
      ? { phase: state.phase, done: state.done, total: state.total, progress: importProgressPercent(state.phase, state.done, state.total) }
      : {};
    dirty = false;
    void patch(id, { ...values, worker: WORKER }).catch(() => undefined);
  }, HEARTBEAT_MS);
  const cancelPoll = setInterval(() => {
    void getControlDb()
      .then((db) => db.query<{ cancel_requested: boolean | number }>("SELECT cancel_requested FROM import_jobs WHERE id = ? LIMIT 1", [id]))
      .then((rows) => {
        const flag = rows[0]?.cancel_requested;
        if (flag === true || Number(flag) === 1) controller.abort();
      })
      .catch(() => undefined);
  }, CANCEL_POLL_MS);
  heartbeat.unref?.();
  cancelPoll.unref?.();
  const context: ImportJobContext = {
    jobId: id,
    signal: controller.signal,
    progress(phase, done, total) {
      state = { phase, done, total };
      dirty = true;
    },
  };
  await work(context)
    .then(async (report) => {
      const cancelled = controller.signal.aborted || (report as { cancelled?: boolean } | null)?.cancelled === true;
      await patch(id, {
        status: cancelled ? "cancelled" : "done",
        phase: state.phase,
        done: state.done,
        total: state.total,
        progress: cancelled ? importProgressPercent(state.phase, state.done, state.total) : 100,
        report_json: JSON.stringify(report ?? null),
        error: null,
      });
    })
    .catch(async (error) => {
      const text = (error instanceof Error ? error.message : "The import failed").slice(0, 2000);
      await patch(id, { status: controller.signal.aborted ? "cancelled" : "failed", error: text }).catch(() => undefined);
    })
    .finally(() => {
      clearInterval(heartbeat);
      clearInterval(cancelPoll);
    });
}

/**
 * Mark jobs whose worker stopped (or that no jobs process took within an hour) as failed with {@link INTERRUPTED} (running
 * the import again picks up where it stopped, since created entries are
 * skipped), then remove finished jobs past their retention.
 */
export async function cleanupImportJobs(): Promise<void> {
  const db = await getControlDb();
  await db.run("UPDATE import_jobs SET status = 'failed', error = ?, updated_at = ? WHERE status = 'running' AND (worker IS NULL OR worker <> ?) AND heartbeat_at < ?", [
    INTERRUPTED,
    sqlTime(Date.now()),
    QUEUED_WORKER,
    sqlTime(Date.now() - STALE_AFTER_MS),
  ]);
  /** A queued import waits for a jobs process, but not for ever. */
  await db.run("UPDATE import_jobs SET status = 'failed', error = ?, updated_at = ? WHERE status = 'running' AND worker = ? AND heartbeat_at < ?", [
    INTERRUPTED,
    sqlTime(Date.now()),
    QUEUED_WORKER,
    sqlTime(Date.now() - QUEUED_STALE_AFTER_MS),
  ]);
  await db.run("DELETE FROM import_jobs WHERE status <> 'running' AND updated_at < ?", [sqlTime(Date.now() - RETAIN_MS)]);
}
