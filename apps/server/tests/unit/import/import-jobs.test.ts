// SPDX-License-Identifier: MIT
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;

/** Just enough of the control database for the statements import-jobs.ts sends. */
const db = vi.hoisted(() => {
  const rows = new Map<string, Row>();
  const statements: string[] = [];
  const whereMatches = (row: Row, sql: string, params: unknown[]) => {
    const where = sql.slice(sql.indexOf("WHERE"));
    let index = 0;
    for (const [, column, op] of where.matchAll(/(\w+) (=|<>|<) \?/g)) {
      const value = params[index++];
      /** Only `(column IS NULL OR column <> ?)` is sent, so a missing value passes. */
      if (op === "<>") {
        if (row[column!] != null && row[column!] === value) return false;
      } else if (op === "<") {
        if (!(String(row[column!]) < String(value))) return false;
      } else if (row[column!] !== value) return false;
    }
    if (where.includes("status = 'running'") && row.status !== "running") return false;
    if (where.includes("status <> 'running'") && row.status === "running") return false;
    return true;
  };
  const client = {
    async run(sql: string, params: unknown[] = []) {
      await client.execute(sql, params);
    },
    async execute(sql: string, params: unknown[] = []) {
      statements.push(sql);
      if (sql.startsWith("INSERT")) {
        const columns = sql.slice(sql.indexOf("(") + 1, sql.indexOf(")")).split(",").map((name) => name.trim());
        const literals = sql.slice(sql.indexOf("VALUES") + 6).replace(/[()\s]/g, "").split(",");
        const row: Row = {};
        let index = 0;
        columns.forEach((column, at) => {
          const literal = literals[at]!;
          row[column] = literal === "?" ? params[index++] : literal.startsWith("'") ? literal.slice(1, -1) : Number(literal);
        });
        rows.set(String(row.id), row);
        return 1;
      }
      if (sql.startsWith("UPDATE")) {
        const set = sql.slice(sql.indexOf("SET") + 3, sql.indexOf("WHERE"));
        const assignments = [...set.matchAll(/(\w+) = (\?|'\w+')/g)].map(([, column, value]) => [column!, value!] as const);
        const placeholders = assignments.filter(([, value]) => value === "?").length;
        let changed = 0;
        for (const row of rows.values()) {
          if (!whereMatches(row, sql, params.slice(placeholders))) continue;
          let index = 0;
          for (const [column, value] of assignments) row[column] = value === "?" ? params[index++] : value.slice(1, -1);
          changed++;
        }
        return changed;
      }
      if (sql.startsWith("DELETE")) {
        let changed = 0;
        for (const [id, row] of rows) {
          if (whereMatches(row, sql, params)) {
            rows.delete(id);
            changed++;
          }
        }
        return changed;
      }
      throw new Error(`unexpected statement: ${sql}`);
    },
    async query(sql: string, params: unknown[] = []) {
      statements.push(sql);
      const found = [...rows.values()].filter((row) => whereMatches(row, sql, params));
      found.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
      return found.slice(0, 1).map((row) => ({ ...row }));
    },
  };
  return { rows, statements, client };
});

vi.mock("../../../src/lib/database/db.js", () => ({ getControlDb: async () => db.client }));

const jobs = await import("../../../src/lib/import/import-jobs.js");

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

const input = { siteId: "site-1", kind: "wordpress" as const, startedBy: "user-1", options: { dryRun: false } };

