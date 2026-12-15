// SPDX-License-Identifier: MIT

import { beforeEach, describe, expect, it, vi } from "vitest";

interface Row { id: string; site_id: string; email: string; username: string; display_name: string; role: string }

const rows: Row[] = [];
/** Every lookup the code ran, to check what reaches the database. */
const queries: Array<{ sql: string; params: string[] }> = [];
const state = vi.hoisted(() => ({ raceOnUpdate: "" }));
const clearUserResets = vi.hoisted(() => vi.fn(async () => undefined));

vi.mock("../../../src/lib/database/db.js", () => ({
  getDb: async () => ({
    query: async (sql: string, params: string[]) => {
      queries.push({ sql, params });
      const skip = (row: Row) => !/ AND id <> \?/.test(sql) || row.id !== params[2];
      if (/WHERE site_id = \? AND email = \?/.test(sql)) {
        return rows.filter((row) => row.site_id === params[0] && row.email === params[1] && skip(row));
      }
      if (/WHERE site_id = \? AND LOWER\(username\) = \?/.test(sql)) {
        return rows.filter((row) => row.site_id === params[0] && row.username.toLowerCase() === params[1] && skip(row));
      }
      if (/WHERE id = \? AND site_id = \?/.test(sql)) return rows.filter((row) => row.id === params[0] && row.site_id === params[1]);
      return [];
    },
    run: async (sql: string, params: string[]) => {
      const set = /^UPDATE users SET (.+), updated_at = \? WHERE id = \? AND site_id = \?$/.exec(sql);
      if (!set) return;
      if (state.raceOnUpdate) throw new Error(`Duplicate entry for key ${state.raceOnUpdate}`);
      const columns = set[1]!.split(", ").map((part) => part.split(" = ")[0]!);
      const [id, siteId] = params.slice(-2);
      const row = rows.find((entry) => entry.id === id && entry.site_id === siteId);
      if (row) columns.forEach((column, i) => ((row as unknown as Record<string, string>)[column] = params[i]!));
    },
  }),
}));
vi.mock("../../../src/lib/auth/password-reset-db.js", () => ({ clearUserResets }));

const { changeUserIdentity, conflictFromError, findIdentityConflict } = await import("../../../src/lib/auth/user-identity.js");

const member = (): Row => ({ id: "user-1", site_id: "site-1", email: "old@example.com", username: "sam", display_name: "Sam", role: "subscriber" });

beforeEach(() => {
  rows.length = 0;
  queries.length = 0;
  state.raceOnUpdate = "";
  clearUserResets.mockClear();
});

