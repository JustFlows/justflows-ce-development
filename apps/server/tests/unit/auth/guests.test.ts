// SPDX-License-Identifier: MIT

import { beforeEach, describe, expect, it, vi } from "vitest";

interface Row { id: string; site_id: string; email: string; username: string; display_name: string; role: string; password_hash: string }

const rows: Row[] = [];
const events = vi.hoisted(() => [] as Array<{ event: string; userId: string; siteId: string }>);
const auditLog = vi.hoisted(() => vi.fn());
const state = vi.hoisted(() => ({ defaultRole: "subscriber", raceOnInsert: null as null | Record<string, string>, failInserts: [] as Error[], tried: [] as string[] }));

vi.mock("../../../src/lib/database/db.js", () => ({
  getDb: async () => ({
    query: async (sql: string, params: string[]) => {
      if (/WHERE site_id = \? AND email = \?/.test(sql)) return rows.filter((row) => row.site_id === params[0] && row.email === params[1]);
      if (/WHERE id = \? AND site_id = \?/.test(sql)) return rows.filter((row) => row.id === params[0] && row.site_id === params[1]);
      return [];
    },
    run: async (sql: string, params: string[]) => {
      if (/^INSERT INTO users/.test(sql.trim())) {
        if (state.raceOnInsert) {
          rows.push(state.raceOnInsert as unknown as Row);
          state.raceOnInsert = null;
          throw new Error("Duplicate entry for key uq_users_site_email");
        }
        state.tried.push(params[3]!);
        const failure = state.failInserts.shift();
        if (failure) throw failure;
        const [id, site_id, email, username, display_name, password_hash, role] = params as string[];
        rows.push({ id: id!, site_id: site_id!, email: email!, username: username!, display_name: display_name!, password_hash: password_hash!, role: role! });
      }
      if (/^UPDATE users SET role/.test(sql)) {
        const [role, , id, siteId, from] = params as string[];
        const row = rows.find((entry) => entry.id === id && entry.site_id === siteId && entry.role === from);
        if (row) row.role = role!;
      }
    },
  }),
}));
vi.mock("../../../src/lib/settings/general-settings.js", () => ({ getGeneralSettings: async () => ({ defaultRole: state.defaultRole }) }));
vi.mock("../../../src/lib/security/audit-log.js", () => ({ auditLog }));
vi.mock("../../../src/lib/auth/users-admin.js", () => ({
  emitUserEvent: async (event: string, userId: string, siteId: string) => void events.push({ event, userId, siteId }),
}));

const { claimGuest, ensureGuestUser, guestUsername, GUEST_PASSWORD_HASH, GUEST_ROLE } = await import("../../../src/lib/auth/guests.js");
const { verifyPassword } = await import("../../../src/lib/auth/password.js");

const actor = { userId: "", role: "" };

beforeEach(() => {
  rows.length = 0;
  events.length = 0;
  auditLog.mockClear();
  state.defaultRole = "subscriber";
  state.raceOnInsert = null;
  state.failInserts = [];
  state.tried = [];
});

