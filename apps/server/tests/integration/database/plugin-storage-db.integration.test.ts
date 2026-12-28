// SPDX-License-Identifier: MIT
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getControlDb, getDb, runWithDatabase, type DbClient } from "../../../src/lib/database/db.js";
import { runAllMigrations, type DbDriver } from "../../../src/lib/database/run-migrations.js";
import { createPluginDatabasesApi } from "../../../src/lib/plugins/plugin-databases.js";
import { runWithTenant } from "../../../src/lib/tenancy/context.js";

/**
 * A plugin whose tables are in a database of its own (justflows-ce#430, #431),
 * with one site in the installation database and one in a workspace database.
 *
 *   DB_DRIVER=… DB_HOST=… DB_PORT=… DB_USER=… DB_PASSWORD=… \
 *   node scripts/run-database-suites.mjs plugin-storage
 */
const enabled = process.env.PLUGIN_STORAGE_TEST_DATABASE === "1" && process.env.DB_NAME === "plugin_storage_test";
const [workspaceName = "", pluginName = "", otherName = "", signupName = ""] = (process.env.PLUGIN_STORAGE_TEST_DATABASE_EXTRA ?? "").split(",");
const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "jf-plugin-storage-")));
process.env.APP_SECRET ||= "integration-test-secret-of-at-least-32-chars";
process.env.STORAGE_LOCAL_PATH = path.join(scratch, "uploads");
process.env.PRIVATE_STORAGE_PATH = path.join(scratch, "private");
process.env.PACKAGES_DIR = path.join(scratch, "packages-installed");
process.env.JF_MULTISITE = "true";

const driver = process.env.DB_DRIVER as DbDriver;
const pluginId = "acme.depot";
const tables = [
  {
    name: "items",
    columns: [
      { name: "id", type: "uuid" as const, primary: true },
      { name: "site_id", type: "uuid" as const, notNull: true },
      { name: "label", type: "varchar" as const, length: 64, notNull: true },
    ],
  },
];

