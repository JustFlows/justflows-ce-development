import express from "express";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

process.env.APP_SECRET = "test-secret-that-is-at-least-32-characters-long";
process.env.STATE = "INSTALLED";

/**
 * Admin → Users end to end: sign in as a real account, then exercise the
 * CRUD routes through the real middleware stack (session, CSRF, role checks).
 * The interesting behaviour here is authorization and the last-administrator
 * guard, neither of which a unit test of the handler in isolation would catch.
 */
interface UserRow {
  id: string;
  site_id: string;
  email: string;
  username: string;
  display_name: string;
  password_hash: string;
  role: string;
  token_version: number;
  created_at: string;
}

const SITE_ID = "22222222-2222-4222-8222-222222222222";
const OTHER_SITE_ID = "33333333-3333-4333-8333-333333333333";
let users: UserRow[];
let extraRoles: Array<{ user_id: string; site_id: string; role: string }>;
let deviceSessions: Array<{ id: string; user_id: string; site_id: string; expires_at: string; revoked_at: string | null }>;

function findById(id: unknown): UserRow | undefined {
  return users.find((u) => u.id === id);
}

/** Apply a `col = ?, col2 = ?` SET clause to a row, in parameter order. */
function applySet(row: UserRow, setClause: string, params: unknown[]): void {
  const columns = setClause.split(",").map((assignment) => assignment.split("=")[0]!.trim());
  columns.forEach((column, i) => {
    (row as unknown as Record<string, unknown>)[column] = params[i];
  });
}