describe("ensureGuestUser", () => {
  it("makes a guest with no capabilities and no usable password, and announces it", async () => {
    const result = await ensureGuestUser("site-1", { email: " Jane.Doe@Example.com ", name: "Jane Doe" }, actor, "plugin justflows.bookings");
    expect(result).toMatchObject({ ok: true, created: true, user: { email: "jane.doe@example.com", displayName: "Jane Doe", role: GUEST_ROLE } });
    expect(rows[0]).toMatchObject({ site_id: "site-1", role: "guest", password_hash: GUEST_PASSWORD_HASH });
    expect(rows[0]!.username).toMatch(/^jane\.doe-[0-9a-f]{6}$/);
    expect(await verifyPassword("!guest", GUEST_PASSWORD_HASH)).toBe(false);
    expect(await verifyPassword("", GUEST_PASSWORD_HASH)).toBe(false);
    expect(events).toEqual([{ event: "user.created", userId: rows[0]!.id, siteId: "site-1" }]);
    expect(auditLog).toHaveBeenCalledWith(expect.objectContaining({ action: "user.guest_created", detail: expect.stringContaining("justflows.bookings") }));
  });

  it("returns the existing account for an email as it is, guest or member, without renaming it", async () => {
    rows.push({ id: "member-1", site_id: "site-1", email: "sam@example.com", username: "sam", display_name: "Sam", role: "subscriber", password_hash: "x" });
    const result = await ensureGuestUser("site-1", { email: "SAM@example.com", name: "Someone Else" }, actor, "plugin x");
    expect(result).toMatchObject({ ok: true, created: false, user: { id: "member-1", displayName: "Sam", role: "subscriber" } });
    expect(rows).toHaveLength(1);
    expect(events).toEqual([]);
  });

  it("keeps sites apart: the same email on another site is another account", async () => {
    rows.push({ id: "other", site_id: "site-2", email: "sam@example.com", username: "sam", display_name: "Sam", role: "subscriber", password_hash: "x" });
    const result = await ensureGuestUser("site-1", { email: "sam@example.com" }, actor, "plugin x");
    expect(result).toMatchObject({ ok: true, created: true });
    expect(rows.filter((row) => row.site_id === "site-1")).toHaveLength(1);
  });

  it("gives someone known only by name a placeholder address that is never mailed", async () => {
    const result = await ensureGuestUser("site-1", { name: "Walk-in" }, actor, "plugin x");
    expect(result.ok && result.user.email).toMatch(/^[0-9a-f-]{36}@guest\.invalid$/);
    expect(result.ok && result.user.displayName).toBe("Walk-in");
  });

  it("refuses input with neither email nor name, a malformed email, or a placeholder address", async () => {
    expect(await ensureGuestUser("site-1", {}, actor, "plugin x")).toMatchObject({ ok: false, status: 400 });
    expect(await ensureGuestUser("site-1", { email: "not-an-email" }, actor, "plugin x")).toMatchObject({ ok: false, status: 400 });
    expect(await ensureGuestUser("site-1", { email: "abc@guest.invalid" }, actor, "plugin x")).toMatchObject({ ok: false, status: 400 });
    expect(rows).toHaveLength(0);
  });

  it("returns the account another request made at the same moment", async () => {
    state.raceOnInsert = { id: "winner", site_id: "site-1", email: "race@example.com", username: "race", display_name: "Race", role: "guest", password_hash: "!guest" };
    expect(await ensureGuestUser("site-1", { email: "race@example.com" }, actor, "plugin x")).toMatchObject({ ok: true, created: false, user: { id: "winner" } });
  });
});

describe("a generated username that is taken", () => {
  const taken = (code: string) => Object.assign(new Error("duplicate key uq_users_site_username"), { code });

  it.each(["ER_DUP_ENTRY", "23505"])("tries another one (%s)", async (code) => {
    state.failInserts = [taken(code), taken(code)];
    const result = await ensureGuestUser("site-1", { email: "info@example.com" }, actor, "plugin x");
    expect(result).toMatchObject({ ok: true, created: true, user: { email: "info@example.com", username: state.tried[2] } });
    expect(new Set(state.tried).size).toBe(3);
    expect(rows.map((row) => row.username)).toEqual([state.tried[2]]);
    expect(events).toHaveLength(1);
    expect(auditLog).toHaveBeenCalledTimes(1);
  });

  it("gives up after a few tries, and makes nothing", async () => {
    state.failInserts = Array.from({ length: 10 }, () => taken("ER_DUP_ENTRY"));
    await expect(ensureGuestUser("site-1", { email: "info@example.com" }, actor, "plugin x")).rejects.toThrow("uq_users_site_username");
    expect(state.tried).toHaveLength(5);
    expect(rows).toHaveLength(0);
    expect(events).toEqual([]);
  });

  it("does not try again after another database error", async () => {
    state.failInserts = [new Error("connection lost")];
    await expect(ensureGuestUser("site-1", { email: "info@example.com" }, actor, "plugin x")).rejects.toThrow("connection lost");
    expect(state.tried).toHaveLength(1);
  });
});

describe("claimGuest", () => {
  it("turns a guest into an account in the default role and announces it", async () => {
    rows.push({ id: "g1", site_id: "site-1", email: "g@example.com", username: "g", display_name: "G", role: "guest", password_hash: "!guest" });
    state.defaultRole = "customer";
    expect(await claimGuest("site-1", "g1")).toBe(true);
    expect(rows[0]!.role).toBe("customer");
    expect(events).toEqual([{ event: "user.updated", userId: "g1", siteId: "site-1" }]);
  });

  it("leaves every other account alone", async () => {
    rows.push({ id: "m1", site_id: "site-1", email: "m@example.com", username: "m", display_name: "M", role: "editor", password_hash: "x" });
    expect(await claimGuest("site-1", "m1")).toBe(false);
    expect(rows[0]!.role).toBe("editor");
    expect(events).toEqual([]);
  });
});

describe("guestUsername", () => {
  it("is safe and unique-ish whatever the seed", () => {
    expect(guestUsername("Ünïcode Name!!")).toMatch(/^[a-z0-9._-]+-[0-9a-f]{6}$/);
    expect(guestUsername("x")).toMatch(/^guest-[0-9a-f]{6}$/);
    expect(guestUsername("a".repeat(200)).length).toBeLessThanOrEqual(47);
  });
});
