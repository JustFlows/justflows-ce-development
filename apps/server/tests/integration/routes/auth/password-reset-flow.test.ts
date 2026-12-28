import express from "express";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { createHash } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

process.env.APP_SECRET = "test-secret-that-is-at-least-32-characters-long";
process.env.STATE = "INSTALLED";

/**
 * The emailed password-reset flow (#93), driven end to end through the real
 * routes. What matters here is the security shape: the request side never
 * reveals whether an address exists, a link works exactly once, an expired link
 * is refused, the account's sessions are all revoked, and no session is
 * established — so a second factor still stands between the reset and access.
 *
 * The default account is a member, using the site's own pages. Staff use the
 * admin's pages under the admin path; that split is covered at the end.
 */

const SITE_ID = "22222222-2222-4222-8222-222222222222";

interface UserRow {
  id: string;
  site_id: string;
  email: string;
  display_name: string;
  role: string;
  password_hash: string;
  token_version: number;
  email_confirmed_at?: string;
}

interface ResetRow {
  id: string;
  user_id: string;
  site_id: string;
  token_hash: string;
  requested_ip: string | null;
  created_at: string;
  expires_at: string;
  used_at: string | null;
}

interface ConfirmRow {
  user_id: string;
  site_id: string;
  token_hash: string;
  expires_at: string;
}

let users: UserRow[];
let resets: ResetRow[];
let confirmations: ConfirmRow[] = [];
let sentMail: { to: string; subject: string; text: string; key?: string }[];
/** When true, template mail fails the way an unreachable mail server does. */
let mailDown = false;
let deviceSessions: Array<{ id: string; user_id: string; site_id: string }> = [];

let settings = {
  adminEmail: "admin@example.com",
  usersCanRegister: false,
  membersConfirmEmail: false,
  defaultRole: "subscriber",
  passwordResetEnabled: true,
  passwordResetRoles: [] as string[],
  timezone: "UTC",
  dateFormat: "Y-m-d",
  timeFormat: "H:i",
  startOfWeek: 1,
};

function sqlTime(d: Date): string {
  return d.toISOString().replace("T", " ").replace(/\.\d+Z$/, "");
}

