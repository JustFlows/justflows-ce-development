// SPDX-License-Identifier: MIT
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { JobScheduler, cronSlotKey } from "@justflows/jobs";
import { processRole, runsJobs, servesRequests } from "../../../src/lib/jobs/process-role.js";
import { createCronClaim, insertCronClaim, CRON_CLAIM_RETENTION_MS } from "../../../src/lib/jobs/cron-claims.js";

const quiet = { info: () => undefined, warn: () => undefined, error: () => undefined };

/** A control database holding `job_cron_claims` rows, keyed by job and slot. */
function claimsDb(options: { missing?: boolean } = {}) {
  const rows = new Map<string, { claimedBy: string; claimedAt: string }>();
  const statements: string[] = [];
  const client = {
    async run(sql: string, params: unknown[] = []) {
      await client.execute(sql, params);
    },
    async query() {
      return [];
    },
    async execute(sql: string, params: unknown[] = []) {
      statements.push(sql);
      if (options.missing) throw Object.assign(new Error('relation "job_cron_claims" does not exist'), { code: "42P01" });
      if (sql.startsWith("INSERT")) {
        const key = `${String(params[0])}|${String(params[1])}`;
        if (rows.has(key)) return 0;
        rows.set(key, { claimedBy: String(params[2]), claimedAt: String(params[3]) });
        return 1;
      }
      if (sql.startsWith("DELETE")) {
        let removed = 0;
        for (const [key, row] of rows) {
          if (row.claimedAt < String(params[0])) {
            rows.delete(key);
            removed++;
          }
        }
        return removed;
      }
      return 0;
    },
  };
  return { rows, statements, client };
}

describe("process role", () => {
  it("serves requests and runs jobs unless told otherwise", () => {
    expect(processRole({})).toBe("all");
    expect(runsJobs({})).toBe(true);
    expect(servesRequests({})).toBe(true);
  });

  it("splits web and jobs processes", () => {
    expect(processRole({ JF_PROCESS_ROLE: " Web " })).toBe("web");
    expect(runsJobs({ JF_PROCESS_ROLE: "web" })).toBe(false);
    expect(servesRequests({ JF_PROCESS_ROLE: "web" })).toBe(true);
    expect(runsJobs({ JF_PROCESS_ROLE: "jobs" })).toBe(true);
    expect(servesRequests({ JF_PROCESS_ROLE: "jobs" })).toBe(false);
  });

  it("treats an unknown role as all, so a typo never stops jobs", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect(processRole({ JF_PROCESS_ROLE: "worker" })).toBe("all");
    warn.mockRestore();
  });
});

describe("cron slot claims", () => {
  it("lets one process win a slot and the next slot be claimed again", async () => {
    const db = claimsDb();
    const a = createCronClaim({ db: async () => db.client, workerId: "a", driver: () => "postgres" });
    const b = createCronClaim({ db: async () => db.client, workerId: "b", driver: () => "postgres" });
    const slot = new Date("2026-12-22T10:55:00.000Z");
    expect(await a("core.purge", slot)).toBe(true);
    expect(await b("core.purge", slot)).toBe(false);
    expect(await b("core.other", slot)).toBe(true);
    expect(await b("core.purge", new Date("2026-12-22T10:56:00.000Z"))).toBe(true);
    expect(db.rows.get("core.purge|2026-12-22T10:55")!.claimedBy).toBe("a");
  });

  it("uses the insert that ignores a duplicate on each database", async () => {
    const db = claimsDb();
    await insertCronClaim(db.client, "postgres", "x", "2026-12-22T10:55", "a", 0);
    await insertCronClaim(db.client, "mariadb", "y", "2026-12-22T10:55", "a", 0);
    expect(db.statements[0]).toContain("ON CONFLICT (job_name, slot) DO NOTHING");
    expect(db.statements[1]).toContain("INSERT IGNORE INTO job_cron_claims");
  });

  it("runs every slot, as before, until the table exists", async () => {
    const db = claimsDb({ missing: true });
    const claim = createCronClaim({ db: async () => db.client, workerId: "a" });
    expect(await claim("core.purge", new Date())).toBe(true);
  });

  it("prunes claims older than two days", async () => {
    const db = claimsDb();
    const now = Date.parse("2026-12-22T10:00:00.000Z");
    db.rows.set("old|2026-12-01T00:00", { claimedBy: "a", claimedAt: new Date(now - CRON_CLAIM_RETENTION_MS - 1).toISOString().replace("T", " ").replace("Z", "") });
    const claim = createCronClaim({ db: async () => db.client, workerId: "a", now: () => now });
    await claim("core.purge", new Date(now));
    expect(db.rows.has("old|2026-12-01T00:00")).toBe(false);
  });

  it("keys a slot by its UTC minute", () => {
    expect(cronSlotKey(new Date("2026-12-22T10:55:42.123Z"))).toBe("2026-12-22T10:55");
  });
});

describe("scheduler with claims", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-22T10:54:30.000Z"));
  });
  afterEach(() => vi.useRealTimers());

  it("runs a cron slot on one of several processes", async () => {
    const db = claimsDb();
    const runs: string[] = [];
    const schedulers = ["a", "b", "c"].map((worker) => {
      const scheduler = new JobScheduler(quiet, { claim: createCronClaim({ db: async () => db.client, workerId: worker, driver: () => "postgres" }) });
      scheduler.register({ name: "core.every-minute", schedule: "* * * * *", handler: async () => {
        runs.push(worker);
        return { success: true };
      } });
      return scheduler;
    });
    vi.setSystemTime(new Date("2026-12-22T10:55:05.000Z"));
    for (const scheduler of schedulers) await scheduler.tick();
    await vi.advanceTimersByTimeAsync(0);
    expect(runs).toHaveLength(1);
    vi.setSystemTime(new Date("2026-12-22T10:56:05.000Z"));
    for (const scheduler of schedulers.reverse()) await scheduler.tick();
    await vi.advanceTimersByTimeAsync(0);
    expect(runs).toHaveLength(2);
    expect(schedulers.every((scheduler) => scheduler.listJobs()[0]!.status === "pending")).toBe(true);
  });

  it("never claims a run asked for by hand, and skips a slot whose claim fails", async () => {
    const claim = vi.fn(async () => {
      throw new Error("database went away");
    });
    const handler = vi.fn(async () => ({ success: true }));
    const scheduler = new JobScheduler(quiet, { claim });
    scheduler.register({ name: "core.boot", schedule: "0 3 * * *", handler });
    scheduler.enqueue("core.boot", 0);
    await scheduler.tick();
    await vi.advanceTimersByTimeAsync(0);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(claim).not.toHaveBeenCalled();

    vi.setSystemTime(new Date("2026-12-23T03:00:10.000Z"));
    await scheduler.tick();
    await vi.advanceTimersByTimeAsync(0);
    expect(claim).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(scheduler.listJobs()[0]!.status).toBe("pending");
  });
});

describe("web processes", () => {
  beforeEach(() => {
    vi.resetModules();
    process.env.JF_PROCESS_ROLE = "web";
  });
  afterEach(() => {
    delete process.env.JF_PROCESS_ROLE;
  });

  it("list core jobs but do not run them", async () => {
    const { getCoreJobScheduler, registerCoreJob } = await import("../../../src/lib/jobs/core-jobs.js");
    registerCoreJob({ name: "test.web", schedule: "* * * * *", handler: async () => ({ success: true }) });
    expect(getCoreJobScheduler().listJobs().map((job) => job.name)).toEqual(["test.web"]);
    expect(getCoreJobScheduler().isRunning()).toBe(false);
  });
});
