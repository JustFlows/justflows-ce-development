// SPDX-License-Identifier: MIT

import { createHash } from "node:crypto";
import type { PluginDatabaseTarget } from "@justflows/sdk";
import { createDbClient, type DbClient } from "../database/db.js";
import { isLocalDatabaseHost } from "../database/db-probe.js";

/**
 * Connection pools for plugins that keep their tables in a database of their
 * own (justflows-ce#430). Row calls used to open and close a connection each,
 * about a hundred times slower than the query itself and without any limit on
 * how many were open at once. Plugins and sites that name the same database
 * with the same credentials share one pool.
 */

interface PoolEntry {
  client: Promise<DbClient>;
  /** Calls running now. A pool with one is never closed. */
  active: number;
  lastUsed: number;
}

const pools = new Map<string, PoolEntry>();

/** A pool nobody used for this long is closed; the next call opens a new one. */
const IDLE_MS = 5 * 60_000;
const SWEEP_EVERY_MS = 30_000;
let sweeper: NodeJS.Timeout | null = null;

/** Most connections per plugin database: `PLUGIN_DATABASE_POOL_MAX` (1–100), default 10. */
export function pluginPoolMax(env: NodeJS.ProcessEnv = process.env): number {
  const value = Number((env.PLUGIN_DATABASE_POOL_MAX ?? "").trim() || 10);
  return Number.isInteger(value) && value >= 1 ? Math.min(value, 100) : 10;
}

/** The password is hashed, so a changed one opens a new pool and none sits in a map key. */
function poolKey(target: PluginDatabaseTarget): string {
  const password = createHash("sha256").update(target.password).digest("hex");
  return JSON.stringify([
    target.driver,
    target.host.toLowerCase(),
    target.port,
    target.database,
    target.username,
    password,
    target.ssl ?? null,
    target.rejectUnauthorized ?? null,
  ]);
}

function closeEntry(entry: PoolEntry): Promise<void> {
  return entry.client.then((client) => client.close()).catch(() => undefined);
}

/** Close pools that sat unused. Exported for tests. */
export function sweepPluginDatabasePools(now = Date.now()): void {
  for (const [key, entry] of [...pools.entries()]) {
    if (entry.active > 0 || now - entry.lastUsed < IDLE_MS) continue;
    pools.delete(key);
    void closeEntry(entry);
  }
  if (pools.size === 0 && sweeper) {
    clearInterval(sweeper);
    sweeper = null;
  }
}

/** Close every plugin pool. */
export async function closePluginDatabasePools(): Promise<void> {
  const entries = [...pools.values()];
  pools.clear();
  if (sweeper) clearInterval(sweeper);
  sweeper = null;
  await Promise.all(entries.map(closeEntry));
}

function openPool(target: PluginDatabaseTarget): Promise<DbClient> {
  return createDbClient({
    driver: target.driver,
    host: target.host,
    port: String(target.port),
    database: target.database,
    username: target.username,
    password: target.password,
    poolMax: pluginPoolMax(),
    ssl: {
      enabled: target.ssl ?? !isLocalDatabaseHost(target.host),
      rejectUnauthorized: target.rejectUnauthorized ?? true,
    },
  });
}

/**
 * Run `fn` on the pool of a plugin's own database. The pool belongs to this
 * module: callers never close the client.
 */
export async function withPluginDatabase<T>(target: PluginDatabaseTarget, fn: (db: DbClient) => Promise<T>): Promise<T> {
  const key = poolKey(target);
  let entry = pools.get(key);
  if (!entry) {
    const opened: PoolEntry = { client: openPool(target), active: 0, lastUsed: Date.now() };
    pools.set(key, opened);
    opened.client.catch(() => {
      if (pools.get(key) === opened) pools.delete(key);
    });
    entry = opened;
  }
  if (!sweeper) {
    sweeper = setInterval(() => sweepPluginDatabasePools(), SWEEP_EVERY_MS);
    sweeper.unref();
  }
  entry.active += 1;
  try {
    return await fn(await entry.client);
  } finally {
    entry.active -= 1;
    entry.lastUsed = Date.now();
  }
}
