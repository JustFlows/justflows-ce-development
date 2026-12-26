// SPDX-License-Identifier: MIT
import { afterEach, describe, expect, it, vi } from "vitest";

const started = vi.hoisted(() => ({ count: 0 }));
vi.mock("../../../src/lib/jobs/job-queue.js", () => ({
  DurableJobQueue: class {
    start() {
      started.count += 1;
    }
  },
}));
vi.mock("../../../src/lib/database/db.js", () => ({ getDb: async () => ({}), getControlDb: async () => ({}) }));

afterEach(() => {
  delete process.env.JF_PROCESS_ROLE;
  started.count = 0;
  vi.resetModules();
});

describe("plugin jobs by process role", () => {
  it("a web process queues plugin runs but does not poll for them or run cron", async () => {
    process.env.JF_PROCESS_ROLE = "web";
    const { getDurableJobQueue, getPluginJobScheduler } = await import("../../../src/lib/plugins/plugin-jobs.js");
    getDurableJobQueue();
    expect(started.count).toBe(0);
    expect(getPluginJobScheduler().isRunning()).toBe(false);
  });

  it("a jobs process runs both", async () => {
    process.env.JF_PROCESS_ROLE = "jobs";
    const { getDurableJobQueue, getPluginJobScheduler } = await import("../../../src/lib/plugins/plugin-jobs.js");
    getDurableJobQueue();
    expect(started.count).toBe(1);
    const scheduler = getPluginJobScheduler();
    expect(scheduler.isRunning()).toBe(true);
    scheduler.stop();
  });
});
