// SPDX-License-Identifier: MIT

import type { PluginDiagnosticResult } from "@justflows/sdk";
import { setTimeout as delay } from "node:timers/promises";
import { eachActiveSite } from "../tenancy/connections.js";
import { runWithTenant } from "../tenancy/context.js";
import { pluginSiteContext } from "./plugin-jobs.js";

/** One site's result of a plugin check registered with `allSites`. */
export interface SiteDiagnosticResult {
  /** The site's address, else its id. */
  site: string;
  result: PluginDiagnosticResult;
}

/** At most this many sites are named in the combined details. */
const NAMED_SITES = 25;

/**
 * One result for the main site's Diagnostics from every site's result: the
 * worst status, the first site with that status in the summary, and each site
 * with a warning or error in the details. When every site is fine, the
 * summary is the sites' own when they agree.
 */
export function combineSiteDiagnostics(results: SiteDiagnosticResult[], options: { skipped?: number } = {}): PluginDiagnosticResult {
  const skipped = options.skipped ?? 0;
  const total = results.length + skipped;
  const problems = [
    ...results.filter((item) => item.result.status === "error"),
    ...results.filter((item) => item.result.status === "warning"),
  ];
  const details: Record<string, string | number | boolean | null> = { sites: total, sitesWithProblems: problems.length };
  if (skipped > 0) details["sitesNotChecked"] = skipped;
  for (const item of problems.slice(0, NAMED_SITES)) details[item.site] = `${item.result.status}: ${item.result.summary}`;
  const unchecked = skipped > 0 ? `; ${skipped} of ${total} sites not checked in time` : "";
  const first = problems[0];
  if (first) {
    const more = problems.length > 1 ? ` (and ${problems.length - 1} more of ${total} sites)` : total > 1 ? ` (1 of ${total} sites)` : "";
    return { status: first.result.status, summary: `${first.site}: ${first.result.summary}${more}${unchecked}`, details };
  }
  if (results.length === 0) {
    return skipped > 0
      ? { status: "warning", summary: `No site was checked in time (${skipped} sites)`, details }
      : { status: "ok", summary: "The plugin is not active on any site", details };
  }
  const summaries = new Set(results.map((item) => item.result.summary));
  const summary = summaries.size === 1 ? results[0]!.result.summary : "OK";
  if (skipped > 0) return { status: "warning", summary: `${summary} on ${results.length} sites${unchecked}`, details };
  return { status: "ok", summary: total > 1 ? `${summary} on all ${total} sites` : summary, details };
}

/**
 * Run a plugin check in the context of every site where the plugin is active,
 * one site at a time, each bounded by `siteTimeoutMs`. Sites not reached
 * before `deadlineMs` are counted as not checked, so the whole run ends in
 * time on an installation with many sites.
 */
export async function runDiagnosticOnEverySite(
  pluginId: string,
  run: () => PluginDiagnosticResult | Promise<PluginDiagnosticResult>,
  options: { siteTimeoutMs?: number; deadlineMs?: number; now?: () => number } = {},
): Promise<PluginDiagnosticResult> {
  const now = options.now ?? Date.now;
  const deadline = now() + (options.deadlineMs ?? 25_000);
  const siteTimeoutMs = options.siteTimeoutMs ?? 5_000;
  const results: SiteDiagnosticResult[] = [];
  let skipped = 0;
  await eachActiveSite(async (siteId) => {
    const context = await pluginSiteContext(pluginId, siteId);
    if (!context) return;
    const site = context.primaryHostname || context.hostname || siteId;
    if (now() >= deadline) {
      skipped += 1;
      return;
    }
    const timer = new AbortController();
    try {
      const result = await Promise.race([
        runWithTenant(context, async () => run()),
        delay(siteTimeoutMs, undefined, { signal: timer.signal }).then(() => {
          throw new Error("Check timed out");
        }),
      ]);
      results.push({ site, result });
    } catch (error) {
      results.push({ site, result: { status: "error", summary: error instanceof Error ? error.message : "Check failed" } });
    } finally {
      timer.abort();
    }
  });
  return combineSiteDiagnostics(results, { skipped });
}
