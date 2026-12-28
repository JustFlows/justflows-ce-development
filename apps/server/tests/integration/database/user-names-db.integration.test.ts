// SPDX-License-Identifier: MIT
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ensureGuestUser } from "../../../src/lib/auth/guests.js";
import { findUsers, findUserRoles, listUsersPage, searchUsers, updateUser } from "../../../src/lib/auth/users-admin.js";
import { getDb, type DbClient } from "../../../src/lib/database/db.js";
import { runAllMigrations, type DbDriver } from "../../../src/lib/database/run-migrations.js";
import { createPluginUsersApi } from "../../../src/lib/plugins/plugin-users.js";

const dispatchAction = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("../../../src/lib/plugins/plugin-runtime.js", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  getRuntimeHooks: () => ({ dispatchAction, applyFilter: async (_hook: string, value: unknown) => value }),
}));

/**
 * First and last name on accounts (justflows-ce#437) on a real database.
 *
 *   DB_DRIVER=… DB_HOST=… DB_PORT=… DB_USER=… DB_PASSWORD=… \
 *   node scripts/run-database-suites.mjs user-names
 */
const enabled = process.env.USER_NAMES_TEST_DATABASE === "1" && process.env.DB_NAME === "user_names_test";
process.env.APP_SECRET ||= "integration-test-secret-of-at-least-32-chars";

describe.skipIf(!enabled)("first and last name on a real database", () => {
  const siteId = randomUUID();
  const adminId = randomUUID();
  const memberId = randomUUID();
  const nicknameId = randomUUID();
  const admin = { siteId, userId: adminId, role: "administrator" };
  const users = createPluginUsersApi("justflows.demo", siteId);
  const self = (userId: string) => ({ userId, role: "subscriber" });
  let db: DbClient;

  beforeAll(async () => {
    db = await getDb();
    await runAllMigrations(db, process.env.DB_DRIVER as DbDriver);
    const tenantId = randomUUID();
    await db.run("INSERT INTO tenants (id, slug, name, status) VALUES (?, ?, ?, 'active')", [tenantId, `t-${tenantId.slice(0, 8)}`, "Names"]);
    await db.run("INSERT INTO sites (id, tenant_id, name, url) VALUES (?, ?, ?, ?)", [siteId, tenantId, "Names", `https://${siteId}.example`]);
    for (const [id, name, shown, role] of [[adminId, "admin", "Admin", "administrator"], [memberId, "member", "dirk Meij", "subscriber"], [nicknameId, "nick", "catlover", "subscriber"]] as const) {
      await db.run(
        "INSERT INTO users (id, site_id, email, username, display_name, password_hash, role) VALUES (?, ?, ?, ?, ?, 'hash', ?)",
        [id, siteId, `${name}@example.com`, name, shown, role],
      );
    }
    await db.run("INSERT INTO user_additional_roles (user_id, site_id, role, created_at) VALUES (?, ?, 'customer', ?)", [memberId, siteId, "2026-01-01 00:00:00"]);
  }, 120_000);

  beforeEach(() => dispatchAction.mockClear());

  afterAll(async () => {
    await db?.close();
  });

  it("answers an account from before with its display name, split", async () => {
    expect(await findUserRoles(siteId, { userId: memberId })).toMatchObject({ firstName: "dirk", lastName: "Meij", displayName: "dirk Meij" });
  });

  it("lets a person change their own name, once, and announces it", async () => {
    expect(await users.updateProfile!({ userId: memberId }, { firstName: "Dirk", lastName: "Meij" }, self(memberId))).toEqual({ ok: true });
    expect(await findUserRoles(siteId, { userId: memberId })).toMatchObject({ firstName: "Dirk", lastName: "Meij", displayName: "Dirk Meij" });
    expect(await users.updateProfile!({ userId: memberId }, { firstName: "Dirk", lastName: "Meij" }, self(memberId))).toEqual({ ok: true });
    expect(dispatchAction).toHaveBeenCalledTimes(1);
    expect(dispatchAction).toHaveBeenCalledWith("user.updated", { userId: memberId }, expect.objectContaining({ siteId }));
    expect(await users.updateProfile!({ userId: memberId }, { firstName: " ", lastName: "" }, self(memberId))).toMatchObject({ ok: false, status: 400 });
  });

  it("keeps a display name the person chose", async () => {
    await users.updateProfile!({ userId: nicknameId }, { firstName: "Ann", lastName: "Lee" }, self(nicknameId));
    expect(await findUserRoles(siteId, { userId: nicknameId })).toMatchObject({ firstName: "Ann", lastName: "Lee", displayName: "catlover" });
  });

  it("changes a name for staff, and takes a display name only when it is another one", async () => {
    expect(await updateUser(memberId, { displayName: "Dirk Meij", firstName: "Derk" }, admin)).toMatchObject({ status: 200, body: { ok: true, displayName: "Derk Meij" } });
    expect(await updateUser(memberId, { displayName: "DM", firstName: "Dirk" }, admin)).toMatchObject({ body: { displayName: "DM" } });
    expect(await findUserRoles(siteId, { userId: memberId })).toMatchObject({ firstName: "Dirk", lastName: "Meij", displayName: "DM" });
    expect(await users.updateAccount!({ userId: memberId }, { lastName: "Jansen" }, { userId: adminId, role: "" })).toEqual({ ok: true, changed: true });
    expect(await findUserRoles(siteId, { userId: memberId })).toMatchObject({ lastName: "Jansen" });
  });

  it("reads several accounts at once, with their roles, and skips what is not on the site", async () => {
    const found = await findUsers(siteId, [memberId, nicknameId, memberId, randomUUID(), "not-an-id"]);
    expect(found.map((user) => user.id).sort()).toEqual([memberId, nicknameId].sort());
    expect(found.find((user) => user.id === memberId)).toMatchObject({ firstName: "Dirk", roles: ["subscriber", "customer"] });
    expect(await findUsers(randomUUID(), [memberId])).toEqual([]);
    expect(await findUsers(siteId, [])).toEqual([]);
  });

  it("finds people by their real name, word by word, with wildcards taken literally", async () => {
    expect((await searchUsers(siteId, "lee ANN")).map((user) => user.id)).toEqual([nicknameId]);
    expect((await listUsersPage(siteId, { search: "ann lee" })).total).toBe(1);
    expect(await searchUsers(siteId, "a_n")).toEqual([]);
    expect(await searchUsers(siteId, "%")).toEqual([]);
    expect(await searchUsers(siteId, "")).toHaveLength(3);
  });

  it("keeps a guest's name, and shows it", async () => {
    const made = await ensureGuestUser(siteId, { email: "guest@example.com", firstName: "Mia", lastName: "de Wit" }, { userId: "", role: "" }, "test");
    expect(made).toMatchObject({ ok: true, created: true, user: { displayName: "Mia de Wit" } });
    expect(await findUserRoles(siteId, { email: "guest@example.com" })).toMatchObject({ firstName: "Mia", lastName: "de Wit" });
  });
});
