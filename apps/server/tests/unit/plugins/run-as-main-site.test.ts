// SPDX-License-Identifier: MIT
import { describe, expect, it, vi } from "vitest";

const control = vi.hoisted(() => ({
  name: "control",
  query: async () => [{ tenant_id: "ws-root", name: "Platform", hostname: "root.example.test", user_mode: "isolated", database_mode: "current" }],
}));

vi.mock("../../../src/lib/database/db.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/lib/database/db.js")>()),
  getControlDb: async () => control,
}));
vi.mock("../../../src/lib/tenancy/registry.js", () => ({ installationRootSiteId: async () => "root-site" }));
/** Stands in for the real helper; this file tests the caller's own control-database scope. */
vi.mock("../../../src/lib/tenancy/provision.js", () => ({
  runWithSiteDatabase: async <T>(_siteId: string, fn: () => Promise<T>) => fn(),
  SiteDatabaseUnavailableError: class SiteDatabaseUnavailableError extends Error {},
}));

import type { DbClient } from "../../../src/lib/database/db.js";
import { getDb, runWithDatabase } from "../../../src/lib/database/db.js";
import { runAsMainSite } from "../../../src/lib/plugins/plugin-call-site.js";
import { getTenantContext, runWithTenant } from "../../../src/lib/tenancy/context.js";

describe("runAsMainSite", () => {
  it("leaves a site's own database for the main site's, and runs as the main site", async () => {
    const separate = { name: "customers" } as unknown as DbClient;
    const seen = await runWithDatabase(separate, () =>
      runWithTenant(
        { tenantId: "ws-a", siteId: "site-a", hostname: "a.example.test", userMode: "isolated", databaseMode: "separate", rootSite: false, activePluginIds: null },
        () => runAsMainSite(async () => ({ db: await getDb(), site: getTenantContext()?.siteId })),
      ),
    );
    expect((seen.db as unknown as { name: string }).name).toBe("control");
    expect(seen.site).toBe("root-site");
  });
});