describe.skipIf(!enabled)("a plugin with its own database on a real database", () => {
  const tenantId = randomUUID();
  const workspaceTenant = randomUUID();
  const root = randomUUID();
  const near = randomUUID();
  const far = randomUUID();
  let control: DbClient;
  let workspace: DbClient;
  let own: DbClient;
  let other: DbClient;

  const target = (database: string) => ({
    driver,
    host: process.env.DB_HOST ?? "127.0.0.1",
    port: Number(process.env.DB_PORT),
    database,
    username: process.env.DB_USER ?? "",
    password: process.env.DB_PASSWORD ?? "",
    ssl: false,
  });

  /** Runs as the host does for a site: its request context and its database. */
  function on<T>(siteId: string, fn: (api: ReturnType<typeof createPluginDatabasesApi>) => Promise<T>): Promise<T> {
    const db = siteId === far ? workspace : control;
    return runWithTenant(
      {
        tenantId: siteId === far ? workspaceTenant : tenantId,
        siteId,
        hostname: `${siteId}.example`,
        userMode: "isolated",
        databaseMode: siteId === far ? "separate" : "current",
        rootSite: siteId === root,
        activePluginIds: null,
      },
      () => runWithDatabase(db, () => fn(createPluginDatabasesApi(pluginId, siteId, new Set()))),
    );
  }
  const add = (siteId: string, label: string) => on(siteId, (api) => api.insert("items", { id: randomUUID(), label }));
  const labels = (siteId: string) =>
    on(siteId, async (api) => (await api.find("items", {})).map((row) => String(row.label)).sort());
  const activate = (database?: string) =>
    on(root, (api) => api.ensureSchema(tables, database ? { target: target(database) } : undefined));
  async function labelsIn(db: DbClient): Promise<string[]> {
    return (await db.query<{ label: string }>("SELECT label FROM depot_items ORDER BY label")).map((row) => row.label);
  }
  async function hasTable(db: DbClient): Promise<boolean> {
    return db.query("SELECT 1 AS found FROM depot_items LIMIT 1").then(() => true, () => false);
  }
  async function connections(database: string): Promise<number> {
    const rows = await control.query<{ n: number | string }>(
      driver === "postgres"
        ? "SELECT COUNT(*) AS n FROM pg_stat_activity WHERE datname = ?"
        : "SELECT COUNT(*) AS n FROM information_schema.PROCESSLIST WHERE DB = ?",
      [database],
    );
    return Number(rows[0]?.n ?? 0);
  }

  beforeAll(async () => {
    const { openTargetDatabase } = await import("../../../src/lib/plugins/plugin-schema.js");
    const { encryptSecret } = await import("../../../src/lib/security/secret-box.js");
    control = await getDb();
    workspace = await openTargetDatabase(target(workspaceName));
    own = await openTargetDatabase(target(pluginName));
    other = await openTargetDatabase(target(otherName));
    await runAllMigrations(control, driver);
    await runAllMigrations(workspace, driver);
    const dates: Record<string, string> = { [root]: "2026-01-01 00:00:00", [near]: "2026-02-01 00:00:00", [far]: "2026-03-01 00:00:00" };
    const createSite = async (db: DbClient, tenant: string, site: string) => {
      await db.run("INSERT INTO tenants (id, slug, name, status) VALUES (?, ?, ?, 'active')", [tenant, `t-${tenant.slice(0, 8)}`, "Workspace"]).catch(() => undefined);
      await db.run("INSERT INTO sites (id, tenant_id, name, url, created_at) VALUES (?, ?, ?, ?, ?)", [site, tenant, "Site", `https://${site}.example`, dates[site] ?? ""]);
    };
    await createSite(control, tenantId, root);
    await createSite(control, tenantId, near);
    await createSite(control, workspaceTenant, far);
    await createSite(workspace, workspaceTenant, far);
    await control.run(
      `INSERT INTO tenant_databases (id, tenant_id, site_id, mode, status, driver, host, port, database_name, username, password_ciphertext, created_at, updated_at)
       VALUES (?, ?, NULL, 'separate', 'ready', ?, ?, ?, ?, ?, ?, ?, ?)`,
      [randomUUID(), workspaceTenant, driver, target("").host, target("").port, workspaceName, target("").username, encryptSecret(target("").password), "2026-03-01 00:00:00", "2026-03-01 00:00:00"],
    );
  }, 180_000);

  beforeEach(async () => {
    for (const db of [control, workspace, own, other]) {
      await db.run("DROP TABLE IF EXISTS depot_items");
    }
    for (const db of [control, workspace]) {
      await db.run("DELETE FROM plugin_data WHERE plugin_id = ?", [pluginId]);
      await db.run("DELETE FROM plugins WHERE plugin_id = ?", [pluginId]);
    }
  });

  afterAll(async () => {
    const { closePluginDatabasePools } = await import("../../../src/lib/plugins/plugin-database-pools.js").catch(() => ({ closePluginDatabasePools: async () => undefined }));
    await closePluginDatabasePools();
    for (const db of [workspace, own, other]) await db?.close();
    await (await getControlDb()).close();
    fs.rmSync(scratch, { recursive: true, force: true });
  });

  it("keeps every site's rows in the plugin's database, apart per site", async () => {
    expect(await activate(pluginName)).toMatchObject({ ok: true });
    for (const site of [near, far]) {
      expect(await on(site, (api) => api.ensureSchema(tables))).toMatchObject({ ok: true });
      expect(await on(site, (api) => api.columns("items"))).toEqual(["id", "site_id", "label"]);
    }
    await add(root, "root");
    await add(near, "near");
    await add(far, "far");
    await on(far, (api) => api.transaction(async (tx) => { await tx.insert("items", { id: randomUUID(), label: "far-tx" }); }));

    expect(await labelsIn(own)).toEqual(["far", "far-tx", "near", "root"]);
    expect(await hasTable(control)).toBe(false);
    expect(await hasTable(workspace)).toBe(false);
    expect(await labels(root)).toEqual(["root"]);
    expect(await labels(near)).toEqual(["near"]);
    expect(await labels(far)).toEqual(["far", "far-tx"]);

    /** The next start decides the same, now that other sites have rows there. */
    expect(await activate(pluginName)).toMatchObject({ ok: true });
    expect(await labels(far)).toEqual(["far", "far-tx"]);
  }, 60_000);

  it("answers many calls at once over a bounded number of connections", async () => {
    await activate(pluginName);
    await add(root, "one");
    const before = await connections(pluginName);
    let running = true;
    let peak = 0;
    const watch = (async () => {
      while (running) peak = Math.max(peak, await connections(pluginName));
    })();
    const reads = await Promise.all(Array.from({ length: 300 }, () => labels(root)));
    await Promise.all(Array.from({ length: 40 }, () =>
      on(root, (api) => api.transaction(async (tx) => {
        await tx.find("items", {});
        expect(await api.columns("items")).toHaveLength(3);
      }))));
    running = false;
    await watch;
    expect(reads.every((rows) => rows.length === 1)).toBe(true);
    expect(peak).toBeGreaterThan(0);
    expect(peak).toBeLessThanOrEqual(before + 10);
  }, 60_000);

  it("leaves rows other sites already have where they are, and upgrades those tables", async () => {
    expect(await activate()).toMatchObject({ ok: true });
    await add(near, "near");
    await add(far, "far");
    expect(await activate(pluginName)).toMatchObject({ ok: true });
    await add(root, "root");
    expect(await labels(near)).toEqual(["near"]);
    expect(await labels(far)).toEqual(["far"]);
    expect(await labelsIn(own)).toEqual(["root"]);

    const wider = [{ ...tables[0]!, columns: [...tables[0]!.columns, { name: "note", type: "varchar" as const, length: 32 }] }];
    expect(await on(root, (api) => api.ensureSchema(wider, { target: target(pluginName) }))).toMatchObject({ ok: true });
    for (const site of [root, near, far]) expect(await on(site, (api) => api.columns("items"))).toContain("note");
  }, 60_000);

  it("creates missing tables in a workspace database added after setup", async () => {
    await activate();
    await workspace.run("DROP TABLE depot_items");
    expect(await on(far, (api) => api.ensureSchema(tables))).toMatchObject({ ok: true });
    await add(far, "far");
    expect(await labelsIn(workspace)).toEqual(["far"]);
  }, 60_000);

  it("refuses another database while other sites have rows in the current one", async () => {
    await activate(pluginName);
    await add(far, "far");
    for (const next of [otherName, undefined]) {
      expect(await activate(next)).toMatchObject({ ok: false, error: expect.stringMatching(/Other sites keep their data/) });
    }
    expect(await labels(far)).toEqual(["far"]);
    await on(far, (api) => api.clear(tables));
    expect(await activate(otherName)).toMatchObject({ ok: true });
    await add(far, "moved");
    expect(await labelsIn(other)).toEqual(["moved"]);
  }, 60_000);

  it("removes one site's rows only, and drops the tables only on an explicit delete", async () => {
    const { purgePluginStorage } = await import("../../../src/lib/plugins/plugin-purge.js");
    await activate(pluginName);
    for (const [site, label] of [[root, "root"], [near, "near"], [far, "far"]] as const) await add(site, label);

    expect(await on(far, () => purgePluginStorage(far, pluginId))).toMatchObject({ ok: true });
    expect(await labelsIn(own)).toEqual(["near", "root"]);

    expect(await on(root, () => purgePluginStorage(root, pluginId))).toMatchObject({ ok: true });
    expect(await labelsIn(own)).toEqual(["near"]);

    expect(await activate(pluginName)).toMatchObject({ ok: true });
    expect(await labels(near)).toEqual(["near"]);
    expect(await on(root, () => purgePluginStorage(root, pluginId, { deleteOtherSites: true }))).toMatchObject({ ok: true });
    expect(await hasTable(own)).toBe(false);
  }, 60_000);

  it("carries a site's rows through backup and restore", async () => {
    const { buildSiteBackup } = await import("../../../src/lib/backup/workspace-backup.js");
    const { openBackup } = await import("../../../src/lib/backup/archive-crypto.js");
    const { openBackupContainer } = await import("../../../src/lib/backup/backup-container.js");
    const { restoreSingleSite } = await import("../../../src/lib/backup/restore-backup.js");
    await activate(pluginName);
    await add(root, "root");
    await add(near, "near");
    await control.run(
      "INSERT INTO plugins (id, site_id, plugin_id, version, status, manifest, approved_permissions) VALUES (?, ?, ?, '1.0.0', 'installed', '{}', '[]')",
      [randomUUID(), near, pluginId],
    );
    const passphrase = "integration passphrase";
    const { archive } = await on(near, () => buildSiteBackup(near, { passphrase, createdAt: new Date().toISOString(), databaseDriver: driver, coreVersion: "1.5.3" }));
    await on(near, (api) => api.clear(tables));
    await add(near, "newer");
    const reader = openBackupContainer(openBackup(archive, passphrase).plaintext);
    const actorId = randomUUID();
    await control.run("INSERT INTO users (id, site_id, email, username, display_name, password_hash, role) VALUES (?, ?, 'op@example.com', 'op', 'Operator', 'hash', 'administrator')", [actorId, near]);
    await on(near, () => restoreSingleSite({ targetSiteId: near, installationRoot: false, operator: false, actorId, reader, plan: {} }));
    expect(await labels(near)).toEqual(["near"]);
    expect(await labelsIn(own)).toEqual(["near", "root"]);
  }, 120_000);

  it("creates a plugin's workspace in the database chosen for new workspaces (#434)", async () => {
    const { createPluginTenancyApi } = await import("../../../src/lib/plugins/plugin-tenancy.js");
    const { encryptSecret } = await import("../../../src/lib/security/secret-box.js");
    const { openTargetDatabase } = await import("../../../src/lib/plugins/plugin-schema.js");
    const slug = `s-${randomUUID().slice(0, 8)}`;
    const create = () =>
      on(root, () => createPluginTenancyApi(pluginId, new Set(["platform:tenancy"] as const)).createWorkspace({
        name: "Seller", slug, userMode: "isolated", databaseMode: "separate", siteName: "Seller", hostname: `${slug}.example.test`,
        admin: { email: `${slug}@example.test`, username: slug, displayName: "Seller", password: "a-long-enough-password-1" },
      }));
    await control.run("DELETE FROM platform_settings WHERE setting_key = 'saas'");
    expect(await create()).toMatchObject({ ok: false, status: 412 });
    expect(await control.query("SELECT id FROM tenants WHERE slug = ?", [slug])).toEqual([]);

    const { password, ...connection } = target(signupName);
    await control.run("INSERT INTO platform_settings (setting_key, value, updated_at) VALUES ('saas', ?, ?)", [
      JSON.stringify({ signupEnabled: false, baseDomain: "example.test", signupDatabaseMode: "separate", signupDatabase: { ...connection, passwordCiphertext: encryptSecret(password) } }),
      "2026-12-28 12:00:00",
    ]);
    const made = await create();
    expect(made).toMatchObject({ ok: true, hostname: `${slug}.example.test` });
    expect(JSON.stringify(made)).not.toContain(signupName);
    if (!made.ok) return;
    const chosen = await openTargetDatabase(target(signupName));
    try {
      expect(await chosen.query("SELECT email FROM users WHERE site_id = ?", [made.siteId])).toEqual([{ email: `${slug}@example.test` }]);
    } finally {
      await chosen.close();
    }
    expect(await control.query("SELECT id FROM users WHERE site_id = ?", [made.siteId])).toEqual([]);
    expect(await control.query("SELECT mode, status, database_name FROM tenant_databases WHERE tenant_id = ?", [made.tenantId])).toEqual([
      { mode: "separate", status: "ready", database_name: signupName },
    ]);
  }, 180_000);
});