/** Minimal SQL interpreter covering only the statements these routes issue. */
const fakeDb = {
  async query<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    if (/FROM sites/i.test(sql)) {
      return [{ id: SITE_ID, name: "Test Site" }] as unknown as T[];
    }
    if (/JOIN email_confirmations/i.test(sql)) {
      const [siteId, email] = params as string[];
      return users.filter((u) => u.site_id === siteId && u.email === email && confirmations.some((c) => c.user_id === u.id)) as unknown as T[];
    }
    if (/FROM email_confirmations/i.test(sql)) {
      if (/token_hash = \?/i.test(sql)) {
        const [tokenHash, siteId, notAfter] = params as string[];
        return confirmations.filter((c) => c.token_hash === tokenHash && c.site_id === siteId && c.expires_at > notAfter!) as unknown as T[];
      }
      const [userId] = params as string[];
      return confirmations.filter((c) => c.user_id === userId) as unknown as T[];
    }
    if (/FROM users/i.test(sql)) {
      if (/email = \?/.test(sql)) {
        const [siteId, email] = params as string[];
        return users.filter((u) => u.site_id === siteId && u.email === email) as unknown as T[];
      }
      if (/id = \?/.test(sql)) {
        const [id, siteId] = params as string[];
        return users.filter(
          (u) => u.id === id && (siteId === undefined || u.site_id === siteId),
        ) as unknown as T[];
      }
      return [] as T[];
    }
    if (/FROM user_sessions/i.test(sql)) {
      const [id] = params as string[];
      return deviceSessions.filter((row) => row.id === id) as unknown as T[];
    }
    if (/FROM password_resets/i.test(sql)) {
      const [tokenHash, notAfter] = params as [string, string];
      return resets
        .filter((r) => r.token_hash === tokenHash && !r.used_at && r.expires_at > notAfter)
        .map((r) => ({ id: r.id, user_id: r.user_id, site_id: r.site_id })) as unknown as T[];
    }
    return [] as T[];
  },
  async run(sql: string, params: unknown[] = []): Promise<void> {
    if (/^INSERT INTO users/i.test(sql)) {
      const [id, siteId, email, , displayName, hash, role] = params as string[];
      users.push({ id: id!, site_id: siteId!, email: email!, display_name: displayName!, role: role!, password_hash: hash!, token_version: 0 });
      return;
    }
    if (/^INSERT INTO user_sessions/i.test(sql)) {
      const [id, userId, siteId] = params as string[];
      deviceSessions.push({ id: id!, user_id: userId!, site_id: siteId! });
      return;
    }
    if (/^INSERT INTO email_confirmations/i.test(sql)) {
      const [user_id, site_id, token_hash, , expires_at] = params as string[];
      confirmations.push({ user_id: user_id!, site_id: site_id!, token_hash: token_hash!, expires_at: expires_at! });
      return;
    }
    if (/^DELETE FROM email_confirmations WHERE user_id/i.test(sql)) {
      await this.execute(sql, params);
      return;
    }
    if (/^UPDATE users SET email_confirmed_at/i.test(sql)) {
      const [at, userId] = params as string[];
      const row = users.find((user) => user.id === userId);
      if (row) row.email_confirmed_at = at;
      return;
    }
    if (/^INSERT INTO password_resets/i.test(sql)) {
      const [id, user_id, site_id, token_hash, requested_ip, created_at, expires_at] =
        params as (string | null)[];
      resets.push({
        id: id!,
        user_id: user_id!,
        site_id: site_id!,
        token_hash: token_hash!,
        requested_ip: requested_ip ?? null,
        created_at: created_at!,
        expires_at: expires_at!,
        used_at: null,
      });
      return;
    }
    if (/^DELETE FROM password_resets/i.test(sql)) {
      if (/user_id = \?/i.test(sql)) {
        const [userId, siteId] = params as string[];
        resets = resets.filter((r) => !(r.user_id === userId && r.site_id === siteId));
      } else {
        const [cutoff] = params as [string];
        resets = resets.filter((r) => !(r.expires_at < cutoff || r.used_at));
      }
      return;
    }
    if (/UPDATE password_resets SET used_at/i.test(sql)) {
      const [usedAt, id] = params as [string, string];
      const row = resets.find((r) => r.id === id);
      if (row) row.used_at = usedAt;
      return;
    }
    if (/UPDATE users SET token_version/i.test(sql)) {
      const [id, siteId] = params as string[];
      const row = users.find((u) => u.id === id && u.site_id === siteId);
      if (row) row.token_version += 1;
      return;
    }
    if (/UPDATE users SET role = \?/i.test(sql)) {
      const [role, , id, siteId, from] = params as string[];
      const row = users.find((u) => u.id === id && u.site_id === siteId && u.role === from);
      if (row) row.role = role!;
      return;
    }
    if (/UPDATE users SET password_hash/i.test(sql)) {
      const [hash, , id, siteId] = params as [string, string, string, string];
      const row = users.find((u) => u.id === id && u.site_id === siteId);
      if (row) row.password_hash = hash;
      return;
    }
    // audit_log inserts and anything else: no-op.
  },
  async execute(sql: string, params: unknown[] = []): Promise<number> {
    if (/^DELETE FROM email_confirmations WHERE user_id/i.test(sql)) {
      const [userId] = params as string[];
      const before = confirmations.length;
      confirmations = confirmations.filter((c) => c.user_id !== userId);
      return before - confirmations.length;
    }
    if (/^DELETE FROM email_confirmations WHERE token_hash/i.test(sql)) {
      const [tokenHash] = params as string[];
      const before = confirmations.length;
      confirmations = confirmations.filter((c) => c.token_hash !== tokenHash);
      return before - confirmations.length;
    }
    if (/UPDATE password_resets SET used_at/i.test(sql)) {
      const [usedAt, id, expiresAfter] = params as [string, string, string];
      const row = resets.find((reset) => reset.id === id && !reset.used_at && reset.expires_at > expiresAfter);
      if (!row) return 0;
      row.used_at = usedAt;
      return 1;
    }
    if (/UPDATE users\s+SET password_hash/i.test(sql)) {
      const [hash, , id, siteId] = params as [string, string, string, string];
      const row = users.find((account) => account.id === id && account.site_id === siteId);
      if (!row) return 0;
      row.password_hash = hash;
      row.token_version += 1;
      return 1;
    }
    if (/^DELETE FROM password_resets/i.test(sql)) {
      const [userId, siteId] = params as string[];
      const before = resets.length;
      resets = resets.filter((reset) => !(reset.user_id === userId && reset.site_id === siteId));
      return before - resets.length;
    }
    return 0;
  },
  async transaction<T>(fn: (tx: { execute: (sql: string, params?: unknown[]) => Promise<number> }) => Promise<T>): Promise<T> {
    return fn(fakeDb);
  },
  async close(): Promise<void> {},
};

vi.mock("../../../../src/lib/database/db.js", () => ({ getDb: async () => fakeDb, getControlDb: async () => fakeDb, resetDb: () => {} }));
vi.mock("../../../../src/lib/settings/general-settings.js", () => ({
  getGeneralSettings: async () => settings,
}));
vi.mock("../../../../src/lib/email/mail.js", () => ({
  sendMail: async (msg: { to: string; subject: string; text: string }) => {
    sentMail.push(msg);
    return { ok: true };
  },
  sendTemplateMail: async (msg: { to: string; key: string; values: Record<string, string> }) => {
    if (mailDown) return { ok: false, error: "connect ECONNREFUSED" };
    sentMail.push({
      to: msg.to,
      key: msg.key,
      subject: msg.key.includes("changed") ? "Your password was changed" : "Reset your password",
      text: Object.values(msg.values).join("\n"),
    });
    return { ok: true };
  },
  notifyAdmin: async () => ({ ok: true }),
}));
const adminPath = vi.hoisted(() => ({ path: "/control-room" }));
vi.mock("../../../../src/lib/admin/admin-path.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../src/lib/admin/admin-path.js")>()),
  getAdminPathConfig: async () => ({ path: adminPath.path, oldPathBehavior: "not_found" }),
}));
const siteState = vi.hoisted(() => ({ closed: false }));
vi.mock("../../../../src/lib/settings/site-visibility.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../src/lib/settings/site-visibility.js")>()),
  isSiteClosed: async () => siteState.closed,
}));
const quota = vi.hoisted(() => ({ full: false }));
vi.mock("../../../../src/lib/tenancy/quotas.js", () => ({
  enforceQuota: async () => (quota.full ? { status: 403, error: "User limit reached", code: "quota_exceeded", meter: "users" } : null),
}));
vi.mock("../../../../src/lib/plugins/plugin-runtime.js", () => ({
  getRuntimeHooks: () => ({ dispatchAction: async () => {}, has: () => false }),
  ensurePluginRuntime: async () => {},
  getPluginLoader: () => null,
}));

