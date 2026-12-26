// SPDX-License-Identifier: MIT

import { beforeEach, describe, expect, it, vi } from "vitest";

const NOW = new Date("2026-12-24T12:00:00Z");

const state = vi.hoisted(() => ({
  sites: [] as string[],
  users: [] as Array<{ id: string; site_id: string; role: string; created_at: string }>,
  pending: [] as Array<{ user_id: string; site_id: string }>,
  sessions: [] as string[],
  settings: new Map<string, { membersConfirmEmail: boolean; membersRemoveUnconfirmedDays: number }>(),
  staff: new Set<string>(),
  audits: [] as Array<Record<string, unknown>>,
  events: [] as Array<[string, string, string]>,
  sql: [] as string[],
  /** Accounts the DELETE no longer finds, as if they were removed between the select and the delete. */
  goneBeforeDelete: new Set<string>(),
}));

vi.mock("../../../src/lib/database/db.js", () => ({
  getDb: async () => ({
    async query(sql: string, params: unknown[] = []) {
      state.sql.push(sql);
      if (sql === "SELECT id FROM sites") return state.sites.map((id) => ({ id }));
      if (sql.includes("JOIN email_confirmations")) {
        const [siteId, confirmSite, cutoff] = params as string[];
        return state.users
          .filter((user) => user.site_id === siteId && user.created_at < cutoff!)
          .filter((user) => state.pending.some((row) => row.user_id === user.id && row.site_id === confirmSite))
          .filter((user) => !state.sessions.includes(user.id))
          .sort((a, b) => a.created_at.localeCompare(b.created_at))
          .map(({ id, role }) => ({ id, role }));
      }
      throw new Error(`Unexpected SQL: ${sql}`);
    },
    async execute(sql: string, params: unknown[] = []) {
      if (!sql.startsWith("DELETE FROM users")) throw new Error(`Unexpected SQL: ${sql}`);
      const [id, siteId] = params as string[];
      if (state.goneBeforeDelete.has(id!)) return 0;
      const before = state.users.length;
      state.users = state.users.filter((user) => !(user.id === id && user.site_id === siteId));
      return before - state.users.length;
    },
  }),
}));
vi.mock("../../../src/lib/settings/general-settings.js", () => ({
  getGeneralSettings: async (siteId: string) => state.settings.get(siteId) ?? { membersConfirmEmail: false, membersRemoveUnconfirmedDays: 0 },
}));
vi.mock("../../../src/lib/auth/auth-surface.js", () => ({
  isStaffAccount: async (_role: string, userId: string) => state.staff.has(userId),
}));
vi.mock("../../../src/lib/auth/users-admin.js", () => ({
  emitUserEvent: async (event: string, userId: string, siteId: string) => {
    state.events.push([event, userId, siteId]);
  },
}));
vi.mock("../../../src/lib/security/audit-log.js", () => ({
  auditLog: async (entry: Record<string, unknown>) => {
    state.audits.push(entry);
  },
}));
vi.mock("../../../src/lib/jobs/core-jobs.js", () => ({ registerCoreJob: () => undefined }));

const { purgeUnconfirmedAccounts } = await import("../../../src/lib/auth/unconfirmed-purge.js");

function account(id: string, daysOld: number, site = "site-1", role = "customer") {
  const created = new Date(NOW.getTime() - daysOld * 86_400_000).toISOString().replace("T", " ").replace(/\.\d+Z$/, "");
  state.users.push({ id, site_id: site, role, created_at: created });
}

beforeEach(() => {
  state.sites = ["site-1", "site-2"];
  state.users = [];
  state.pending = [];
  state.sessions = [];
  state.settings.clear();
  state.staff.clear();
  state.audits = [];
  state.events = [];
  state.sql = [];
  state.goneBeforeDelete.clear();
});

describe("purgeUnconfirmedAccounts", () => {
  it("removes accounts that waited longer than the site's days, and tells plugins", async () => {
    state.settings.set("site-1", { membersConfirmEmail: true, membersRemoveUnconfirmedDays: 7 });
    account("old", 10);
    account("new", 3);
    account("confirmed", 30);
    state.pending.push({ user_id: "old", site_id: "site-1" }, { user_id: "new", site_id: "site-1" });

    expect(await purgeUnconfirmedAccounts(NOW)).toBe(1);
    expect(state.users.map((user) => user.id).sort()).toEqual(["confirmed", "new"]);
    expect(state.audits).toEqual([{ siteId: "site-1", action: "user.deleted", outcome: "success", target: "old", detail: "unconfirmed for 7 days" }]);
    expect(state.events).toEqual([["user.deleted", "old", "site-1"]]);
  });

  it("never removes staff or an account that has signed in", async () => {
    state.settings.set("site-1", { membersConfirmEmail: true, membersRemoveUnconfirmedDays: 1 });
    account("staff", 10, "site-1", "editor");
    account("signed-in", 10);
    state.pending.push({ user_id: "staff", site_id: "site-1" }, { user_id: "signed-in", site_id: "site-1" });
    state.staff.add("staff");
    state.sessions.push("signed-in");

    expect(await purgeUnconfirmedAccounts(NOW)).toBe(0);
    expect(state.users).toHaveLength(2);
    expect(state.events).toEqual([]);
  });

  it("does nothing on a site where the days are off or confirmation is off", async () => {
    state.settings.set("site-1", { membersConfirmEmail: true, membersRemoveUnconfirmedDays: 0 });
    state.settings.set("site-2", { membersConfirmEmail: false, membersRemoveUnconfirmedDays: 7 });
    account("a", 30, "site-1");
    account("b", 30, "site-2");
    state.pending.push({ user_id: "a", site_id: "site-1" }, { user_id: "b", site_id: "site-2" });

    expect(await purgeUnconfirmedAccounts(NOW)).toBe(0);
    expect(state.users).toHaveLength(2);
    expect(state.sql.filter((sql) => sql.includes("email_confirmations"))).toEqual([]);
  });

  it("keeps each site to its own accounts and its own days", async () => {
    state.settings.set("site-1", { membersConfirmEmail: true, membersRemoveUnconfirmedDays: 30 });
    state.settings.set("site-2", { membersConfirmEmail: true, membersRemoveUnconfirmedDays: 5 });
    account("one", 10, "site-1");
    account("two", 10, "site-2");
    state.pending.push({ user_id: "one", site_id: "site-1" }, { user_id: "two", site_id: "site-2" });

    expect(await purgeUnconfirmedAccounts(NOW)).toBe(1);
    expect(state.users.map((user) => user.id)).toEqual(["one"]);
  });

  it("asks for a bounded batch, oldest first, in SQL time", async () => {
    state.settings.set("site-1", { membersConfirmEmail: true, membersRemoveUnconfirmedDays: 7 });
    await purgeUnconfirmedAccounts(NOW);
    const select = state.sql.find((sql) => sql.includes("email_confirmations"))!;
    expect(select).toContain("ORDER BY u.created_at ASC LIMIT 200");
    expect(select).toContain("NOT EXISTS (SELECT 1 FROM user_sessions");
  });

  it("does not audit or announce an account that was already gone when it came to delete it", async () => {
    state.settings.set("site-1", { membersConfirmEmail: true, membersRemoveUnconfirmedDays: 7 });
    account("raced", 10);
    state.pending.push({ user_id: "raced", site_id: "site-1" });
    state.goneBeforeDelete.add("raced");

    expect(await purgeUnconfirmedAccounts(NOW)).toBe(0);
    expect(state.audits).toEqual([]);
    expect(state.events).toEqual([]);
  });
});
