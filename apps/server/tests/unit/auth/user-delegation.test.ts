// SPDX-License-Identifier: MIT

import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  users: new Map<string, string>(),
  policies: new Map<string, Record<string, unknown>>(),
  roles: new Map<string, string[]>(),
  run: vi.fn(async () => undefined),
  execute: vi.fn(async () => 1),
}));

const client = vi.hoisted(() => ({
  async query(sql: string, params: unknown[] = []) {
    if (sql.includes("FROM user_access_policies")) {
      const row = db.policies.get(String(params[0]));
      if (!row) return [];
      const roleId = row.role_id as string | null;
      return [{ ...row, capabilities_json: roleId ? JSON.stringify(db.roles.get(roleId) ?? []) : null }];
    }
    if (sql.includes("FROM access_roles")) {
      const caps = db.roles.get(String(params[0]));
      return caps ? [{ id: params[0], capabilities_json: JSON.stringify(caps) }] : [];
    }
    if (sql.startsWith("SELECT email, username")) {
      const role = db.users.get(String(params[0]));
      return role ? [{ email: `${String(params[0])}@example.com`, username: String(params[0]), role, display_name: "" }] : [];
    }
    if (/^SELECT role(, display_name, first_name, last_name)? FROM users/.test(sql)) {
      const role = db.users.get(String(params[0]));
      return role ? [{ role }] : [];
    }
    if (sql.startsWith("SELECT id, email, username, display_name, first_name, last_name, birth_date")) return [{ id: params[0], email: "noah@example.com", username: "noah", display_name: "Noah", birth_date: "2014-08-12", role: "subscriber", created_at: "2026-11-17", updated_at: null, totp_confirmed_at: null }];
    if (sql.includes("COUNT(*)")) return [{ count: 2 }];
    return [];
  },
  run: (...args: unknown[]) => db.run(...(args as [])),
  execute: (...args: unknown[]) => db.execute(...(args as [])),
  transaction: async (fn: (tx: unknown) => Promise<void>) => fn({ run: db.run }),
}));

vi.mock("../../../src/lib/database/db.js", () => ({ getDb: async () => client }));
vi.mock("../../../src/lib/plugins/plugin-runtime.js", () => ({
  getPluginLoader: () => null,
  getRuntimeHooks: () => ({ dispatchAction: async () => undefined }),
}));
vi.mock("../../../src/lib/security/audit-log.js", () => ({ auditLog: async () => undefined }));
vi.mock("../../../src/lib/auth/auth-session.js", () => ({ revokeUserSessions: async () => undefined }));
vi.mock("../../../src/lib/auth/plugin-role-fallback.js", () => ({
  effectivePrimaryRole: async (_site: string, role: string) => role,
}));
vi.mock("../../../src/lib/settings/general-settings.js", () => ({
  getGeneralSettings: async () => ({ defaultRole: "subscriber" }),
}));
vi.mock("../../../src/lib/tenancy/quotas.js", () => ({ enforceQuota: async () => null }));
vi.mock("../../../src/lib/http/webhooks.js", () => ({ emitWebhookEvent: async () => undefined }));

import { createUser, deleteUser, getUserWithAccess, updateUser } from "../../../src/lib/auth/users-admin.js";
import { createRole, updateRole } from "../../../src/lib/auth/roles-admin.js";

const manager = { siteId: "site-1", userId: "mgr", role: "subscriber" };

beforeEach(() => {
  db.users.clear();
  db.policies.clear();
  db.roles.clear();
  db.run.mockClear();
  db.users.set("mgr", "subscriber");
  db.users.set("other", "subscriber");
  db.users.set("admin", "administrator");
  db.roles.set("user-manager", ["users:read", "users:manage"]);
  db.policies.set("mgr", { role_id: "user-manager", grants_json: "[]", denies_json: "[]", scopes_json: "{}" });
});