const { default: authRoutes } = await import("../../../../src/routes/auth/auth.js");
const { csrfProtection } = await import("../../../../src/middleware/csrf.js");
const { hashPassword, verifyPassword } = await import("../../../../src/lib/auth/password.js");
const { hashResetToken } = await import("../../../../src/lib/auth/password-reset-db.js");
const { resetRateLimits } = await import("../../../../src/lib/security/rate-limit.js");
const { runWithFrontendLinks } = await import("../../../../src/lib/auth/frontend-shoppers.js");

let server: Server;
let base: string;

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

async function get(path: string, jar: Jar) {
  const headers: Record<string, string> = {};
  const cookie = jar.header();
  if (cookie) headers.cookie = cookie;
  const res = await fetch(`${base}${path}`, { headers });
  jar.absorb(res);
  return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, any> };
}

async function post(path: string, body: unknown, jar: Jar) {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  const cookie = jar.header();
  if (cookie) headers.cookie = cookie;
  const csrf = jar.get("jf_csrf");
  if (csrf) headers["x-csrf-token"] = decodeURIComponent(csrf);
  const res = await fetch(`${base}${path}`, { method: "POST", headers, body: JSON.stringify(body) });
  jar.absorb(res);
  return {
    status: res.status,
    setCookie: res.headers.getSetCookie?.() ?? [],
    body: (await res.json().catch(() => ({}))) as Record<string, any>,
  };
}

/** Let the fire-and-forget forgot-password work settle. */
const flush = () => new Promise((r) => setTimeout(r, 60));

async function requestReset(email: string, jar = new Jar()) {
  await get("/api/auth/csrf", jar);
  const res = await post("/api/auth/password/forgot", { email }, jar);
  await flush();
  return res;
}

/** Pull the token out of the most recent reset email. */
function tokenFromMail(): string {
  const mail = sentMail.at(-1)!;
  return /token=([A-Za-z0-9_-]+)/.exec(mail.text)![1]!;
}