/** Minimal SQL interpreter covering only the statements auth + users routes issue. */
const fakeDb = {
  async query<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    if (/FROM sites/i.test(sql)) return [{ id: SITE_ID }] as T[];
    if (/FROM user_additional_roles WHERE user_id = \?/i.test(sql)) {
      const [userId, siteId] = params;
      return extraRoles.filter((r) => r.user_id === userId && r.site_id === siteId) as unknown as T[];
    }
    if (/FROM user_additional_roles WHERE site_id = \?/i.test(sql)) {
      const [siteId] = params;
      return extraRoles.filter((r) => r.site_id === siteId) as unknown as T[];
    }

    if (/COUNT\(\*\) as count FROM users WHERE site_id = \? AND role = 'administrator'/i.test(sql)) {
      const [siteId] = params;
      const count = users.filter((u) => u.site_id === siteId && u.role === "administrator").length;
      return [{ count }] as unknown as T[];
    }
    /** listUsersPage without search or role: guests left out (`role <> ?`) or counted (`role = ?`). */
    const paged = /FROM users WHERE site_id = \? AND role (<>|=) \?/i.exec(sql);
    if (paged) {
      const [siteId, guestRole] = params;
      const rows = users
        .filter((u) => u.site_id === siteId && (paged[1] === "=" ? u.role === guestRole : u.role !== guestRole))
        .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
      if (/^SELECT COUNT\(\*\) AS total/i.test(sql)) return [{ total: rows.length }] as unknown as T[];
      const [limit, offset] = params.slice(-2).map(Number) as [number, number];
      return rows.slice(offset, offset + limit) as unknown as T[];
    }
    if (/^SELECT COUNT\(\*\) AS total FROM users WHERE site_id = \?$/i.test(sql)) {
      return [{ total: users.filter((u) => u.site_id === params[0]).length }] as unknown as T[];
    }
    if (/FROM users WHERE site_id = \? ORDER BY created_at/i.test(sql)) {
      const [siteId] = params;
      return users.filter((u) => u.site_id === siteId) as unknown as T[];
    }
    /** The id to skip is only sent when there is one (see findIdentityConflict). */
    if (/FROM users WHERE site_id = \? AND LOWER\(username\) = \?(?: AND id <> \?)? LIMIT/i.test(sql)) {
      const [siteId, username, except] = params;
      return users.filter((u) => u.site_id === siteId && u.username.toLowerCase() === username && u.id !== except) as unknown as T[];
    }
    if (/SELECT id FROM users WHERE site_id = \? AND email = \?(?: AND id <> \?)? LIMIT/i.test(sql)) {
      const [siteId, email, except] = params;
      return users.filter((u) => u.site_id === siteId && u.email === email && u.id !== except) as unknown as T[];
    }
    if (/FROM users WHERE site_id = \? AND email = \?/i.test(sql)) {
      const [siteId, email] = params;
      const row = users.find((u) => u.site_id === siteId && u.email === email);
      return row ? ([{ ...row }] as unknown as T[]) : [];
    }
    if (/FROM users WHERE email = \?/i.test(sql)) {
      const [email] = params;
      const row = users.find((u) => u.email === email);
      return row ? ([{ ...row }] as unknown as T[]) : [];
    }
    if (/FROM users WHERE id = \? AND site_id = \?/i.test(sql)) {
      const [id, siteId] = params;
      const row = users.find((user) => user.id === id && user.site_id === siteId);
      return row ? ([{ ...row }] as unknown as T[]) : [];
    }
    if (/FROM users WHERE id = \?/i.test(sql)) {
      const [id] = params;
      const row = findById(id);
      return row ? ([{ ...row }] as unknown as T[]) : [];
    }
    if (/FROM user_sessions/i.test(sql)) {
      const [id, userId, siteId, now] = params as string[];
      return deviceSessions.filter(
        (session) =>
          session.id === id &&
          session.user_id === userId &&
          session.site_id === siteId &&
          !session.revoked_at &&
          (now === undefined || session.expires_at > now),
      ) as unknown as T[];
    }
    return [] as T[];
  },
  async run(sql: string, params: unknown[] = []): Promise<void> {
    if (/^INSERT INTO user_sessions/i.test(sql)) {
      const [id, userId, siteId, , , , , expiresAt] = params as string[];
      deviceSessions.push({
        id: id!,
        user_id: userId!,
        site_id: siteId!,
        expires_at: expiresAt!,
        revoked_at: null,
      });
      return;
    }
    if (/DELETE FROM user_additional_roles/i.test(sql)) {
      const [userId, siteId] = params;
      extraRoles = extraRoles.filter((r) => !(r.user_id === userId && r.site_id === siteId));
      return;
    }
    if (/INSERT INTO user_additional_roles/i.test(sql)) {
      const [userId, siteId, role] = params as string[];
      extraRoles.push({ user_id: userId!, site_id: siteId!, role: role! });
      return;
    }
    if (/DELETE FROM users WHERE id = \? AND site_id = \?/i.test(sql)) {
      const [id, siteId] = params;
      users = users.filter((u) => !(u.id === id && u.site_id === siteId));
      return;
    }
    if (/UPDATE users SET token_version/i.test(sql)) {
      const [id, siteId] = params;
      const row = users.find((user) => user.id === id && user.site_id === siteId);
      if (row) row.token_version = (row.token_version ?? 0) + 1;
      return;
    }
    const setClause = /UPDATE users SET (.+?) WHERE/i.exec(sql)?.[1];
    if (setClause) {
      const id = params[params.length - 2];
      const siteId = params[params.length - 1];
      const row = users.find((user) => user.id === id && user.site_id === siteId);
      if (row) applySet(row, setClause, params);
    }
  },
  async execute(sql: string, params: unknown[] = []): Promise<number> {
    if (/UPDATE user_sessions SET revoked_at/i.test(sql)) {
      const [revokedAt, id, userId, siteId] = params as string[];
      const session = deviceSessions.find(
        (row) => row.id === id && row.user_id === userId && row.site_id === siteId && !row.revoked_at,
      );
      if (!session) return 0;
      session.revoked_at = revokedAt!;
      return 1;
    }
    return 0;
  },
  async transaction<T>(fn: (tx: unknown) => Promise<T>): Promise<T> {
    return fn(fakeDb);
  },
  async close(): Promise<void> {},
};

vi.mock("../../../../src/lib/database/db.js", () => ({
  getDb: async () => fakeDb,
  // /me reads this site's feature switches from quota_limits on the control DB.
  getControlDb: async () => fakeDb,
  resetDb: () => {},
}));
vi.mock("../../../../src/lib/email/mail.js", () => ({
  sendMail: async () => ({ ok: true }),
  sendTemplateMail: async (input: unknown) => {
    sentTemplates.push(input as { to: string; key: string });
    return { ok: true };
  },
  notifyAdmin: async () => ({ ok: true }),
}));
const siteState = vi.hoisted(() => ({ closed: false }));
const sentTemplates = vi.hoisted(() => [] as Array<{ to: string; key: string }>);
vi.mock("../../../../src/lib/settings/site-visibility.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../src/lib/settings/site-visibility.js")>()),
  isSiteClosed: async () => siteState.closed,
}));
vi.mock("../../../../src/lib/plugins/plugin-runtime.js", () => ({
  getRuntimeHooks: () => ({ dispatchAction: async () => {}, has: () => false }),
  ensurePluginRuntime: async () => {},
  getPluginLoader: () => null,
}));