beforeEach(() => {
  db.rows.clear();
  db.statements.length = 0;
  vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());

describe("importProgressPercent", () => {
  it("places each phase on its share of the bar", () => {
    expect(jobs.importProgressPercent("parsing", 0, 0)).toBe(1);
    expect(jobs.importProgressPercent("media", 0, 10)).toBe(5);
    expect(jobs.importProgressPercent("media", 5, 10)).toBe(28);
    expect(jobs.importProgressPercent("entries", 10, 10)).toBe(92);
    expect(jobs.importProgressPercent("design", 2, 4)).toBe(94);
    expect(jobs.importProgressPercent("redirects", 1, 1)).toBe(99);
    expect(jobs.importProgressPercent("entries", 20, 10)).toBe(92);
  });
});

describe("import jobs", () => {
  it("records progress on the heartbeat and saves the report when done", async () => {
    const finish = deferred<unknown>();
    const id = await jobs.startImportJob(input, (job) => {
      job.progress("entries", 5, 10);
      return finish.promise;
    });
    let job = await jobs.getImportJob(id, "site-1");
    expect(job).toMatchObject({ status: "running", phase: "parsing", progress: 1, startedBy: "user-1", options: { dryRun: false } });

    await vi.advanceTimersByTimeAsync(2_000);
    job = await jobs.getImportJob(id, "site-1");
    expect(job).toMatchObject({ phase: "entries", done: 5, total: 10, progress: 71 });

    finish.resolve({ created: { posts: 3 } });
    await vi.advanceTimersByTimeAsync(0);
    job = await jobs.getImportJob(id, "site-1");
    expect(job).toMatchObject({ status: "done", progress: 100, report: { created: { posts: 3 } }, error: null });
  });

  it("is invisible to other sites", async () => {
    const id = await jobs.startImportJob(input, () => new Promise(() => undefined));
    expect(await jobs.getImportJob(id, "site-2")).toBeNull();
    expect(await jobs.runningImportJob("site-2")).toBeNull();
    expect(await jobs.requestImportJobCancel(id, "site-2")).toBe(false);
    expect((await jobs.runningImportJob("site-1"))?.id).toBe(id);
  });

  it("aborts the work when a cancel is requested, and ends as cancelled", async () => {
    let signal: AbortSignal | undefined;
    const finish = deferred<unknown>();
    const id = await jobs.startImportJob(input, (job) => {
      signal = job.signal;
      return finish.promise;
    });
    expect(await jobs.requestImportJobCancel(id, "site-1")).toBe(true);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(signal?.aborted).toBe(true);
    finish.resolve({ cancelled: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(await jobs.getImportJob(id, "site-1")).toMatchObject({ status: "cancelled", report: { cancelled: true } });
    expect(await jobs.requestImportJobCancel(id, "site-1")).toBe(false);
  });

  it("saves the error when the work fails", async () => {
    const id = await jobs.startImportJob(input, async () => {
      throw new Error("database went away");
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(await jobs.getImportJob(id, "site-1")).toMatchObject({ status: "failed", error: "database went away" });
  });

  it("marks a job whose worker stopped as interrupted", async () => {
    const id = await jobs.startImportJob(input, () => new Promise(() => undefined));
    db.rows.get(id)!.heartbeat_at = "2000-01-01 00:00:00.000";
    const current = await jobs.currentImportJob("site-1");
    expect(current).toMatchObject({ id, status: "failed", error: jobs.INTERRUPTED });
  });

  it("keeps finished jobs for a day and lets the admin dismiss them", async () => {
    const id = await jobs.startImportJob(input, async () => ({}));
    await vi.advanceTimersByTimeAsync(0);
    expect((await jobs.currentImportJob("site-1"))?.id).toBe(id);
    expect(await jobs.deleteImportJob(id, "site-1")).toBe(true);
    expect(await jobs.currentImportJob("site-1")).toBeNull();

    const old = await jobs.startImportJob(input, async () => ({}));
    await vi.advanceTimersByTimeAsync(0);
    db.rows.get(old)!.updated_at = "2000-01-01 00:00:00.000";
    await jobs.cleanupImportJobs();
    expect(db.rows.has(old)).toBe(false);
  });

  it("does not delete a running job", async () => {
    const id = await jobs.startImportJob(input, () => new Promise(() => undefined));
    expect(await jobs.deleteImportJob(id, "site-1")).toBe(false);
  });

  it("keeps a queued import for a jobs process, then runs it there", async () => {
    const id = await jobs.queueImportJob(input);
    expect(db.rows.get(id)).toMatchObject({ status: "running", worker: jobs.QUEUED_WORKER });
    /** Waiting is not a stopped worker: the heartbeat is old, the import stays. */
    db.rows.get(id)!.heartbeat_at = new Date(Date.now() - 5 * 60_000).toISOString().replace("T", " ").replace("Z", "");
    await jobs.cleanupImportJobs();
    expect(db.rows.get(id)!.status).toBe("running");

    await jobs.runImportJob(id, async (job) => {
      job.progress("entries", 1, 2);
      return { created: { posts: 1 } };
    });
    expect(db.rows.get(id)).toMatchObject({ status: "done", report_json: JSON.stringify({ created: { posts: 1 } }) });
    expect(db.rows.get(id)!.worker).not.toBe(jobs.QUEUED_WORKER);
  });

  it("gives up a queued import no jobs process took within an hour", async () => {
    const id = await jobs.queueImportJob(input);
    db.rows.get(id)!.heartbeat_at = "2000-01-01 00:00:00.000";
    await jobs.cleanupImportJobs();
    expect(db.rows.get(id)).toMatchObject({ status: "failed", error: jobs.INTERRUPTED });
    const work = vi.fn(async () => ({}));
    await jobs.runImportJob(id, work);
    expect(work).not.toHaveBeenCalled();
  });

  it("does not start a queued import that was cancelled while it waited", async () => {
    const id = await jobs.queueImportJob(input);
    expect(await jobs.requestImportJobCancel(id, "site-1")).toBe(true);
    const work = vi.fn(async () => ({}));
    await jobs.runImportJob(id, work);
    expect(work).not.toHaveBeenCalled();
    expect(db.rows.get(id)!.status).toBe("cancelled");
  });
});
