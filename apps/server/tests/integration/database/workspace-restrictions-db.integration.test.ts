// SPDX-License-Identifier: MIT

import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "../../../src/lib/database/db.js";
import { runAllMigrations, type DbDriver } from "../../../src/lib/database/run-migrations.js";

vi.mock("../../../src/lib/tenancy/multisite.js", () => ({ multisiteEnabled: () => true, multisiteEnvFlag: () => true }));

const { clearRestriction, publishRefusal, restrictionForSite, restrictionForWorkspace, setRestriction } = await import(
  "../../../src/lib/tenancy/restrictions.js"
);

/**
 * Workspace restrictions on a real database. Every publish asks for the
 * site's restriction, and `sites.tenant_id` is a UUID on PostgreSQL while
 * `workspace_restrictions.tenant_id` is a VARCHAR (justflows-ce#427).
 *
 *   WORKSPACE_RESTRICTIONS_TEST_DATABASE=1 DB_NAME=workspace_restrictions_test DB_DRIVER=postgres|mysql|mariadb \
 *   DB_HOST=… DB_PORT=… DB_USER=… DB_PASSWORD=… \
 *   pnpm vitest run tests/integration/database/workspace-restrictions-db.integration.test.ts
 */
const enabled = process.env.WORKSPACE_RESTRICTIONS_TEST_DATABASE === "1" && process.env.DB_NAME === "workspace_restrictions_test";

describe.skipIf(!enabled)("workspace restrictions on a real database", () => {
  const root = { tenant: randomUUID(), site: randomUUID() };
  const shop = { tenant: randomUUID(), siteOne: randomUUID(), siteTwo: randomUUID() };
  const other = { tenant: randomUUID(), site: randomUUID() };
  const PLUGIN = "justflows.kyc";

  beforeAll(async () => {
    const db = await getDb();
    await runAllMigrations(db, process.env.DB_DRIVER as DbDriver);
    const tenant = (id: string, slug: string) => db.run("INSERT INTO tenants (id, slug, name, status) VALUES (?, ?, ?, 'active')", [id, slug, slug]);
    const site = (id: string, tenantId: string, created: string) => db.run(
      "INSERT INTO sites (id, tenant_id, name, url, status, created_at) VALUES (?, ?, 'Site', ?, 'active', ?)",
      [id, tenantId, `https://${id}.example.test`, created],
    );
    await tenant(root.tenant, `root-${root.tenant.slice(0, 8)}`);
    await tenant(shop.tenant, `shop-${shop.tenant.slice(0, 8)}`);
    await tenant(other.tenant, `other-${other.tenant.slice(0, 8)}`);
    await site(root.site, root.tenant, "2000-01-01 00:00:00");
    await site(shop.siteOne, shop.tenant, "2024-01-01 00:00:00");
    await site(shop.siteTwo, shop.tenant, "2024-01-02 00:00:00");
    await site(other.site, other.tenant, "2024-01-03 00:00:00");
  }, 180_000);

  beforeEach(async () => {
    await (await getDb()).run("DELETE FROM workspace_restrictions");
  });

  afterAll(async () => {
    await (await getDb()).close();
  });

  it("lets every site publish while nothing is restricted", async () => {
    for (const siteId of [root.site, shop.siteOne, other.site]) expect(await publishRefusal(siteId)).toBeNull();
  });

  it("refuses publishing on both sites of a restricted workspace and nowhere else, until it is lifted", async () => {
    await setRestriction({ tenantId: shop.tenant, pluginId: PLUGIN, adminPath: "verify", reason: "Verify first" }, `plugin:${PLUGIN}`);
    for (const siteId of [shop.siteOne, shop.siteTwo]) {
      expect(await publishRefusal(siteId)).toMatchObject({ code: "workspace_restricted", url: `/admin/plugins/${PLUGIN}/verify` });
    }
    expect((await restrictionForWorkspace(shop.tenant))?.reason).toBe("Verify first");
    expect(await publishRefusal(root.site)).toBeNull();
    expect(await publishRefusal(other.site)).toBeNull();
    expect(await clearRestriction(shop.tenant, PLUGIN)).toBe(true);
    expect(await publishRefusal(shop.siteOne)).toBeNull();
  });

  it("answers null for a site that does not exist", async () => {
    expect(await restrictionForSite(randomUUID())).toBeNull();
  });
});