const { default: authRoutes } = await import("../../../../src/routes/auth/auth.js");
const { default: usersRoutes } = await import("../../../../src/routes/auth/users.js");
const { csrfProtection } = await import("../../../../src/middleware/csrf.js");
const { hashPassword } = await import("../../../../src/lib/auth/password.js");
const { resetRateLimits } = await import("../../../../src/lib/security/rate-limit.js");

let server: Server;
let base: string;

/** A tiny cookie jar, so the session survives between requests like a browser's. */
class Jar {
  private jar = new Map<string, string>();
  absorb(res: Response): void {
    for (const raw of res.headers.getSetCookie?.() ?? []) {
      const [pair] = raw.split(";");
      const eq = pair!.indexOf("=");
      this.jar.set(pair!.slice(0, eq), pair!.slice(eq + 1));
    }
  }
  header(): string {
    return [...this.jar].map(([k, v]) => `${k}=${v}`).join("; ");
  }
  get(name: string): string | undefined {
    return this.jar.get(name);
  }
}

async function request(method: string, path: string, body: unknown, jar: Jar) {
  const headers: Record<string, string> = {};
  const cookie = jar.header();
  if (cookie) headers.cookie = cookie;
  const csrf = jar.get("jf_csrf");
  if (csrf) headers["x-csrf-token"] = decodeURIComponent(csrf);
  if (body !== undefined) headers["Content-Type"] = "application/json";

  const res = await fetch(`${base}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  jar.absorb(res);
  return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, any> };
}

const get = (path: string, jar: Jar) => request("GET", path, undefined, jar);
const post = (path: string, body: unknown, jar: Jar) => request("POST", path, body, jar);
const patch = (path: string, body: unknown, jar: Jar) => request("PATCH", path, body, jar);
const del = (path: string, jar: Jar) => request("DELETE", path, undefined, jar);

beforeAll(async () => {
  const app = express();
  app.use((req, _res, next) => {
    req.cookies = Object.fromEntries(
      (req.headers.cookie ?? "")
        .split(";")
        .map((part) => part.trim())
        .filter(Boolean)
        .map((part) => {
          const separator = part.indexOf("=");
          return [part.slice(0, separator), decodeURIComponent(part.slice(separator + 1))];
        }),
    );
    next();
  });
  app.use(express.json());
  app.use("/api", csrfProtection);
  app.use("/api/auth", authRoutes);
  app.use("/api/users", usersRoutes);
  server = app.listen(0);
  await new Promise<void>((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => {
  server?.close();
});

const PASSWORD = "correct-horse-battery";

async function makeUser(overrides: Partial<UserRow>): Promise<UserRow> {
  return {
    id: overrides.id ?? crypto.randomUUID(),
    site_id: SITE_ID,
    email: overrides.email ?? "user@example.com",
    username: overrides.username ?? "user",
    display_name: overrides.display_name ?? "User",
    password_hash: await hashPassword(PASSWORD),
    role: overrides.role ?? "subscriber",
    token_version: 0,
    created_at: "2026-01-01 00:00:00",
    ...overrides,
  };
}

let admin1: UserRow;

beforeEach(async () => {
  resetRateLimits();
  admin1 = await makeUser({ id: "admin-1", email: "admin1@example.com", role: "administrator", display_name: "Admin One" });
  users = [admin1];
  extraRoles = [];
  deviceSessions = [];
  sentTemplates.length = 0;
});

async function signIn(email: string, jar: Jar) {
  await get("/api/auth/csrf", jar);
  // Staff sign in through the admin sign-in page, which names the admin path.
  return post("/api/auth/login", { email, password: PASSWORD, adminPath: "/admin" }, jar);
}

describe("GET /api/auth/me", () => {
  it("reports the signed-in account's id, email, role and name", async () => {
    const jar = new Jar();
    await signIn(admin1.email, jar);

    const res = await get("/api/auth/me", jar);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id: admin1.id, email: admin1.email, role: "administrator", displayName: "Admin One" });
  });

  it("401s without a session", async () => {
    const res = await get("/api/auth/me", new Jar());
    expect(res.status).toBe(401);
  });
});

describe("POST /api/auth/login", () => {
  it("returns the account's role, so the client knows where to send the browser", async () => {
    const member = await makeUser({ id: "member-1", email: "member@example.com", role: "subscriber" });
    users.push(member);
    const jar = new Jar();

    const res = await signIn(member.email, jar);
    expect(res.status).toBe(200);
    expect(res.body.role).toBe("subscriber");
  });
});

describe("authorization", () => {
  it("blocks a non-admin from updating a user", async () => {
    const editor = await makeUser({ id: "editor-1", email: "editor@example.com", role: "editor" });
    users.push(editor);
    const jar = new Jar();
    expect((await signIn(editor.email, jar)).status).toBe(200);

    const res = await patch(`/api/users/${admin1.id}`, { displayName: "Hacked" }, jar);
    expect(res.status).toBe(403);
    expect(findById(admin1.id)?.display_name).toBe("Admin One");
  });

  it("blocks a non-admin from deleting a user", async () => {
    const editor = await makeUser({ id: "editor-1", email: "editor@example.com", role: "editor" });
    const member = await makeUser({ id: "member-1", email: "member@example.com", role: "subscriber" });
    users.push(editor, member);
    const jar = new Jar();
    await signIn(editor.email, jar);

    const res = await del(`/api/users/${member.id}`, jar);
    expect(res.status).toBe(403);
    expect(findById(member.id)).toBeTruthy();
  });

  it("lets an editor read the user list and a single user", async () => {
    const editor = await makeUser({ id: "editor-1", email: "editor@example.com", role: "editor" });
    users.push(editor);
    const jar = new Jar();
    await signIn(editor.email, jar);

    expect((await get("/api/users", jar)).status).toBe(200);
    const detail = await get(`/api/users/${admin1.id}`, jar);
    expect(detail.status).toBe(200);
    // The audit trail carries IP addresses: administrators only.
    expect(detail.body.user).not.toHaveProperty("recentActivity");
  });
});

describe("GET /api/users", () => {
  it("keeps the unpaged answer without page, and pages with a total and the guest count", async () => {
    users.push(await makeUser({ id: "guest-1", email: "walk-in@example.com", role: "guest" }));
    const jar = new Jar();
    await signIn(admin1.email, jar);

    const all = await get("/api/users", jar);
    expect(all.status).toBe(200);
    expect(all.body).not.toHaveProperty("total");
    expect(all.body.users.some((u: { id: string }) => u.id === "guest-1")).toBe(true);

    const staff = users.filter((u) => u.site_id === SITE_ID && u.role !== "guest").length;
    const paged = await get("/api/users?page=99&pageSize=1", jar);
    expect(paged.status).toBe(200);
    expect(paged.body).toMatchObject({ total: staff, page: staff, pageSize: 1, guests: 1 });
    expect(paged.body.users).toHaveLength(1);
    expect(paged.body.users[0].role).not.toBe("guest");

    const withGuests = await get("/api/users?page=1&guests=1", jar);
    expect(withGuests.body.total).toBe(staff + 1);
  });
});

describe("GET /api/users/:id", () => {
  it("returns the user", async () => {
    const jar = new Jar();
    await signIn(admin1.email, jar);
    const res = await get(`/api/users/${admin1.id}`, jar);
    expect(res.status).toBe(200);
    expect(res.body.user).toMatchObject({ id: admin1.id, email: admin1.email, role: "administrator" });
  });

  it("returns the detail sections without leaking credential columns", async () => {
    const jar = new Jar();
    await signIn(admin1.email, jar);
    const res = await get(`/api/users/${admin1.id}`, jar);
    expect(res.body.user).toMatchObject({
      twoFactorEnabled: false,
      content: { total: 0, byStatus: {}, recent: [] },
      recentActivity: [],
    });
    expect(res.body.user).not.toHaveProperty("password_hash");
    expect(res.body.user).not.toHaveProperty("totp_confirmed_at");
  });

  it("404s for an unknown id", async () => {
    const jar = new Jar();
    await signIn(admin1.email, jar);
    const res = await get("/api/users/does-not-exist", jar);
    expect(res.status).toBe(404);
  });

  it("does not expose a user from another site", async () => {
    const foreign = await makeUser({ id: "foreign-1", site_id: OTHER_SITE_ID, email: "foreign@example.com" });
    users.push(foreign);
    const jar = new Jar();
    await signIn(admin1.email, jar);

    expect((await get(`/api/users/${foreign.id}`, jar)).status).toBe(404);
  });
});

describe("PATCH /api/users/:id", () => {
  it("updates display name and role", async () => {
    const member = await makeUser({ id: "member-1", email: "member@example.com", role: "subscriber" });
    users.push(member);
    const jar = new Jar();
    await signIn(admin1.email, jar);

    const res = await patch(`/api/users/${member.id}`, { displayName: "New Name", role: "editor" }, jar);
    expect(res.status).toBe(200);
    expect(findById(member.id)).toMatchObject({ display_name: "New Name", role: "editor" });
  });

  it("blocks demoting the sole administrator, including self-demotion", async () => {
    const jar = new Jar();
    await signIn(admin1.email, jar);

    const res = await patch(`/api/users/${admin1.id}`, { role: "editor" }, jar);
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/last administrator/i);
    expect(findById(admin1.id)?.role).toBe("administrator");
  });

  it("allows demoting an administrator when another one remains", async () => {
    const admin2 = await makeUser({ id: "admin-2", email: "admin2@example.com", role: "administrator" });
    users.push(admin2);
    const jar = new Jar();
    await signIn(admin1.email, jar);

    const res = await patch(`/api/users/${admin2.id}`, { role: "editor" }, jar);
    expect(res.status).toBe(200);
    expect(findById(admin2.id)?.role).toBe("editor");
  });

  it("404s when patching an unknown id with a role change", async () => {
    const jar = new Jar();
    await signIn(admin1.email, jar);
    const res = await patch("/api/users/does-not-exist", { role: "editor" }, jar);
    expect(res.status).toBe(404);
  });

  it("does not update or report success for a user from another site", async () => {
    const foreign = await makeUser({
      id: "foreign-1",
      site_id: OTHER_SITE_ID,
      email: "foreign@example.com",
      display_name: "Foreign User",
    });
    users.push(foreign);
    const jar = new Jar();
    await signIn(admin1.email, jar);

    const res = await patch(`/api/users/${foreign.id}`, { displayName: "Cross-site update" }, jar);

    expect(res.status).toBe(404);
    expect(findById(foreign.id)?.display_name).toBe("Foreign User");
  });
});

describe("PATCH /api/users/:id email and username", () => {
  it("changes a member's email: signs them out, tells the old address, keeps the admin signed in", async () => {
    users.push(await makeUser({ id: "member-1", email: "old@example.com", username: "member", role: "subscriber", display_name: "Member" }));
    const jar = new Jar();
    await signIn(admin1.email, jar);

    const res = await patch("/api/users/member-1", { email: " New@Example.com ", displayName: "Renamed" }, jar);
    expect(res.status).toBe(200);
    expect(findById("member-1")).toMatchObject({ email: "new@example.com", display_name: "Renamed", token_version: 1 });
    await vi.waitFor(() => expect(sentTemplates).toEqual([expect.objectContaining({ to: "old@example.com", key: "core.security-alert" })]));
    expect(findById(admin1.id)?.token_version).toBe(0);
  });

  it("changes a guest's email without a notice or sign-out", async () => {
    users.push(await makeUser({ id: "guest-1", email: "old@example.com", username: "guest", role: "guest" }));
    const jar = new Jar();
    await signIn(admin1.email, jar);

    const res = await patch("/api/users/guest-1", { email: "new@example.com" }, jar);
    expect(res.status).toBe(200);
    expect(findById("guest-1")).toMatchObject({ email: "new@example.com", token_version: 0 });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(sentTemplates).toEqual([]);
  });

  it("lets an administrator change their own email without signing themselves out", async () => {
    const jar = new Jar();
    await signIn(admin1.email, jar);

    const res = await patch(`/api/users/${admin1.id}`, { email: "me@example.com" }, jar);
    expect(res.status).toBe(200);
    expect(findById(admin1.id)).toMatchObject({ email: "me@example.com", token_version: 0 });
  });

  it("changes a username", async () => {
    users.push(await makeUser({ id: "member-1", email: "member@example.com", username: "member" }));
    const jar = new Jar();
    await signIn(admin1.email, jar);

    const res = await patch("/api/users/member-1", { username: "member.two" }, jar);
    expect(res.status).toBe(200);
    expect(findById("member-1")?.username).toBe("member.two");
  });

  it("refuses an email or username another account uses, naming the field and changing nothing", async () => {
    users.push(await makeUser({ id: "member-1", email: "member@example.com", username: "member", display_name: "Member" }));
    users.push(await makeUser({ id: "member-2", email: "taken@example.com", username: "Taken" }));
    const jar = new Jar();
    await signIn(admin1.email, jar);

    const email = await patch("/api/users/member-1", { email: "taken@example.com", displayName: "Renamed" }, jar);
    expect(email.status).toBe(409);
    expect(email.body).toMatchObject({ field: "email", error: expect.stringMatching(/already uses that email/) });
    const username = await patch("/api/users/member-1", { username: "taken" }, jar);
    expect(username.status).toBe(409);
    expect(username.body).toMatchObject({ field: "username", error: expect.stringMatching(/already uses that username/) });
    expect(findById("member-1")).toMatchObject({ email: "member@example.com", username: "member", display_name: "Member" });
  });

  it("refuses a malformed username", async () => {
    users.push(await makeUser({ id: "member-1", email: "member@example.com", username: "member" }));
    const jar = new Jar();
    await signIn(admin1.email, jar);

    const res = await patch("/api/users/member-1", { username: "has space" }, jar);
    expect(res.status).toBe(400);
    expect(findById("member-1")?.username).toBe("member");
  });

  it("blocks a non-admin from changing an email", async () => {
    users.push(await makeUser({ id: "editor-1", email: "editor@example.com", role: "editor" }));
    users.push(await makeUser({ id: "member-1", email: "old@example.com", role: "subscriber" }));
    const jar = new Jar();
    await signIn("editor@example.com", jar);

    const res = await patch("/api/users/member-1", { email: "new@example.com" }, jar);
    expect(res.status).toBe(403);
    expect(findById("member-1")?.email).toBe("old@example.com");
  });
});

describe("POST /api/users duplicates", () => {
  it("refuses an email or username another account uses", async () => {
    users.push(await makeUser({ id: "member-1", email: "member@example.com", username: "member" }));
    const jar = new Jar();
    await signIn(admin1.email, jar);

    const account = { displayName: "New", password: "another-long-password-1", role: "subscriber" };
    const email = await post("/api/users", { ...account, email: "Member@example.com", username: "fresh" }, jar);
    expect(email.status).toBe(409);
    expect(email.body).toMatchObject({ field: "email" });
    const username = await post("/api/users", { ...account, email: "fresh@example.com", username: "MEMBER" }, jar);
    expect(username.status).toBe(409);
    expect(username.body).toMatchObject({ field: "username" });
    expect(users).toHaveLength(2);
  });

  it("refuses to invite an email another account uses", async () => {
    users.push(await makeUser({ id: "member-1", email: "member@example.com", username: "member" }));
    const jar = new Jar();
    await signIn(admin1.email, jar);

    const res = await post("/api/users/invite", { email: "member@example.com" }, jar);
    expect(res.status).toBe(409);
    expect(users).toHaveLength(2);
  });
});

describe("additional roles", () => {
  it("adds, lists, and replaces a user's additional roles", async () => {
    const member = await makeUser({ id: "member-1", email: "member@example.com", role: "subscriber" });
    users.push(member);
    const jar = new Jar();
    await signIn(admin1.email, jar);

    expect((await patch(`/api/users/${member.id}`, { additionalRoles: ["author"] }, jar)).status).toBe(200);
    expect(findById(member.id)?.role).toBe("subscriber");

    const detail = await get(`/api/users/${member.id}`, jar);
    expect(detail.body.user.additionalRoles).toEqual(["author"]);
    expect(detail.body.user.effectiveCapabilities).toEqual(expect.arrayContaining(["content:read", "content:create"]));
    const list = await get("/api/users", jar);
    expect(list.body.users.find((u: { id: string }) => u.id === member.id).additionalRoles).toEqual(["author"]);

    expect((await patch(`/api/users/${member.id}`, { additionalRoles: [] }, jar)).status).toBe(200);
    expect((await get(`/api/users/${member.id}`, jar)).body.user.additionalRoles).toEqual([]);
  });

  it("refuses administrator and unknown roles as additional roles", async () => {
    const member = await makeUser({ id: "member-1", email: "member@example.com", role: "subscriber" });
    users.push(member);
    const jar = new Jar();
    await signIn(admin1.email, jar);

    const admin = await patch(`/api/users/${member.id}`, { additionalRoles: ["administrator"] }, jar);
    expect(admin.status).toBe(400);
    expect(admin.body.error).toMatch(/primary role/i);
    expect((await patch(`/api/users/${member.id}`, { additionalRoles: ["wizard"] }, jar)).status).toBe(400);
    expect(extraRoles).toEqual([]);
  });

  it("drops an additional role once it becomes the primary role", async () => {
    const member = await makeUser({ id: "member-1", email: "member@example.com", role: "subscriber" });
    users.push(member);
    extraRoles.push({ user_id: member.id, site_id: SITE_ID, role: "author" });
    const jar = new Jar();
    await signIn(admin1.email, jar);

    expect((await patch(`/api/users/${member.id}`, { role: "author" }, jar)).status).toBe(200);
    expect(findById(member.id)?.role).toBe("author");
    expect(extraRoles).toEqual([]);
  });

  it("lets an administrator add a role to themselves without signing them out", async () => {
    const jar = new Jar();
    await signIn(admin1.email, jar);

    expect((await patch(`/api/users/${admin1.id}`, { additionalRoles: ["subscriber"] }, jar)).status).toBe(200);
    expect(extraRoles).toEqual([{ user_id: admin1.id, site_id: SITE_ID, role: "subscriber" }]);
    expect((await get(`/api/users/${admin1.id}`, jar)).status).toBe(200);
  });

  it("still refuses changing your own grants and denies", async () => {
    const jar = new Jar();
    await signIn(admin1.email, jar);
    const res = await patch(`/api/users/${admin1.id}`, { grants: [] }, jar);
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/own access policy/i);
  });

  it("blocks a non-admin from changing additional roles", async () => {
    const editor = await makeUser({ id: "editor-1", email: "editor@example.com", role: "editor" });
    const member = await makeUser({ id: "member-1", email: "member@example.com", role: "subscriber" });
    users.push(editor, member);
    const jar = new Jar();
    await signIn(editor.email, jar);

    expect((await patch(`/api/users/${member.id}`, { additionalRoles: ["author"] }, jar)).status).toBe(403);
    expect(extraRoles).toEqual([]);
  });
});

describe("DELETE /api/users/:id", () => {
  it("blocks deleting yourself", async () => {
    const jar = new Jar();
    await signIn(admin1.email, jar);
    const res = await del(`/api/users/${admin1.id}`, jar);
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/cannot delete yourself/i);
    expect(findById(admin1.id)).toBeTruthy();
  });

  it("removes a non-administrator", async () => {
    const member = await makeUser({ id: "member-1", email: "member@example.com", role: "subscriber" });
    users.push(member);
    const jar = new Jar();
    await signIn(admin1.email, jar);

    const res = await del(`/api/users/${member.id}`, jar);
    expect(res.status).toBe(200);
    expect(findById(member.id)).toBeUndefined();
  });

  it("allows removing an administrator when another one remains", async () => {
    const admin2 = await makeUser({ id: "admin-2", email: "admin2@example.com", role: "administrator" });
    users.push(admin2);
    const jar = new Jar();
    await signIn(admin1.email, jar);

    const res = await del(`/api/users/${admin2.id}`, jar);
    expect(res.status).toBe(200);
    expect(findById(admin2.id)).toBeUndefined();
  });

  it("404s for an unknown id", async () => {
    const jar = new Jar();
    await signIn(admin1.email, jar);
    const res = await del("/api/users/does-not-exist", jar);
    expect(res.status).toBe(404);
  });

  it("does not delete a user from another site", async () => {
    const foreign = await makeUser({ id: "foreign-1", site_id: OTHER_SITE_ID, email: "foreign@example.com" });
    users.push(foreign);
    const jar = new Jar();
    await signIn(admin1.email, jar);

    expect((await del(`/api/users/${foreign.id}`, jar)).status).toBe(404);
    expect(findById(foreign.id)).toEqual(foreign);
  });
});
