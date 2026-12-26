// SPDX-License-Identifier: MIT

import { getCoreJobScheduler } from "./core-jobs.js";
import { getDurableJobQueue, getPluginJobScheduler } from "../plugins/plugin-jobs.js";

/**
 * The life of a `jobs` process (`JF_PROCESS_ROLE=jobs`): it loads the app so
 * every core and plugin job is registered, then only runs jobs. The schedulers'
 * timers do not keep Node alive, so a keep-alive timer does until a stop
 * signal, which lets running queued jobs finish first.
 */

/** Stop starting jobs and wait, at most `timeoutMs`, for the queued runs in progress. */
export async function stopBackgroundJobs(timeoutMs = 30_000): Promise<void> {
  getCoreJobScheduler().stop();
  getPluginJobScheduler().stop();
  const queue = getDurableJobQueue();
  queue.stop();
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    queue.idle(),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, timeoutMs);
      timer.unref?.();
    }),
  ]);
  clearTimeout(timer);
}

export interface JobsProcessOptions {
  /** Loads the app and registers its jobs. */
  load: () => Promise<unknown>;
  log?: Pick<Console, "log" | "error">;
  signals?: NodeJS.Signals[];
  exit?: (code: number) => void;
}

/** Run as a jobs-only process: no port, no requests. Resolves once the app is loaded. */
export async function startJobsProcess(options: JobsProcessOptions): Promise<{ stop: () => Promise<void> }> {
  const log = options.log ?? console;
  const exit = options.exit ?? ((code: number) => process.exit(code));
  await options.load();
  /** Start them even if nothing asked for a scheduler yet. */
  getCoreJobScheduler();
  getPluginJobScheduler();
  getDurableJobQueue();
  const keepAlive = setInterval(() => undefined, 60_000);
  let stopping: Promise<void> | null = null;
  const stop = () => {
    stopping ??= (async () => {
      log.log("> Justflows jobs process stopping; waiting for running jobs");
      clearInterval(keepAlive);
      await stopBackgroundJobs();
    })();
    return stopping;
  };
  for (const signal of options.signals ?? ["SIGTERM", "SIGINT"]) {
    process.once(signal, () => {
      void stop().then(() => exit(0), (err: unknown) => {
        log.error(err);
        exit(1);
      });
    });
  }
  log.log("> Justflows jobs process ready: running background jobs, serving no requests");
  return { stop };
}
