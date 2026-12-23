// SPDX-License-Identifier: MIT

/**
 * What one Justflows process does, from `JF_PROCESS_ROLE`:
 *
 * - `all` (the default): serve requests and run background jobs, as a single
 *   process always has.
 * - `web`: serve requests only. Jobs are still queued and scheduled runs are
 *   still listed, but no job runs here; a `jobs` process runs them.
 * - `jobs`: run background jobs only. The process loads the app (plugins,
 *   their jobs) but listens on no port and serves no requests.
 *
 * Every process that runs jobs claims each cron slot in the database first
 * (`job_cron_claims`), so a scheduled job runs once per slot however many
 * processes run jobs.
 */

import { randomUUID } from "node:crypto";
import { hostname } from "node:os";

export type ProcessRole = "all" | "web" | "jobs";

const ROLES: readonly ProcessRole[] = ["all", "web", "jobs"];
let warned = false;

export function processRole(env: NodeJS.ProcessEnv = process.env): ProcessRole {
  const raw = (env.JF_PROCESS_ROLE ?? "").trim().toLowerCase();
  if (!raw) return "all";
  if ((ROLES as readonly string[]).includes(raw)) return raw as ProcessRole;
  if (!warned) {
    warned = true;
    console.warn(`[jobs] Unknown JF_PROCESS_ROLE "${raw}"; using "all". Use all, web, or jobs.`);
  }
  return "all";
}

/** Whether this process runs background jobs (cron and queued runs). */
export function runsJobs(env: NodeJS.ProcessEnv = process.env): boolean {
  return processRole(env) !== "web";
}

/** Whether this process serves HTTP requests. */
export function servesRequests(env: NodeJS.ProcessEnv = process.env): boolean {
  return processRole(env) !== "jobs";
}

/** This process in claims and leases: host, pid and a random part, at most 64 characters. */
export const PROCESS_WORKER_ID = `${hostname()}:${process.pid}:${randomUUID().slice(0, 8)}`.slice(0, 64);
