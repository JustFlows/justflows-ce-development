// SPDX-License-Identifier: MIT
import { describe, expect, it, vi } from "vitest";

/** A plugin's call to its own route on the main site (`PluginCallRequest.mainSite`, SDK 1.12.0). */
const ROOT = "root-site";
const control = {
  async query(sql: string) {
    if (sql.includes("FROM sites s")) return [{ tenant_id: "ws-root", name: "Main", hostname: "main.test", user_mode: "isolated", database_mode: "current" }];
    return [];
  },
};
vi.mock("../../../src/lib/database/db.js", () => ({
  getControlDb: async () => control,
  getDb: async () => control,
  runWithDatabase: (_db: unknown, fn: () => unknown) => fn(),
}));
vi.mock("../../../src/lib/tenancy/registry.js", () => ({ installationRootSiteId: async () => ROOT }));
vi.mock("../../../src/lib/tenancy/provision.js", () => ({
  runWithSiteDatabase: (_id: string, fn: () => unknown) => fn(),
  SiteDatabaseUnavailableError: class SiteDatabaseUnavailableError extends Error {},
}));

import { runPluginCallOnMainSite } from "../../../src/lib/plugins/plugin-call-site.js";
import { getTenantContext, runWithTenant } from "../../../src/lib/tenancy/context.js";
import { runAsDelegate } from "../../../src/lib/security/delegated-call.js";

const store = { tenantId: "ws-a", siteId: "site-a", hostname: "a.test", userMode: "isolated" as const, databaseMode: "current" as const, activePluginIds: null };
const call = { callerId: "justflows.shop", targetId: "justflows.shop", method: "POST", path: "channel/payments" };

describe("a plugin's call to its own main-site route", () => {
  it("runs as the main site and names the calling site and workspace", async () => {
    const seen: Array<{ site: unknown; ranOn: string | undefined }> = [];
    const result = await runWithTenant(store, () =>
      runPluginCallOnMainSite(async (site) => {
        seen.push({ site, ranOn: getTenantContext()?.siteId });
        return { status: 200, body: {} };
      }, call),
    );
    expect(result.status).toBe(200);
    expect(seen).toEqual([{ site: { siteId: "site-a", tenantId: "ws-a", rootSite: false }, ranOn: ROOT }]);
  });

  it("refuses an AI agent or API key, and a call without a site", async () => {
    const run = vi.fn(async () => ({ status: 200, body: {} }));
    const delegated = await runWithTenant(store, () => runAsDelegate({ kind: "mcp", client: "Claude" } as never, () => runPluginCallOnMainSite(run, call)));
    expect(delegated.status).toBe(403);
    expect((await runPluginCallOnMainSite(run, call)).status).toBe(403);
    expect(run).not.toHaveBeenCalled();
  });
});
