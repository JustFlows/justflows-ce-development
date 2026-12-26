// SPDX-License-Identifier: MIT

import { cronSlotKey } from "@justflows/jobs";
import type { DbClient } from "../database/db.js";
import { isMissingTableError } from "../database/schema-errors.js";
import { sqlTime } from "./job-queue-db.js";

/**
 * Cron slot claims in `job_cron_claims` (migration `0076_job_cron_claims`),
 * in the control database. Before a scheduled run starts, its process inserts
 * the job's name and due minute; the primary key lets one insert win, so only
 * that process runs the slot. Until the migration has run, every process runs
 * every slot, as before.
 */

type Db = Pick<DbClient, "run" | "query" | "execute">;

/** Claims are kept this long, then pruned. */
export const CRON_CLAIM_RETENTION_MS = 2 * 24 * 60 * 60 * 1000;
const PRUNE_EVERY_MS = 60 * 60 * 1000;
const RECHECK_TABLE_MS = 60 * 1000;

export interface CronClaimOptions {
  db: () => Promise<Db>;
  workerId: string;
  driver?: () => string | undefined;
  now?: () => number;
}

/** Insert the claim; true when this process won it. */
export async function insertCronClaim(db: Db, driver: string | undefined, name: string, slot: string, workerId: string, nowMs: number): Promise<boolean> {
  const sql = driver === "postgres"
    ? "INSERT INTO job_cron_claims (job_name, slot, claimed_by, claimed_at) VALUES (?, ?, ?, ?) ON CONFLICT (job_name, slot) DO NOTHING"
    : "INSERT IGNORE INTO job_cron_claims (job_name, slot, claimed_by, claimed_at) VALUES (?, ?, ?, ?)";
  return (await db.execute(sql, [name.slice(0, 190), slot, workerId.slice(0, 64), sqlTime(nowMs)])) > 0;
}

export async function pruneCronClaims(db: Db, nowMs: number): Promise<number> {
  return db.execute("DELETE FROM job_cron_claims WHERE claimed_at < ?", [sqlTime(nowMs - CRON_CLAIM_RETENTION_MS)]);
}

/** The `claim` a `JobScheduler` takes. A failed claim rejects, and the scheduler skips that slot. */
export function createCronClaim(options: CronClaimOptions): (name: string, slot: Date) => Promise<boolean> {
  const now = options.now ?? Date.now;
  const driver = options.driver ?? (() => process.env.DB_DRIVER);
  let missingSince = 0;
  let lastPrune = 0;
  return async (name, slot) => {
    const nowMs = now();
    if (missingSince && nowMs - missingSince < RECHECK_TABLE_MS) return true;
    const db = await options.db();
    try {
      const won = await insertCronClaim(db, driver(), name, cronSlotKey(slot), options.workerId, nowMs);
      missingSince = 0;
      if (won && nowMs - lastPrune >= PRUNE_EVERY_MS) {
        lastPrune = nowMs;
        await pruneCronClaims(db, nowMs).catch(() => 0);
      }
      return won;
    } catch (err) {
      if (!isMissingTableError(err)) throw err;
      missingSince = nowMs;
      return true;
    }
  };
}
