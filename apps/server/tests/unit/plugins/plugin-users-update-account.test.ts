// SPDX-License-Identifier: MIT

import { beforeEach, describe, expect, it, vi } from "vitest";

interface Person { id: string; email: string; username: string; displayName: string; firstName: string; lastName: string; birthDate: null; role: string; roles: string[] }

const people: Record<string, Person> = {};
const capabilities: Record<string, string[]> = {};
const updateUser = vi.hoisted(() => vi.fn());

vi.mock("../../../src/lib/auth/users-admin.js", () => ({
  findUserRoles: async (_siteId: string, target: { userId?: string }) => people[target.userId ?? ""] ?? null,
  updateUser,
}));
vi.mock("../../../src/lib/auth/access-policy.js", () => ({
  getEffectiveAccess: async (userId: string) => ({ capabilities: capabilities[userId] ?? [] }),
}));

const { createPluginUsersApi } = await import("../../../src/lib/plugins/plugin-users.js");

const person = (id: string, role: string): Person => ({ id, email: `${id}@example.com`, username: id, displayName: id.toUpperCase(), firstName: id.toUpperCase(), lastName: "", birthDate: null, role, roles: [role] });
const users = createPluginUsersApi("justflows.customers", "site-1");

beforeEach(() => {
  for (const key of Object.keys(people)) delete people[key];
  for (const key of Object.keys(capabilities)) delete capabilities[key];
  people.staff = person("staff", "manager");
  people.member = person("member", "subscriber");
  capabilities.staff = ["users:manage", "users:read"];
  updateUser.mockReset();
  updateUser.mockResolvedValue({ status: 200, body: { ok: true } });
});

describe("ctx.users.updateAccount", () => {
  it("changes the account as the acting staff member, with their role from the database", async () => {
    const result = await users.updateAccount!({ userId: "member" }, { displayName: " Sam ", email: "sam@example.com", username: "sam" }, { userId: "staff", role: "administrator" });
    expect(result).toEqual({ ok: true, changed: true });
    expect(updateUser).toHaveBeenCalledWith("member", { displayName: "Sam", email: "sam@example.com", username: "sam" }, { siteId: "site-1", userId: "staff", role: "manager" });
  });

  it("refuses an actor without users:manage, and an unknown actor", async () => {
    capabilities.staff = ["users:read"];
    expect(await users.updateAccount!({ userId: "member" }, { displayName: "Sam" }, { userId: "staff", role: "administrator" })).toMatchObject({ ok: false, status: 403 });
    expect(await users.updateAccount!({ userId: "member" }, { displayName: "Sam" }, { userId: "", role: "administrator" })).toMatchObject({ ok: false, status: 403 });
    expect(updateUser).not.toHaveBeenCalled();
  });

  it("answers 404 for an account not on the site, and nothing for unchanged fields", async () => {
    expect(await users.updateAccount!({ userId: "nobody" }, { displayName: "Sam" }, { userId: "staff", role: "" })).toMatchObject({ ok: false, status: 404 });
    expect(await users.updateAccount!({ userId: "member" }, { displayName: "MEMBER" }, { userId: "staff", role: "" })).toEqual({ ok: true, changed: false });
    expect(await users.updateAccount!({ userId: "member" }, {}, { userId: "staff", role: "" })).toEqual({ ok: true, changed: false });
    expect(updateUser).not.toHaveBeenCalled();
  });

  it("refuses an empty display name", async () => {
    expect(await users.updateAccount!({ userId: "member" }, { displayName: "  " }, { userId: "staff", role: "" })).toMatchObject({ ok: false, status: 400 });
  });

  it("changes the first and last name, only the part that differs, and refuses none or a too long one", async () => {
    const staff = { userId: "staff", role: "" };
    expect(await users.updateAccount!({ userId: "member" }, { firstName: "MEMBER", lastName: " Lee " }, staff)).toEqual({ ok: true, changed: true });
    expect(updateUser).toHaveBeenCalledWith("member", { lastName: "Lee" }, expect.objectContaining({ userId: "staff" }));
    expect(await users.updateAccount!({ userId: "member" }, { firstName: "" }, staff)).toMatchObject({ ok: false, status: 400 });
    expect(await users.updateAccount!({ userId: "member" }, { lastName: "x".repeat(129) }, staff)).toMatchObject({ ok: false, status: 400 });
    expect(updateUser).toHaveBeenCalledTimes(1);
  });

  it("passes on the Users answer, with the field that is taken", async () => {
    updateUser.mockResolvedValue({ status: 409, body: { error: "Another account on this site already uses that email.", field: "email" } });
    expect(await users.updateAccount!({ userId: "member" }, { email: "taken@example.com" }, { userId: "staff", role: "" })).toEqual({
      ok: false,
      status: 409,
      error: "Another account on this site already uses that email.",
      field: "email",
    });
  });
});