beforeAll(async () => {
  // The forgot-password work is not awaited by the route, and `flush` gives it a
  // fixed window. Load the modules its account check imports lazily up front,
  // so the first test does not spend that window on module loading.
  await Promise.all([
    import("../../../../src/lib/auth/auth-surface.js"),
    import("../../../../src/lib/auth/access-policy.js"),
    import("../../../../src/lib/tenancy/registry.js"),
    import("../../../../src/lib/account/pages.js"),
  ]);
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
  /**
   * Stands in for the frontend client middleware (tested in
   * frontend-client-flow): a request marked `x-test-frontend` comes from a
   * frontend client whose account page is that header's value.
   */
  app.use((req, _res, next) => {
    const accountUrl = req.get("x-test-frontend");
    if (!accountUrl) { next(); return; }
    req.frontendClient = { keyId: "key-1", name: "Storefront", siteId: SITE_ID, accountUrl, rateLimitPerMin: null, connectionIp: "127.0.0.1", shopperAgent: null, staff: false, shopper: null };
    runWithFrontendLinks(accountUrl, () => next());
  });
  app.use("/api", csrfProtection);
  app.use("/api/auth", authRoutes);
  server = app.listen(0);
  await new Promise<void>((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => {
  server?.close();
});

beforeEach(async () => {
  quota.full = false;
  resetRateLimits();
  mailDown = false;
  sentMail = [];
  resets = [];
  confirmations = [];
  deviceSessions = [];
  settings = {
    adminEmail: "admin@example.com",
    usersCanRegister: false,
    membersConfirmEmail: false,
    defaultRole: "subscriber",
    passwordResetEnabled: true,
    passwordResetRoles: [],
    timezone: "UTC",
    dateFormat: "Y-m-d",
    timeFormat: "H:i",
    startOfWeek: 1,
  };
  users = [
    {
      id: "11111111-1111-4111-8111-111111111111",
      site_id: SITE_ID,
      email: "person@example.com",
      display_name: "Person",
      role: "subscriber",
      password_hash: await hashPassword("the-old-password-1"),
      token_version: 0,
    },
  ];
});

describe("POST /api/auth/password/forgot — no enumeration", () => {
  it("answers identically for a known and an unknown address", async () => {
    const known = await requestReset("person@example.com");
    const unknown = await requestReset("nobody@example.com");
    expect(known.status).toBe(200);
    expect(known.body).toEqual({ ok: true });
    expect(unknown.status).toBe(200);
    expect(unknown.body).toEqual({ ok: true });
  });

  it("only mails a link when the address is real", async () => {
    await requestReset("person@example.com");
    expect(sentMail).toHaveLength(1);
    expect(sentMail[0]!.to).toBe("person@example.com");
    expect(sentMail[0]!.text).toContain("/reset-password?token=");

    sentMail = [];
    await requestReset("nobody@example.com");
    expect(sentMail).toHaveLength(0);
  });

  it("rejects a malformed address without touching the store", async () => {
    const jar = new Jar();
    await get("/api/auth/csrf", jar);
    const res = await post("/api/auth/password/forgot", { email: "not-an-email" }, jar);
    expect(res.status).toBe(400);
    expect(sentMail).toHaveLength(0);
  });

  it("stores only the hash of the token, never the token", async () => {
    await requestReset("person@example.com");
    const token = tokenFromMail();
    expect(resets).toHaveLength(1);
    expect(resets[0]!.token_hash).toBe(hashResetToken(token));
    expect(resets[0]!.token_hash).not.toContain(token);
  });

  it("prints the link to the console only when NODE_ENV is development", async () => {
    const spy = vi.spyOn(console, "log").mockImplementation(() => {});
    const original = process.env.NODE_ENV;
    try {
      process.env.NODE_ENV = "test";
      await requestReset("person@example.com");
      expect(spy.mock.calls.flat().join(" ")).not.toContain("/reset-password?token=");

      spy.mockClear();
      process.env.NODE_ENV = "development";
      await requestReset("person@example.com");
      expect(spy.mock.calls.flat().join(" ")).toContain("/reset-password?token=");
    } finally {
      process.env.NODE_ENV = original;
      spy.mockRestore();
    }
  });
});

describe("POST /api/auth/password/forgot — rate limiting", () => {
  it("stops a burst from one IP with 429", async () => {
    const jar = new Jar();
    await get("/api/auth/csrf", jar);
    const codes: number[] = [];
    for (let i = 0; i < 7; i += 1) {
      const res = await post(
        "/api/auth/password/forgot",
        { email: `user${i}@example.com` },
        jar,
      );
      codes.push(res.status);
    }
    expect(codes.filter((c) => c === 200).length).toBe(5);
    expect(codes.filter((c) => c === 429).length).toBeGreaterThan(0);
  });

  it("stops repeated requests for one address with 429", async () => {
    const codes: number[] = [];
    for (let i = 0; i < 5; i += 1) {
      // A fresh jar each time keeps the per-IP counter low; the per-address
      // counter is the one under test.
      const jar = new Jar();
      await get("/api/auth/csrf", jar);
      const res = await post(
        "/api/auth/password/forgot",
        { email: "person@example.com" },
        jar,
      );
      codes.push(res.status);
    }
    expect(codes.slice(0, 3)).toEqual([200, 200, 200]);
    expect(codes.slice(3)).toContain(429);
  });
});

describe("POST /api/auth/password/reset — redeeming a link", () => {
  it("sets the new password, revokes sessions, and does not sign the user in", async () => {
    await requestReset("person@example.com");
    const token = tokenFromMail();

    const jar = new Jar();
    await get("/api/auth/csrf", jar);
    const res = await post(
      "/api/auth/password/reset",
      { token, newPassword: "a-brand-new-password-9" },
      jar,
    );

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
    // No session cookie — a second factor still applies on the next sign-in.
    expect(res.setCookie.some((c) => c.startsWith("jf_session="))).toBe(false);

    const user = users[0]!;
    expect(await verifyPassword("a-brand-new-password-9", user.password_hash)).toBe(true);
    expect(user.token_version).toBe(1);
    // A confirmation email went out.
    expect(sentMail.at(-1)!.subject).toMatch(/password/i);
  });

  it("refuses a second use of the same link", async () => {
    await requestReset("person@example.com");
    const token = tokenFromMail();

    const first = await post(
      "/api/auth/password/reset",
      { token, newPassword: "a-brand-new-password-9" },
      await csrfJar(),
    );
    expect(first.status).toBe(200);

    const second = await post(
      "/api/auth/password/reset",
      { token, newPassword: "another-new-password-0" },
      await csrfJar(),
    );
    expect(second.status).toBe(400);
    expect(second.body.error).toMatch(/invalid or has expired/i);
  });

  it("refuses an expired link", async () => {
    await requestReset("person@example.com");
    // Force the stored row into the past.
    resets[0]!.expires_at = sqlTime(new Date(Date.now() - 60_000));
    const token = tokenFromMail();

    const res = await post(
      "/api/auth/password/reset",
      { token, newPassword: "a-brand-new-password-9" },
      await csrfJar(),
    );
    expect(res.status).toBe(400);
    expect(users[0]!.token_version).toBe(0);
  });

  it("rejects a weak password without consuming the link", async () => {
    await requestReset("person@example.com");
    const token = tokenFromMail();

    const weak = await post(
      "/api/auth/password/reset",
      { token, newPassword: "short" },
      await csrfJar(),
    );
    expect(weak.status).toBe(400);
    expect(resets[0]!.used_at).toBeNull();

    // The same link still works with an acceptable password.
    const ok = await post(
      "/api/auth/password/reset",
      { token, newPassword: "a-brand-new-password-9" },
      await csrfJar(),
    );
    expect(ok.status).toBe(200);
  });
});

describe("POST /api/auth/password/reset/verify", () => {
  it("reports a live token as valid and junk as invalid", async () => {
    await requestReset("person@example.com");
    const token = tokenFromMail();

    const good = await post("/api/auth/password/reset/verify", { token }, await csrfJar());
    expect(good.body).toEqual({ valid: true });

    const bad = await post(
      "/api/auth/password/reset/verify",
      { token: "x".repeat(43) },
      await csrfJar(),
    );
    expect(bad.body).toEqual({ valid: false });
  });
});

describe("administrator controls", () => {
  it("GET /password/forgot reflects the enabled flag", async () => {
    settings.passwordResetEnabled = true;
    expect((await get("/api/auth/password/forgot", new Jar())).body).toEqual({ enabled: true });
    settings.passwordResetEnabled = false;
    expect((await get("/api/auth/password/forgot", new Jar())).body).toEqual({ enabled: false });
  });

  it("mails nothing when self-service reset is disabled, but still answers ok", async () => {
    settings.passwordResetEnabled = false;
    const res = await requestReset("person@example.com");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
    expect(sentMail).toHaveLength(0);
  });

  it("honours a role allowlist", async () => {
    settings.passwordResetRoles = ["editor"];
    await requestReset("person@example.com"); // person is a subscriber
    expect(sentMail).toHaveLength(0);

    settings.passwordResetRoles = ["subscriber"];
    await requestReset("person@example.com");
    expect(sentMail).toHaveLength(1);
  });
});

describe("a completed reset cannot be undone by a stale link", () => {
  it("drops sibling links when the password changes", async () => {
    await requestReset("person@example.com");
    const first = tokenFromMail();
    await requestReset("person@example.com");
    const second = tokenFromMail();
    // Only the most recent link survives minting.
    expect(resets).toHaveLength(1);

    const older = await post(
      "/api/auth/password/reset/verify",
      { token: first },
      await csrfJar(),
    );
    expect(older.body).toEqual({ valid: false });

    const res = await post(
      "/api/auth/password/reset",
      { token: second, newPassword: "a-brand-new-password-9" },
      await csrfJar(),
    );
    expect(res.status).toBe(200);
    expect(resets).toHaveLength(0);
  });
});

/** A jar already carrying a CSRF cookie. */
async function csrfJar(): Promise<Jar> {
  const jar = new Jar();
  await get("/api/auth/csrf", jar);
  return jar;
}

describe("staff and members reset on separate pages", () => {
  beforeEach(() => { users[0]!.role = "administrator"; });

  it("never mails a staff account from the site's page, with the same answer", async () => {
    const res = await requestReset("person@example.com");
    expect(res.body).toEqual({ ok: true });
    expect(sentMail).toHaveLength(0);
  });

  it("mails staff a link to the admin's own reset page", async () => {
    const jar = await csrfJar();
    await post("/api/auth/password/forgot", { email: "person@example.com", adminPath: "/control-room" }, jar);
    await flush();
    expect(sentMail).toHaveLength(1);
    expect(sentMail[0]!.text).toContain("/control-room/reset-password?token=");
  });

  it("never mails a member from the admin's page", async () => {
    users[0]!.role = "subscriber";
    const jar = await csrfJar();
    await post("/api/auth/password/forgot", { email: "person@example.com", adminPath: "/control-room" }, jar);
    await flush();
    expect(sentMail).toHaveLength(0);
  });

  it("only redeems a staff link on the admin's page", async () => {
    const jar = await csrfJar();
    await post("/api/auth/password/forgot", { email: "person@example.com", adminPath: "/control-room" }, jar);
    await flush();
    const token = tokenFromMail();

    expect((await post("/api/auth/password/reset/verify", { token }, await csrfJar())).body).toEqual({ valid: false });
    const onSite = await post("/api/auth/password/reset", { token, newPassword: "a-brand-new-password-9" }, await csrfJar());
    expect(onSite.status).toBe(400);
    expect(resets).toHaveLength(1);

    expect((await post("/api/auth/password/reset/verify", { token, adminPath: "/control-room" }, await csrfJar())).body).toEqual({ valid: true });
    const onAdmin = await post("/api/auth/password/reset", { token, newPassword: "a-brand-new-password-9", adminPath: "/control-room" }, await csrfJar());
    expect(onAdmin.status).toBe(200);
  });
});

/**
 * A guest account (someone who booked or bought without signing up) has no
 * password. The emailed link is how the person proves the address is theirs,
 * and finishing it turns the guest into a normal account in the default role.
 */
describe("guest accounts are claimed by email", () => {
  const GUEST_ID = "33333333-3333-4333-8333-333333333333";

  beforeEach(() => {
    users.push({
      id: GUEST_ID,
      site_id: SITE_ID,
      email: "guest@example.com",
      display_name: "Guest",
      role: "guest",
      password_hash: "!guest",
      token_version: 0,
    });
  });

  const guest = () => users.find((u) => u.id === GUEST_ID)!;

  it("mails a guest a link from the forgot-password page, and the link claims the account", async () => {
    await requestReset("guest@example.com");
    expect(sentMail).toHaveLength(1);
    const res = await post("/api/auth/password/reset", { token: tokenFromMail(), newPassword: "a-brand-new-password-9" }, await (async () => {
      const jar = new Jar();
      await get("/api/auth/csrf", jar);
      return jar;
    })());
    expect(res.status).toBe(200);
    expect(guest().role).toBe("subscriber");
    expect(await verifyPassword("a-brand-new-password-9", guest().password_hash)).toBe(true);
  });

  it("checks the role the guest will get against the reset allowlist", async () => {
    settings.passwordResetRoles = ["subscriber"];
    await requestReset("guest@example.com");
    expect(sentMail).toHaveLength(1);
    sentMail = [];
    settings.passwordResetRoles = ["editor"];
    await requestReset("guest@example.com");
    expect(sentMail).toHaveLength(0);
  });

  it("mails nothing when claiming would go over the user limit", async () => {
    quota.full = true;
    const res = await requestReset("guest@example.com");
    expect(res.body).toEqual({ ok: true });
    expect(sentMail).toHaveLength(0);
    expect(guest().role).toBe("guest");
  });

  it("cannot sign in before it is claimed", async () => {
    const jar = new Jar();
    await get("/api/auth/csrf", jar);
    const res = await post("/api/auth/login", { email: "guest@example.com", password: "!guest" }, jar);
    expect(res.status).toBe(401);
    expect(res.setCookie.some((c) => c.startsWith("jf_session="))).toBe(false);
  });

  it("registering with a guest's email mails the claim link instead of refusing, and ignores the typed password", async () => {
    settings.usersCanRegister = true;
    const { createRegistrationFormToken } = await import("../../../../src/lib/auth/registration-guard.js");
    const jar = new Jar();
    await get("/api/auth/csrf", jar);
    const res = await post("/api/auth/register", {
      email: "guest@example.com",
      username: "taken-over",
      password: "attacker-chosen-password-1",
      formToken: createRegistrationFormToken(Date.now() - 10_000),
    }, jar);
    expect(res.status).toBe(202);
    expect(res.body).toEqual({ ok: true, emailed: true });
    expect(res.setCookie.some((c) => c.startsWith("jf_session="))).toBe(false);
    expect(sentMail.at(-1)!.to).toBe("guest@example.com");
    expect(guest().role).toBe("guest");
    expect(guest().password_hash).toBe("!guest");
  });

  it("still refuses to register an email that belongs to a real account", async () => {
    settings.usersCanRegister = true;
    const { createRegistrationFormToken } = await import("../../../../src/lib/auth/registration-guard.js");
    const jar = new Jar();
    await get("/api/auth/csrf", jar);
    const res = await post("/api/auth/register", {
      email: "person@example.com",
      username: "someone-new",
      password: "a-long-enough-passphrase-1",
      formToken: createRegistrationFormToken(Date.now() - 10_000),
    }, jar);
    expect(res.status).toBe(409);
  });
});

/**
 * A server-side frontend client (no cookie, no CSRF): emails it causes link to
 * its own account page, never to this site's pages.
 */
describe("through a frontend client", () => {
  const ACCOUNT = "https://shop.example/account";
  async function viaFrontend(path: string, body: unknown) {
    const res = await fetch(`${base}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", authorization: "Bearer jfk_frontend", "x-test-frontend": ACCOUNT },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, any>, setCookie: res.headers.getSetCookie() };
  }

  it("mails a reset link to the frontend's account page, which redeems it", async () => {
    expect((await viaFrontend("/api/auth/password/forgot", { email: "person@example.com" })).body).toEqual({ ok: true });
    await flush();
    expect(sentMail).toHaveLength(1);
    const link = /https:\/\/\S+/.exec(sentMail[0]!.text)![0];
    expect(link).toMatch(/^https:\/\/shop\.example\/account\?action=reset-password&token=/);
    expect(sentMail[0]!.text).not.toContain("/reset-password?");

    const token = tokenFromMail();
    expect((await viaFrontend("/api/auth/password/reset/verify", { token })).body).toEqual({ valid: true });
    const reset = await viaFrontend("/api/auth/password/reset", { token, newPassword: "a-brand-new-password-9" });
    expect(reset.status).toBe(200);
    expect(await verifyPassword("a-brand-new-password-9", users[0]!.password_hash)).toBe(true);
  });

  it("only ever serves members: an admin path sent along is ignored", async () => {
    users[0]!.role = "administrator";
    await viaFrontend("/api/auth/password/forgot", { email: "person@example.com", adminPath: "/control-room" });
    await flush();
    expect(sentMail).toHaveLength(0);
  });

  it("registers a shopper with a shopper token instead of a cookie, and links the welcome mail to the frontend", async () => {
    settings.usersCanRegister = true;
    const { createRegistrationFormToken } = await import("../../../../src/lib/auth/registration-guard.js");
    const res = await viaFrontend("/api/auth/register", {
      email: "new@example.com",
      username: "newshopper",
      password: "a-long-enough-passphrase-1",
      formToken: createRegistrationFormToken(Date.now() - 10_000),
    });
    expect(res.status).toBe(201);
    expect(res.body.shopperToken).toMatch(/^jfs_/);
    expect(res.body.redirectTo).toBeUndefined();
    expect(res.setCookie.some((cookie) => cookie.startsWith("jf_session="))).toBe(false);
    expect(users.some((user) => user.email === "new@example.com")).toBe(true);
    expect(deviceSessions).toHaveLength(1);
    await flush();
    const welcome = sentMail.find((mail) => mail.to === "new@example.com");
    expect(welcome?.text).toContain(`${ACCOUNT}?action=sign-in`);
    expect(welcome?.text).not.toContain("/login");
  });

  it("does not register through a frontend when new accounts would be staff", async () => {
    settings.usersCanRegister = true;
    settings.defaultRole = "editor";
    const { createRegistrationFormToken } = await import("../../../../src/lib/auth/registration-guard.js");
    const res = await viaFrontend("/api/auth/register", {
      email: "new@example.com",
      username: "newshopper",
      password: "a-long-enough-passphrase-1",
      formToken: createRegistrationFormToken(Date.now() - 10_000),
    });
    expect(res.status).toBe(403);
    expect(users.some((user) => user.email === "new@example.com")).toBe(false);
  });

  it("sends a guest's claim link to the frontend's account page", async () => {
    settings.usersCanRegister = true;
    users.push({ id: "44444444-4444-4444-8444-444444444444", site_id: SITE_ID, email: "guest@example.com", display_name: "Guest", role: "guest", password_hash: "!guest", token_version: 0 });
    const { createRegistrationFormToken } = await import("../../../../src/lib/auth/registration-guard.js");
    const res = await viaFrontend("/api/auth/register", {
      email: "guest@example.com",
      username: "claimer",
      password: "a-long-enough-passphrase-1",
      formToken: createRegistrationFormToken(Date.now() - 10_000),
    });
    expect(res.status).toBe(202);
    expect(sentMail.at(-1)!.text).toContain(`${ACCOUNT}?action=set-password&token=`);
  });
});

/**
 * Members confirm their email before they can sign in (#413). Registration
 * mails a link instead of a session; sign-in with the right password is
 * refused until the link is used; the link confirms but never signs in.
 */
describe("member email confirmation", () => {
  const ACCOUNT = "https://shop.example/account";
  const register = async (email = "new@example.com", jar = new Jar(), headers: Record<string, string> = {}) => {
    const { createRegistrationFormToken } = await import("../../../../src/lib/auth/registration-guard.js");
    if (!headers["x-test-frontend"]) await get("/api/auth/csrf", jar);
    const body = { email, username: email.split("@")[0]!.replace(/[^a-z0-9]/g, ""), password: "a-long-enough-passphrase-1", formToken: createRegistrationFormToken(Date.now() - 10_000) };
    if (headers["x-test-frontend"]) return viaFrontend("/api/auth/register", body);
    return post("/api/auth/register", body, jar);
  };
  async function viaFrontend(path: string, body: unknown) {
    const res = await fetch(`${base}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", authorization: "Bearer jfk_frontend", "x-test-frontend": ACCOUNT },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, any>, setCookie: res.headers.getSetCookie() };
  }
  const signIn = async (email: string, password = "a-long-enough-passphrase-1") => {
    const jar = new Jar();
    await get("/api/auth/csrf", jar);
    return post("/api/auth/login", { email, password }, jar);
  };
  const confirmTokenFromMail = () => {
    const mail = [...sentMail].reverse().find((m) => m.key === "core.registration-confirm")!;
    return /(?:confirm|token)=([A-Za-z0-9_-]+)/.exec(mail.text)![1]!;
  };
  const confirm = async (token: string) => {
    const jar = new Jar();
    await get("/api/auth/csrf", jar);
    return post("/api/auth/email/confirm", { token }, jar);
  };

  beforeEach(() => {
    settings.usersCanRegister = true;
    settings.membersConfirmEmail = true;
  });

  it("registers without a session and mails a confirm link to the sign-in page", async () => {
    const res = await register();
    expect(res.status).toBe(202);
    expect(res.body).toEqual({ ok: true, emailed: true });
    expect(res.setCookie.some((c) => c.startsWith("jf_session="))).toBe(false);
    expect(deviceSessions).toHaveLength(0);
    const user = users.find((u) => u.email === "new@example.com")!;
    expect(user).toBeTruthy();
    const mail = sentMail.find((m) => m.key === "core.registration-confirm")!;
    expect(mail.to).toBe("new@example.com");
    expect(mail.text).toMatch(/\/login\?confirm=[A-Za-z0-9_-]{40,}/);
    await flush();
    expect(sentMail.some((m) => m.key === "core.account-created")).toBe(false);
    /** Only the hash of the link's token is stored. */
    const token = confirmTokenFromMail();
    expect(confirmations).toEqual([expect.objectContaining({ user_id: user.id, token_hash: createHash("sha256").update(token).digest("hex") })]);
  });

  it("keeps the account pending when the confirm email cannot be sent, and says so with a code", async () => {
    mailDown = true;
    const res = await register();
    expect(res.status).toBe(503);
    expect(res.body.code).toBe("confirmation_not_sent");
    expect(res.setCookie.some((c) => c.startsWith("jf_session="))).toBe(false);
    expect(users.some((u) => u.email === "new@example.com")).toBe(true);
    /** Signing in later with the right password leads to a new link. */
    mailDown = false;
    expect((await signIn("new@example.com")).body.code).toBe("email_unconfirmed");
  });

  it("answers a new account the same way as a guest's address", async () => {
    users.push({ id: "44444444-4444-4444-8444-444444444444", site_id: SITE_ID, email: "guest@example.com", display_name: "Guest", role: "guest", password_hash: "!guest", token_version: 0 });
    const fresh = await register("new@example.com");
    const guest = await register("guest@example.com");
    expect([fresh.status, fresh.body]).toEqual([guest.status, guest.body]);
  });

  it("refuses the right password until the email is confirmed, and gives a wrong password the usual answer", async () => {
    await register();
    const right = await signIn("new@example.com");
    expect(right.status).toBe(403);
    expect(right.body.code).toBe("email_unconfirmed");
    expect(right.setCookie.some((c) => c.startsWith("jf_session="))).toBe(false);
    const wrong = await signIn("new@example.com", "not-the-password-1");
    expect(wrong.status).toBe(401);
    expect(wrong.body).toEqual({ error: "Invalid email or password" });
  });

  it("confirms with the link without signing in, sends the welcome email, then lets the member sign in", async () => {
    await register();
    const res = await confirm(confirmTokenFromMail());
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
    expect(res.setCookie.some((c) => c.startsWith("jf_session="))).toBe(false);
    expect(confirmations).toHaveLength(0);
    expect(users.find((user) => user.email === "new@example.com")?.email_confirmed_at).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
    await flush();
    expect(sentMail.some((m) => m.key === "core.account-created" && m.to === "new@example.com")).toBe(true);
    const signedIn = await signIn("new@example.com");
    expect(signedIn.status).toBe(200);
  });

  it("refuses a used, an expired, a foreign-site and a made-up link", async () => {
    await register();
    const token = confirmTokenFromMail();
    expect((await confirm(token)).status).toBe(200);
    const again = await confirm(token);
    expect(again.status).toBe(400);
    expect(again.body.code).toBe("confirm_link_invalid");

    sentMail = [];
    await register("late@example.com");
    const late = confirmTokenFromMail();
    confirmations[0]!.expires_at = "2000-01-01 00:00:00";
    expect((await confirm(late)).status).toBe(400);
    /** The account stays pending after its link expired. */
    expect((await signIn("late@example.com")).body.code).toBe("email_unconfirmed");

    confirmations[0]!.expires_at = "2999-01-01 00:00:00";
    confirmations[0]!.site_id = "99999999-9999-4999-8999-999999999999";
    expect((await confirm(late)).status).toBe(400);
    expect((await confirm("x".repeat(43))).status).toBe(400);
  });

  it("resends a new link only for a pending account, with one answer for every address", async () => {
    await register();
    const first = confirmTokenFromMail();
    const ask = async (email: string) => {
      const jar = new Jar();
      await get("/api/auth/csrf", jar);
      const res = await post("/api/auth/email/confirm/resend", { email }, jar);
      await flush();
      return res;
    };
    sentMail = [];
    const pending = await ask("new@example.com");
    const unknown = await ask("nobody@example.com");
    const confirmed = await ask("person@example.com");
    expect([pending.body, unknown.body, confirmed.body]).toEqual([{ ok: true }, { ok: true }, { ok: true }]);
    expect(sentMail.map((m) => [m.to, m.key])).toEqual([["new@example.com", "core.registration-confirm"]]);
    /** The new link replaces the old one. */
    expect((await confirm(first)).status).toBe(400);
    expect((await confirm(confirmTokenFromMail())).status).toBe(200);
  });

  it("limits resends per address", async () => {
    await register();
    const jar = new Jar();
    await get("/api/auth/csrf", jar);
    const statuses = [];
    for (let i = 0; i < 4; i++) statuses.push((await post("/api/auth/email/confirm/resend", { email: "new@example.com" }, jar)).status);
    expect(statuses).toEqual([200, 200, 200, 429]);
  });

  it("confirms the address when a password reset link is used", async () => {
    await register();
    await requestReset("new@example.com");
    const reset = await post("/api/auth/password/reset", { token: tokenFromMail(), newPassword: "a-brand-new-password-9" }, await (async () => { const jar = new Jar(); await get("/api/auth/csrf", jar); return jar; })());
    expect(reset.status).toBe(200);
    expect(confirmations).toHaveLength(0);
    expect(users.find((user) => user.email === "new@example.com")?.email_confirmed_at).toBeTruthy();
    expect((await signIn("new@example.com", "a-brand-new-password-9")).status).toBe(200);
  });

  it("leaves an account that never had to confirm unmarked after a password reset", async () => {
    await requestReset("person@example.com");
    const jar = new Jar();
    await get("/api/auth/csrf", jar);
    const reset = await post("/api/auth/password/reset", { token: tokenFromMail(), newPassword: "a-brand-new-password-9" }, jar);
    expect(reset.status).toBe(200);
    expect(users.find((user) => user.email === "person@example.com")?.email_confirmed_at).toBeUndefined();
  });

  it("never holds back an account that has no pending confirmation", async () => {
    users[0]!.password_hash = await hashPassword("a-long-enough-passphrase-1");
    expect((await signIn("person@example.com")).status).toBe(200);
  });

  it("lets a pending member sign in again once the setting is turned off", async () => {
    await register();
    settings.membersConfirmEmail = false;
    expect((await signIn("new@example.com")).status).toBe(200);
  });

  it("through a frontend client: no shopper token, the link goes to its account page, and its confirm sends the welcome there", async () => {
    const res = await register("new@example.com", new Jar(), { "x-test-frontend": ACCOUNT });
    expect(res.status).toBe(202);
    expect(res.body).toEqual({ ok: true, emailed: true });
    expect(res.body.shopperToken).toBeUndefined();
    const mail = sentMail.find((m) => m.key === "core.registration-confirm")!;
    expect(mail.text).toContain(`${ACCOUNT}?action=confirm-email&token=`);
    expect(mail.text).not.toContain("/login");

    const signedIn = await viaFrontend("/api/auth/login", { email: "new@example.com", password: "a-long-enough-passphrase-1" });
    expect(signedIn.status).toBe(403);
    expect(signedIn.body.code).toBe("email_unconfirmed");

    const confirmed = await viaFrontend("/api/auth/email/confirm", { token: confirmTokenFromMail() });
    expect(confirmed.status).toBe(200);
    await flush();
    expect(sentMail.find((m) => m.key === "core.account-created")?.text).toContain(`${ACCOUNT}?action=sign-in`);
  });
});