describe("changeUserIdentity", () => {
  it("changes nothing and reads nothing when neither email nor username is given", async () => {
    rows.push(member());
    expect(await changeUserIdentity("site-1", "user-1", {})).toMatchObject({ ok: true, emailChanged: false, usernameChanged: false });
    expect(queries).toEqual([]);
    expect(rows[0]).toMatchObject({ email: "old@example.com", username: "sam" });
  });

  it("changes any account's email, normalised, and drops reset links sent to the old address", async () => {
    rows.push(member());
    expect(await changeUserIdentity("site-1", "user-1", { email: " New@Example.com " })).toEqual({
      ok: true,
      before: { email: "old@example.com", username: "sam", role: "subscriber", displayName: "Sam" },
      emailChanged: true,
      usernameChanged: false,
    });
    expect(rows[0]!.email).toBe("new@example.com");
    expect(clearUserResets).toHaveBeenCalledWith("user-1", "site-1");
  });

  it("changes the username, keeping reset links", async () => {
    rows.push(member());
    expect(await changeUserIdentity("site-1", "user-1", { username: " Sam.N " })).toMatchObject({ ok: true, emailChanged: false, usernameChanged: true });
    expect(rows[0]!.username).toBe("Sam.N");
    expect(clearUserResets).not.toHaveBeenCalled();
  });

  it("changes both at once", async () => {
    rows.push(member());
    expect(await changeUserIdentity("site-1", "user-1", { email: "new@example.com", username: "samuel" })).toMatchObject({ ok: true, emailChanged: true, usernameChanged: true });
    expect(rows[0]).toMatchObject({ email: "new@example.com", username: "samuel" });
  });

  it("reports no change for the same values", async () => {
    rows.push(member());
    expect(await changeUserIdentity("site-1", "user-1", { email: "OLD@example.com", username: "sam" })).toMatchObject({ ok: true, emailChanged: false, usernameChanged: false });
  });

  it("lets an account change only the case of its own username", async () => {
    rows.push(member());
    expect(await changeUserIdentity("site-1", "user-1", { username: "Sam" })).toMatchObject({ ok: true, usernameChanged: true });
  });

  it("refuses an unknown account and malformed values", async () => {
    expect(await changeUserIdentity("site-1", "nobody", { email: "new@example.com" })).toMatchObject({ ok: false, status: 404 });
    rows.push(member());
    expect(await changeUserIdentity("site-1", "user-1", { email: "not-an-email" })).toMatchObject({ ok: false, status: 400, field: "email" });
    expect(await changeUserIdentity("site-1", "user-1", { email: "abc@guest.invalid" })).toMatchObject({ ok: false, status: 400, field: "email" });
    expect(await changeUserIdentity("site-1", "user-1", { username: "has space" })).toMatchObject({ ok: false, status: 400, field: "username" });
    expect(await changeUserIdentity("site-1", "user-1", { username: "x" })).toMatchObject({ ok: false, status: 400, field: "username" });
    expect(rows[0]).toMatchObject({ email: "old@example.com", username: "sam" });
  });

  it("refuses an email or username another account on the site uses, changing nothing", async () => {
    rows.push(member(), { ...member(), id: "user-2", email: "taken@example.com", username: "Taken" });
    expect(await changeUserIdentity("site-1", "user-1", { email: "taken@example.com", username: "free" })).toMatchObject({ ok: false, status: 409, field: "email" });
    expect(await changeUserIdentity("site-1", "user-1", { email: "free@example.com", username: "taken" })).toMatchObject({ ok: false, status: 409, field: "username" });
    expect(rows[0]).toMatchObject({ email: "old@example.com", username: "sam" });
    expect(clearUserResets).not.toHaveBeenCalled();
  });

  it("refuses a value taken at the same moment, naming the field", async () => {
    rows.push(member());
    state.raceOnUpdate = "uq_users_site_username";
    expect(await changeUserIdentity("site-1", "user-1", { username: "fresh" })).toMatchObject({ ok: false, status: 409, field: "username" });
    state.raceOnUpdate = "uq_users_site_email";
    expect(await changeUserIdentity("site-1", "user-1", { email: "fresh@example.com" })).toMatchObject({ ok: false, status: 409, field: "email" });
  });

  it("allows values used on another site", async () => {
    rows.push(member(), { ...member(), id: "user-2", site_id: "site-2", email: "taken@example.com", username: "taken" });
    expect(await changeUserIdentity("site-1", "user-1", { email: "taken@example.com", username: "taken" })).toMatchObject({ ok: true, emailChanged: true, usernameChanged: true });
  });
});

describe("findIdentityConflict", () => {
  it("finds a taken email or username, ignoring case, but not the account itself", async () => {
    rows.push(member());
    expect(await findIdentityConflict("site-1", { email: "OLD@example.com" })).toMatchObject({ status: 409, field: "email" });
    expect(await findIdentityConflict("site-1", { username: "SAM" })).toMatchObject({ status: 409, field: "username" });
    expect(await findIdentityConflict("site-1", { email: "old@example.com", username: "sam" }, "user-1")).toBeNull();
    expect(await findIdentityConflict("site-1", { email: "new@example.com", username: "new" })).toBeNull();
  });

  it("never compares ids with an empty string, which PostgreSQL rejects for its UUID ids", async () => {
    await findIdentityConflict("site-1", { email: "new@example.com", username: "new" });
    expect(queries).toHaveLength(2);
    for (const { sql, params } of queries) {
      expect(sql).not.toContain("id <> ?");
      expect(params).not.toContain("");
    }

    queries.length = 0;
    await findIdentityConflict("site-1", { email: "new@example.com" }, "user-1");
    expect(queries[0]).toMatchObject({ params: ["site-1", "new@example.com", "user-1"] });
    expect(queries[0]!.sql).toContain("id <> ?");
  });
});

describe("conflictFromError", () => {
  it("names the unique key a write hit, and ignores other errors", () => {
    expect(conflictFromError(new Error("duplicate key value violates unique constraint \"users_site_id_username_key\""))).toMatchObject({ field: "username" });
    expect(conflictFromError(new Error("Duplicate entry 'a@b.c' for key 'uq_users_site_email'"))).toMatchObject({ field: "email" });
    expect(conflictFromError(new Error("connection lost"))).toBeNull();
  });
});
