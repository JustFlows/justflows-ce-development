// SPDX-License-Identifier: MIT

import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = { id: string; site_id: string; email: string; username: string; display_name: string; first_name?: string; last_name?: string; role: string; created_at: string };

const state = vi.hoisted(() => ({
  users: [] as Array<{ id: string; site_id: string; email: string; username: string; display_name: string; role: string; created_at: string }>,
  extra: [] as Array<{ user_id: string; site_id: string; role: string }>,
  /** Rows of email_confirmations: accounts still waiting for their confirm link. */
  pending: [] as Array<{ user_id: string; site_id: string }>,
  sql: [] as string[],
}));

/** SQL LIKE with `!` as the ESCAPE character, lower-cased like the query. */
function like(value: string, pattern: string): boolean {
  let regex = "";
  for (let i = 0; i < pattern.length; i += 1) {
    const char = pattern[i]!;
    if (char === "!") regex += pattern[++i]!.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    else if (char === "%") regex += ".*";
    else if (char === "_") regex += ".";
    else regex += char.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${regex}$`, "s").test(value.toLowerCase());
}

/**
 * Evaluates the WHERE clause listUsersPage writes: `site_id = ?`, `role = ?`,
 * `role <> ?` and the `(LOWER(col) LIKE ? ESCAPE '!' OR …)` groups, joined by AND.
 */
function matches(row: Row, where: string, params: unknown[]): number {
  let used = 0;
  for (const condition of where.split(" AND ")) {
    if (condition === "site_id = ?") {
      if (row.site_id !== params[used++]) return -1;
    } else if (condition === "role = ?") {
      if (row.role !== params[used++]) return -1;
    } else if (condition === "role <> ?") {
      if (row.role === params[used++]) return -1;
    } else if (condition === "id IN (SELECT user_id FROM email_confirmations WHERE site_id = ?)") {
      const site = params[used++];
      if (!state.pending.some((entry) => entry.user_id === row.id && entry.site_id === site)) return -1;
    } else if (condition.includes("LIKE")) {
      const pattern = String(params[used]);
      used += 5;
      if (![row.email, row.username, row.display_name, row.first_name ?? "", row.last_name ?? ""].some((value) => like(value, pattern))) return -1;
    } else throw new Error(`Unexpected condition: ${condition}`);
  }
  return used;
}

const client = vi.hoisted(() => ({
  async query(sql: string, params: unknown[] = []) {
    state.sql.push(sql);
    if (sql.includes("FROM user_additional_roles")) {
      const ids = params.slice(1);
      return state.extra.filter((row) => row.site_id === params[0] && (ids.length === 0 || ids.includes(row.user_id)));
    }
    if (sql.startsWith("SELECT user_id FROM email_confirmations")) {
      const ids = params.slice(1);
      return state.pending.filter((row) => row.site_id === params[0] && (ids.length === 0 || ids.includes(row.user_id)));
    }
    const count = /^SELECT COUNT\(\*\) AS total FROM users WHERE (.+)$/.exec(sql);
    if (count) return [{ total: String(state.users.filter((row) => matches(row, count[1]!, params) >= 0).length) }];
    const page = /^SELECT id, email, username, display_name, role, created_at FROM users WHERE (.+) ORDER BY created_at ASC, id ASC LIMIT \? OFFSET \?$/.exec(sql);
    if (page) {
      const [limit, offset] = params.slice(-2).map(Number) as [number, number];
      return state.users
        .filter((row) => matches(row, page[1]!, params) >= 0)
        .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id))
        .slice(offset, offset + limit);
    }
    throw new Error(`Unexpected SQL: ${sql}`);
  },
}));

vi.mock("../../../src/lib/database/db.js", () => ({ getDb: async () => client }));
vi.mock("../../../src/lib/security/audit-log.js", () => ({ auditLog: async () => undefined }));

const { listUsersPage, usersPageQuery } = await import("../../../src/lib/auth/users-admin.js");

function user(n: number, role = "subscriber", over: Partial<Row> = {}): Row {
  const id = `u-${String(n).padStart(3, "0")}`;
  return { id, site_id: "site-1", email: `${id}@example.com`, username: id, display_name: `User ${n}`, role, created_at: `2026-01-01 00:00:${String(n % 60).padStart(2, "0")}`, ...over };
}

beforeEach(() => {
  state.users.length = 0;
  state.extra.length = 0;
  state.pending.length = 0;
  state.sql.length = 0;
});

describe("listUsersPage", () => {
  it("pages in SQL with an exact total, leaves guests out but counts them, and clamps a page past the end", async () => {
    for (let n = 0; n < 55; n += 1) state.users.push(user(n));
    state.users.push(user(55, "guest"), user(56, "guest"), { ...user(57), site_id: "site-2" });
    state.extra.push({ user_id: "u-051", site_id: "site-1", role: "author" }, { user_id: "u-051", site_id: "site-1", role: "administrator" });

    const second = await listUsersPage("site-1", { page: 2, pageSize: 50 });
    expect(second).toMatchObject({ total: 55, page: 2, pageSize: 50, guests: 2 });
    expect(second.users.map((row) => row.id)).toEqual(["u-050", "u-051", "u-052", "u-053", "u-054"]);
    expect(second.users[1]).toMatchObject({ additionalRoles: ["author"] });
    expect(state.sql.some((sql) => sql.includes("LIMIT ? OFFSET ?"))).toBe(true);

    expect(await listUsersPage("site-1", { page: 40, pageSize: 50 })).toMatchObject({ page: 2, total: 55 });
    expect(await listUsersPage("site-1", { page: 1, pageSize: 50, guests: true })).toMatchObject({ total: 57, guests: 2 });
    expect(await listUsersPage("site-3", { page: 3 })).toMatchObject({ users: [], total: 0, page: 1, guests: 0 });
  });

  it("filters by role and by every search word, treating % and _ as plain text", async () => {
    state.users.push(
      user(1, "editor", { display_name: "Ada Lovelace", email: "ada@example.com" }),
      user(2, "subscriber", { display_name: "Ada King", email: "king@example.com" }),
      user(3, "subscriber", { display_name: "Grace", email: "100%_sure@example.com" }),
      user(4, "guest", { display_name: "Ada Guest", email: "walk-in@example.com" }),
    );

    expect((await listUsersPage("site-1", { search: "ada" })).users.map((row) => row.id)).toEqual(["u-001", "u-002"]);
    expect(await listUsersPage("site-1", { search: "ada" })).toMatchObject({ total: 2, guests: 1 });
    expect((await listUsersPage("site-1", { search: "ADA king" })).users.map((row) => row.id)).toEqual(["u-002"]);
    expect((await listUsersPage("site-1", { search: "ada", role: "editor" })).users.map((row) => row.id)).toEqual(["u-001"]);
    expect((await listUsersPage("site-1", { search: "0%_s" })).users.map((row) => row.id)).toEqual(["u-003"]);
    expect((await listUsersPage("site-1", { search: "a_a" })).total).toBe(0);
  });

  it("marks, counts and filters accounts that have not confirmed their email", async () => {
    state.users.push(user(1), user(2), user(3, "editor"), { ...user(4), site_id: "site-2" });
    state.pending.push({ user_id: "u-002", site_id: "site-1" }, { user_id: "u-004", site_id: "site-2" });

    const all = await listUsersPage("site-1", { page: 1 });
    expect(all).toMatchObject({ total: 3, unconfirmed: 1 });
    expect(all.users.map((row) => [row.id, row.emailUnconfirmed])).toEqual([["u-001", false], ["u-002", true], ["u-003", false]]);

    const only = await listUsersPage("site-1", { page: 1, unconfirmed: true });
    expect(only).toMatchObject({ total: 1, unconfirmed: 1 });
    expect(only.users.map((row) => row.id)).toEqual(["u-002"]);

    /** The count follows the role and search filters, like the guest count. */
    expect(await listUsersPage("site-1", { page: 1, role: "editor" })).toMatchObject({ total: 1, unconfirmed: 0 });
    expect(await listUsersPage("site-1", { page: 1, role: "editor", unconfirmed: true })).toMatchObject({ total: 0, users: [] });
  });
});

describe("usersPageQuery", () => {
  it("is null without page, so the unpaged list keeps its old shape", () => {
    expect(usersPageQuery({})).toBeNull();
    expect(usersPageQuery({ q: "ada" })).toBeNull();
  });

  it("reads page, pageSize or limit, guests, role and q", () => {
    expect(usersPageQuery({ page: "2", pageSize: "25", guests: "1", unconfirmed: "1", role: "editor", q: "ada" })).toEqual({ page: 2, pageSize: 25, guests: true, unconfirmed: true, role: "editor", search: "ada" });
    expect(usersPageQuery({ page: "1", limit: "10" })).toEqual({ page: 1, pageSize: 10, guests: false, unconfirmed: false, search: "" });
  });
});
