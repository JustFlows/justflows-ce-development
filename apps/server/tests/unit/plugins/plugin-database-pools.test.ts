// SPDX-License-Identifier: MIT

import { afterEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ configs: [] as Record<string, unknown>[], closed: 0, fail: false }));
vi.mock("../../../src/lib/database/db.js", () => ({
  createDbClient: async (config: Record<string, unknown>) => {
    state.configs.push(config);
    if (state.fail) throw new Error("connection refused");
    return { close: async () => { state.closed += 1; } };
  },
}));

const { closePluginDatabasePools, pluginPoolMax, sweepPluginDatabasePools, withPluginDatabase } = await import(
  "../../../src/lib/plugins/plugin-database-pools.js"
);
const target = { driver: "postgres" as const, host: "127.0.0.1", port: 5432, database: "depot", username: "depot", password: "one", ssl: false };
const LATER = 10 * 60_000;

describe("plugin database pools", () => {
  afterEach(async () => {
    await closePluginDatabasePools();
    state.configs.length = 0;
    state.closed = 0;
    state.fail = false;
  });

  it("reads the connection limit from the environment and keeps it in range", () => {
    const max = (value?: string) => pluginPoolMax({ PLUGIN_DATABASE_POOL_MAX: value });
    expect([max(), max(""), max("25"), max("500"), max("0"), max("2.5"), max("many")]).toEqual([10, 10, 25, 100, 10, 10, 10]);
  });

  it("shares one pool per database and credentials, and never closes it after a call", async () => {
    await Promise.all(Array.from({ length: 5 }, () => withPluginDatabase({ ...target }, async () => undefined)));
    expect(state.configs).toHaveLength(1);
    expect(state.configs[0]).toMatchObject({ database: "depot", poolMax: 10, ssl: { enabled: false } });
    expect(state.closed).toBe(0);
    await withPluginDatabase({ ...target, password: "two" }, async () => undefined);
    expect(state.configs).toHaveLength(2);
  });

  it("closes an unused pool, but never one with a call running", async () => {
    let finish = () => {};
    const running = withPluginDatabase(target, () => new Promise<void>((resolve) => { finish = resolve; }));
    await vi.waitFor(() => expect(state.configs).toHaveLength(1));
    sweepPluginDatabasePools(Date.now() + LATER);
    expect(state.closed).toBe(0);
    await new Promise((resolve) => setTimeout(resolve, 0));
    finish();
    await running;
    sweepPluginDatabasePools(Date.now());
    expect(state.closed).toBe(0);
    sweepPluginDatabasePools(Date.now() + LATER);
    await vi.waitFor(() => expect(state.closed).toBe(1));
  });

  it("opens again after a failed connection", async () => {
    state.fail = true;
    await expect(withPluginDatabase(target, async () => undefined)).rejects.toThrow("connection refused");
    state.fail = false;
    await expect(withPluginDatabase(target, async () => "ok")).resolves.toBe("ok");
  });
});
