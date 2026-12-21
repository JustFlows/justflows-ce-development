// SPDX-License-Identifier: MIT

import { beforeEach, describe, expect, it, vi } from "vitest";

const sites = vi.hoisted(() => ({
  list: [] as Array<{ id: string; host: string; active: boolean }>,
}));

vi.mock("../../../src/lib/tenancy/connections.js", () => ({
  eachActiveSite: async (fn: (siteId: string) => Promise<void>) => {
    for (const site of sites.list) await fn(site.id);
  },
}));
vi.mock("../../../src/lib/plugins/plugin-jobs.js", () => ({
  pluginSiteContext: async (_pluginId: string, siteId: string) => {
    const site = sites.list.find((item) => item.id === siteId);
    if (!site?.active) return null;
    return { tenantId: "t", siteId, hostname: site.host, userMode: "isolated", databaseMode: "current", rootSite: siteId === "a", activePluginIds: new Set(), disabledPluginIds: new Set() };
  },
}));

import { getTenantContext } from "../../../src/lib/tenancy/context.js";
import { combineSiteDiagnostics, runDiagnosticOnEverySite } from "../../../src/lib/plugins/plugin-site-diagnostics.js";

beforeEach(() => {
  sites.list = [
    { id: "a", host: "main.localhost", active: true },
    { id: "b", host: "shop-b.localhost", active: true },
    { id: "c", host: "off.localhost", active: false },
    { id: "d", host: "shop-d.localhost", active: true },
  ];
});

describe("plugin checks on every site", () => {
  it("runs the check in each active site's context and agrees when all are fine", async () => {
    const seen: string[] = [];
    const result = await runDiagnosticOnEverySite("acme.shop", () => {
      seen.push(getTenantContext()?.siteId ?? "none");
      return { status: "ok", summary: "All 4 migrations applied" };
    });
    expect(seen).toEqual(["a", "b", "d"]);
    expect(result).toEqual({ status: "ok", summary: "All 4 migrations applied on all 3 sites", details: { sites: 3, sitesWithProblems: 0 } });
  });

  it("names the sites with a problem, errors first", async () => {
    const result = await runDiagnosticOnEverySite("acme.shop", () => {
      const site = getTenantContext()?.siteId;
      if (site === "b") return { status: "warning", summary: "1 waiting" };
      if (site === "d") throw new Error("table missing");
      return { status: "ok", summary: "fine" };
    });
    expect(result).toEqual({
      status: "error",
      summary: "shop-d.localhost: table missing (and 1 more of 3 sites)",
      details: { sites: 3, sitesWithProblems: 2, "shop-d.localhost": "error: table missing", "shop-b.localhost": "warning: 1 waiting" },
    });
  });

  it("times out one slow site without stopping the others", async () => {
    const result = await runDiagnosticOnEverySite(
      "acme.shop",
      () => (getTenantContext()?.siteId === "b" ? new Promise<never>(() => {}) : { status: "ok", summary: "fine" }),
      { siteTimeoutMs: 10 },
    );
    expect(result.status).toBe("error");
    expect(result.summary).toBe("shop-b.localhost: Check timed out (1 of 3 sites)");
  });

  it("counts sites past the deadline as not checked", async () => {
    let clock = 0;
    const result = await runDiagnosticOnEverySite("acme.shop", () => {
      clock += 100;
      return { status: "ok", summary: "fine" };
    }, { deadlineMs: 150, now: () => clock });
    expect(result).toEqual({
      status: "warning",
      summary: "fine on 2 sites; 1 of 3 sites not checked in time",
      details: { sites: 3, sitesWithProblems: 0, sitesNotChecked: 1 },
    });
  });

  it("keeps a single site's wording and says when the plugin runs nowhere", () => {
    expect(combineSiteDiagnostics([{ site: "main.localhost", result: { status: "ok", summary: "Ready" } }]).summary).toBe("Ready");
    expect(combineSiteDiagnostics([{ site: "main.localhost", result: { status: "warning", summary: "Not set up" } }]).summary).toBe("main.localhost: Not set up");
    expect(combineSiteDiagnostics([]).summary).toBe("The plugin is not active on any site");
    expect(combineSiteDiagnostics([
      { site: "a", result: { status: "ok", summary: "Ready" } },
      { site: "b", result: { status: "ok", summary: "Set" } },
    ]).summary).toBe("OK on all 2 sites");
  });
});
