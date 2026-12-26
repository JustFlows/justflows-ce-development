// SPDX-License-Identifier: MIT
import { describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ stopped: [] as string[], idle: vi.fn(async () => undefined), created: [] as string[] }));
vi.mock("../../../src/lib/jobs/core-jobs.js", () => ({
  getCoreJobScheduler: () => {
    state.created.push("core");
    return { stop: () => state.stopped.push("core") };
  },
}));
vi.mock("../../../src/lib/plugins/plugin-jobs.js", () => ({
  getPluginJobScheduler: () => {
    state.created.push("plugin");
    return { stop: () => state.stopped.push("plugin") };
  },
  getDurableJobQueue: () => {
    state.created.push("queue");
    return { stop: () => state.stopped.push("queue"), idle: state.idle };
  },
}));

const { startJobsProcess, stopBackgroundJobs } = await import("../../../src/lib/jobs/job-process.js");

describe("jobs process", () => {
  it("loads the app, starts every scheduler and stops them on a signal after running jobs end", async () => {
    const load = vi.fn(async () => undefined);
    const exit = vi.fn();
    const log = { log: vi.fn(), error: vi.fn() };
    const started = await startJobsProcess({ load, log, exit, signals: ["SIGUSR2"] });
    expect(load).toHaveBeenCalledTimes(1);
    expect(state.created).toEqual(expect.arrayContaining(["core", "plugin", "queue"]));
    expect(log.log).toHaveBeenCalledWith(expect.stringContaining("serving no requests"));
    process.emit("SIGUSR2", "SIGUSR2");
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(0));
    expect(state.stopped).toEqual(["core", "plugin", "queue"]);
    expect(state.idle).toHaveBeenCalled();
    await started.stop();
    expect(state.stopped).toHaveLength(3);
  });

  it("stops waiting for a run that does not end in time", async () => {
    state.idle.mockImplementationOnce(() => new Promise(() => undefined));
    await expect(stopBackgroundJobs(10)).resolves.toBeUndefined();
  });
});