describe("delegated user management", () => {
  it("cannot promote its own primary role to administrator", async () => {
    const result = await updateUser("mgr", { role: "administrator" }, manager);
    expect(result.status).toBe(403);
    expect(db.run).not.toHaveBeenCalledWith(expect.stringContaining("UPDATE users SET role"), expect.anything());
  });

  it("cannot promote another account it controls or create an administrator", async () => {
    expect((await updateUser("other", { role: "administrator" }, manager)).status).toBe(403);
    expect((await updateUser("other", { role: "editor" }, manager)).status).toBe(403);
    expect((await updateUser("other", { grants: ["settings:manage"] }, manager)).status).toBe(403);
    const created = await createUser(
      { email: "x@example.com", username: "xx", displayName: "X", password: "a-Long-passw0rd!", role: "administrator" },
      manager,
    );
    expect(created.status).toBe(403);
  });

  it("cannot change or delete an administrator", async () => {
    expect((await updateUser("admin", { role: "subscriber" }, manager)).status).toBe(403);
    expect((await deleteUser("admin", manager)).status).toBe(403);
  });

  /** Whoever sets the email can reset the password and sign in as that user. */
  it("cannot change the email or username of, or delete, someone with access it lacks", async () => {
    db.users.set("ed", "editor");
    const email = await updateUser("ed", { email: "mgr-owned@example.com" }, manager);
    expect(email.status).toBe(403);
    expect((await updateUser("ed", { username: "taken-over" }, manager)).status).toBe(403);
    expect((await deleteUser("ed", manager)).status).toBe(403);
    expect(db.run).not.toHaveBeenCalledWith(expect.stringContaining("UPDATE users SET email"), expect.anything());
    expect(db.run).not.toHaveBeenCalledWith(expect.stringContaining("DELETE FROM users"), expect.anything());
  });

  it("still changes a subscriber's email, deletes a subscriber, and accepts an unchanged email", async () => {
    db.users.set("ed", "editor");
    expect((await updateUser("ed", { email: "ed@example.com", displayName: "Ed" }, manager)).status).toBe(200);
    expect((await updateUser("other", { email: "new-other@example.com" }, manager)).status).toBe(200);
    expect((await deleteUser("other", manager)).status).toBe(200);
  });

  it("can still assign roles within its own access and the site's default role", async () => {
    expect((await updateUser("other", { roleId: "user-manager" }, manager)).status).toBe(200);
    expect((await updateUser("other", { role: "subscriber" }, manager)).status).toBe(200);
  });

  it("cannot widen a custom role beyond its own access", async () => {
    expect((await updateRole("user-manager", { name: "UM", capabilities: ["users:manage", "settings:manage"] }, manager)).status).toBe(403);
    expect((await createRole({ name: "Root", capabilities: ["settings:manage"] }, manager)).status).toBe(403);
  });

  it("limits an administrator's API key to the key's own capabilities", async () => {
    const keyActor = { siteId: "site-1", userId: "admin", role: "administrator", capabilityCeiling: ["users:manage", "users:read"] };
    expect((await updateUser("other", { role: "administrator" }, keyActor)).status).toBe(403);
    expect((await updateUser("other", { role: "administrator" }, { siteId: "site-1", userId: "admin", role: "administrator" })).status).toBe(200);
  });

  it("cannot hand out a capability it only holds within a scope", async () => {
    db.roles.set("scoped-manager", ["users:read", "users:manage", "content:update"]);
    db.policies.set("mgr", {
      role_id: "scoped-manager",
      grants_json: "[]",
      denies_json: "[]",
      scopes_json: JSON.stringify({ "content:update": { ownership: "self" } }),
    });
    const widen = { grants: ["content:update"], scopes: { "content:update": { ownership: "any" as const } } };
    expect((await updateUser("other", widen, manager)).status).toBe(403);
    expect((await updateUser("mgr", widen, manager)).status).toBe(400); // own policy is never self-editable
    expect((await updateUser("other", { grants: ["content:update"] }, manager)).status).toBe(403);
    expect((await createRole({ name: "Editors", capabilities: ["content:update"] }, manager)).status).toBe(403);
    // Unscoped capabilities stay delegable.
    expect((await updateUser("other", { grants: ["users:read"] }, manager)).status).toBe(200);
  });

  it("treats a scoped API key as unable to delegate anything beyond the default role", async () => {
    const keyActor = {
      siteId: "site-1",
      userId: "admin",
      role: "administrator",
      capabilityCeiling: ["users:manage", "users:read", "content:update"],
      scopeCeiling: { contentTypes: ["post"] },
    };
    expect((await updateUser("other", { grants: ["content:update"] }, keyActor)).status).toBe(403);
    expect((await updateUser("other", { role: "subscriber" }, keyActor)).status).toBe(200);
  });

  it("does not turn the default role into grantable capabilities", async () => {
    // subscriber is the default role; its capabilities are not the manager's own.
    expect((await updateUser("other", { grants: ["content:read"] }, manager)).status).toBe(403);
  });
});

describe("date of birth on the user page", () => {
  it("is returned with the user and saved when an administrator changes it", async () => {
    const shown = await getUserWithAccess("site-1", "u-noah", { includeActivity: false });
    expect((shown.body as { user: { birth_date: string | null } }).user.birth_date).toBe("2014-08-12");
    db.users.set("u-noah", "subscriber");
    const admin = { siteId: "site-1", userId: "admin", role: "administrator" };
    expect((await updateUser("u-noah", { birthDate: "2030-01-01" }, admin)).status).toBe(400);
    db.run.mockClear();
    expect((await updateUser("u-noah", { birthDate: "2014-08-13" }, admin)).status).toBe(200);
    expect(db.run).toHaveBeenCalledWith(expect.stringContaining("birth_date = ?"), expect.arrayContaining(["2014-08-13"]));
  });
});
