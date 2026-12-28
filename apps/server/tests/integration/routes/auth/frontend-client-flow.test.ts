// SPDX-License-Identifier: MIT
import express from "express";
import { createHash } from "node:crypto";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

process.env.APP_SECRET = "test-secret-that-is-at-least-32-characters-long";
process.env.STATE = "INSTALLED";

/**
 * Frontend clients (justflows-ce#196): a server-side headless frontend signs a
 * shopper in with its key and acts for them with a shopper token, through the
 * real auth routes, CSRF guard and session middleware, with one in-memory user
 * row (the same harness as hidden-admin-login).
 */
interface UserRow {
  id: string;
  site_id: string;
  email: string;
  password_hash: string;
  role: string;
  token_version: number;
  totp_secret: string | null;
  totp_confirmed_at: string | null;
  totp_recovery_codes: string | null;
}

let user: UserRow;
let deviceSessions: Array<{ id: string; user_id: string; site_id: string; expires_at: string; revoked_at: string | null }>;

/**
 * Apply a SET clause.
 *
 * Placeholders are consumed in order and only by assignments that actually have
 * one — `col = NULL` binds no parameter, so counting columns rather than `?`
 * would shift every later value (and silently write the WHERE-clause ids into
 * columns, which is exactly what it did the first time).
 */
function applySet(row: UserRow, setClause: string, params: unknown[]): void {
  let next = 0;
  for (const assignment of setClause.split(",")) {
    const [rawColumn, ...rest] = assignment.split("=");
    const column = rawColumn!.trim();
    const expression = rest.join("=").trim();
    const target = row as unknown as Record<string, unknown>;

    if (expression === "?") {
      target[column] = params[next++] ?? null;
    } else if (/^null$/i.test(expression)) {
      target[column] = null;
    }
    // Anything else (COALESCE, arithmetic) is handled by an earlier branch.
  }
}

/** The one-time requests and codes of the session handoff (#435), by hash. */
const handoffs = new Map<string, Record<string, unknown>>();

/** Minimal SQL interpreter covering only the statements these routes issue. */
const fakeDb = {
  async query<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    if (/FROM users/i.test(sql)) {
      const byEmail = /email = \?/.test(sql);
      // Sign-in scopes the lookup to the site, so the email is not always the first parameter.
      const match = byEmail ? params.includes(user.email) : user.id === params[0];
      return match ? ([{ ...user }] as unknown as T[]) : [];
    }
    if (/FROM frontend_handoffs/i.test(sql)) {
      const [hash, kind, siteId, now] = params as string[];
      const row = handoffs.get(hash!);
      return row && row.kind === kind && row.site_id === siteId && String(row.expires_at) > now! ? ([{ ...row }] as unknown as T[]) : [];
    }
    if (/FROM sites/i.test(sql)) return [{ id: user.site_id, name: "Test Site" }] as unknown as T[];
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
    if (/^INSERT INTO users\b/i.test(sql)) insertedUsers.push(params);
    if (/^INSERT INTO frontend_handoffs/i.test(sql)) {
      const [hash, kind, site_id, api_key_id, return_url, code_challenge, user_id, session_id, session_issued_at, expires_at] = params;
      handoffs.set(String(hash), { kind, site_id, api_key_id, return_url, code_challenge, user_id, session_id, session_issued_at, expires_at });
      return;
    }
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
    if (/^UPDATE user_sessions SET expires_at/i.test(sql)) {
      const [expiresAt, id, userId, siteId, now] = params as string[];
      const row = deviceSessions.find((item) => item.id === id && item.user_id === userId && item.site_id === siteId && !item.revoked_at && item.expires_at > now!);
      if (row && row.expires_at < expiresAt!) row.expires_at = expiresAt!;
      return;
    }
    if (/UPDATE users SET token_version/i.test(sql)) {
      user.token_version += 1;
      return;
    }
    const setClause = /UPDATE users SET (.+?) WHERE/i.exec(sql)?.[1];
    if (!setClause) return;
    applySet(user, setClause, params);
  },
  async execute(sql: string, params: unknown[] = []): Promise<number> {
    if (/^DELETE FROM frontend_handoffs/i.test(sql)) return handoffs.delete(String(params[0])) ? 1 : 0;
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
  async close(): Promise<void> {},
};

/** The parameters of each account a test registered: id, site, email, username, display name, ... */
const insertedUsers: unknown[][] = [];
vi.mock("../../../../src/lib/database/db.js", () => ({
  getDb: async () => fakeDb,
  getControlDb: async () => fakeDb,
  resetDb: () => {},
}));
vi.mock("../../../../src/lib/email/mail.js", () => ({
  sendMail: async () => ({ ok: true }),
  sendTemplateMail: async () => ({ ok: true }),
  notifyAdmin: async () => ({ ok: true }),
}));
const adminPath = vi.hoisted(() => ({ path: "/admin" }));
vi.mock("../../../../src/lib/admin/admin-path.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../src/lib/admin/admin-path.js")>()),
  getAdminPathConfig: async () => ({ path: adminPath.path, oldPathBehavior: "not_found" }),
}));
const siteState = vi.hoisted(() => ({ closed: false }));
vi.mock("../../../../src/lib/settings/site-visibility.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../src/lib/settings/site-visibility.js")>()),
  isSiteClosed: async () => siteState.closed,
}));
/** Actions the routes send to plugins, so a test can see `auth.login` / `auth.logout`. */
const dispatched: Array<{ event: string; payload: unknown }> = [];
vi.mock("../../../../src/lib/plugins/plugin-runtime.js", () => ({
  getRuntimeHooks: () => ({
    dispatchAction: async (event: string, payload: unknown) => {
      dispatched.push({ event, payload });
    },
    applyFilter: async (_name: string, value: unknown) => value,
    has: () => false,
  }),
  ensurePluginRuntime: async () => {},
  getPluginLoader: () =>
    pluginState.capabilities.length
      ? { roleRegistry: { get: () => undefined, all: () => [] }, capabilityRegistry: { all: () => pluginState.capabilities } }
      : null,
}));
/**
 * Capabilities active plugins register (justflows-ce#412). A test adds one a
 * plugin gives every subscriber, marked `member` or not.
 */
const pluginState = vi.hoisted(() => ({
  capabilities: [] as Array<{ id: string; pluginId: string; defaultRoles: string[]; member?: boolean }>,
}));
const registration = vi.hoisted(() => ({ open: false }));
vi.mock("../../../../src/lib/settings/general-settings.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../../src/lib/settings/general-settings.js")>();
  return {
    ...actual,
    getGeneralSettings: async (...args: Parameters<typeof actual.getGeneralSettings>) => ({
      ...(await actual.getGeneralSettings(...args)),
      ...(registration.open ? { usersCanRegister: true, defaultRole: "subscriber" } : {}),
    }),
  };
});


const STOREFRONT = "jfk_storefront";
const OTHER_FRONTEND = "jfk_other";
const MANAGEMENT = "jfk_management";
const keyState = vi.hoisted(() => ({
  allowedIps: ["127.0.0.1", "::1", "::ffff:127.0.0.1"] as string[],
  rejection: null as string | null,
  /** The account page set on the frontend keys. */
  accountUrl: "https://shop.example/account" as string | null,
  /** Whether the storefront's key recognises staff (#435). */
  staff: false,
  used: [] as string[],
  audits: [] as Array<{ action: string; detail?: string | null }>,
}));
/** An account with a passkey, when a test turns it on; every passkey check is recorded. */
const passkeyState = { enabled: false, checked: 0 };
vi.mock("../../../../src/lib/auth/webauthn/ceremonies.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../../src/lib/auth/webauthn/ceremonies.js")>();
  return {
    ...actual,
    usablePasskeys: async (...args: Parameters<typeof actual.usablePasskeys>) =>
      passkeyState.enabled
        ? { policy: { mode: "allow", userVerification: "preferred" }, mode: "allow", passkeys: [{ id: "passkey-1" }] }
        : actual.usablePasskeys(...args),
    verifyPasskeyForAccount: async () => {
      passkeyState.checked++;
      return { ok: true };
    },
  };
});
vi.mock("../../../../src/lib/auth/api-keys.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../../src/lib/auth/api-keys.js")>();
  const record = (id: string, frontendShoppers: boolean) => ({
    id,
    name: id === "key-storefront" ? "Storefront" : "Other",
    capabilities: ["content:read"],
    scope: {},
    allowedIps: keyState.allowedIps,
    allowedOrigins: [],
    rateLimitPerMin: null,
    frontendShoppers,
    frontendAccountUrl: frontendShoppers ? keyState.accountUrl : null,
    frontendStaff: frontendShoppers && keyState.staff,
    siteId: "22222222-2222-4222-8222-222222222222",
    revokedAt: null,
  });
  return {
    ...actual,
    verifyApiKey: async (token: string) => {
      const ids: Record<string, [string, boolean]> = {
        [STOREFRONT]: ["key-storefront", true],
        [OTHER_FRONTEND]: ["key-other", true],
        [MANAGEMENT]: ["key-management", false],
      };
      const known = ids[token];
      if (!known) return null;
      return {
        record: record(known[0], known[1]),
        owner: { userId: "owner", siteId: "22222222-2222-4222-8222-222222222222", role: "administrator" },
        rejection: keyState.rejection,
      };
    },
    getApiKey: async (_siteId: string, id: string) => record(id, id !== "key-management"),
    recordApiKeyUse: async (id: string) => void keyState.used.push(id),
  };
});
vi.mock("../../../../src/lib/tenancy/quotas.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../src/lib/tenancy/quotas.js")>()),
  enforceQuota: async () => null,
}));
vi.mock("../../../../src/lib/http/manage-api-settings.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../src/lib/http/manage-api-settings.js")>()),
  getManageApiRateLimit: async () => 1000,
}));
vi.mock("../../../../src/lib/security/audit-log.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../src/lib/security/audit-log.js")>()),
  auditLog: async (entry: { action: string; detail?: string | null }) => void keyState.audits.push({ action: entry.action, detail: entry.detail ?? null }),
}));
const { default: authRoutes } = await import("../../../../src/routes/auth/auth.js");
const { csrfProtection } = await import("../../../../src/middleware/csrf.js");
const { optionalSession, requireSession } = await import("../../../../src/middleware/auth.js");
const { frontendClientAuth, frontendClientRateLimit, frontendClientRefusalLimit } = await import("../../../../src/middleware/frontend-client.js");
const { hashPassword } = await import("../../../../src/lib/auth/password.js");
const { resetRateLimits } = await import("../../../../src/lib/security/rate-limit.js");

let server: Server;
let base: string;

type Call = { status: number; body: Record<string, any>; cookies: string[] };

async function call(method: string, path: string, headers: Record<string, string> = {}, body?: unknown): Promise<Call> {
  const res = await fetch(`${base}${path}`, {
    method,
    redirect: "manual",
    headers: { ...(body !== undefined ? { "Content-Type": "application/json" } : {}), ...headers },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, any>, cookies: res.headers.getSetCookie?.() ?? [] };
}

/** The headers a frontend server sends: its key, and the shopper's token, address and browser when it has them. */
function frontend(token?: string, key = STOREFRONT, extra: Record<string, string> = {}): Record<string, string> {
  return {
    authorization: `Bearer ${key}`,
    "x-justflows-shopper-ip": "203.0.113.9",
    "x-justflows-shopper-agent": "Shopper Browser 1.0",
    ...(token ? { "x-justflows-shopper": token } : {}),
    ...extra,
  };
}

async function signIn(extra: Record<string, unknown> = {}, headers = frontend()): Promise<Call> {
  return call("POST", "/api/auth/login", headers, { email: user.email, password: "correct-horse-battery", ...extra });
}

beforeAll(async () => {
  const app = express();
  app.set("trust proxy", "loopback");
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
  app.use(frontendClientRefusalLimit, frontendClientAuth, frontendClientRateLimit);
  app.use("/api", csrfProtection);
  app.use("/api/auth", authRoutes);
  /** Stand-ins for a shopper route (requireSession) and a guest-friendly one (optionalSession). */
  app.get("/api/probe/me", requireSession, (req, res) => res.json({ userId: req.session!.userId, role: req.session!.role }));
  app.post("/api/probe/basket", optionalSession, (req, res) =>
    res.json({ userId: req.session?.userId ?? null, ip: req.ip, client: req.frontendClient?.name ?? null }),
  );
  app.get("/api/probe/link", async (_req, res) => {
    const { frontendAccountLink, frontendShopperLocale } = await import("../../../../src/lib/auth/frontend-shoppers.js");
    res.json({ link: frontendAccountLink("sign-in"), locale: frontendShopperLocale() });
  });
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => {
  server?.close();
});

beforeEach(async () => {
  resetRateLimits();
  await frontendClientRefusalLimit.resetKey("127.0.0.1");
  passkeyState.enabled = false;
  passkeyState.checked = 0;
  keyState.accountUrl = "https://shop.example/account";
  adminPath.path = "/admin";
  siteState.closed = false;
  keyState.allowedIps = ["127.0.0.1", "::1", "::ffff:127.0.0.1"];
  keyState.rejection = null;
  keyState.staff = false;
  handoffs.clear();
  keyState.used = [];
  keyState.audits = [];
  user = {
    id: "11111111-1111-4111-8111-111111111111",
    site_id: "22222222-2222-4222-8222-222222222222",
    email: "shopper@example.com",
    password_hash: await hashPassword("correct-horse-battery"),
    role: "subscriber",
    token_version: 0,
    totp_secret: null,
    totp_confirmed_at: null,
    totp_recovery_codes: null,
  };
  deviceSessions = [];
  pluginState.capabilities = [];
  registration.open = false;
});

describe("shopper sign-in through a frontend client", () => {
  it("returns a shopper token on a device session, and sets no cookie", async () => {
    const res = await signIn();
    expect(res.status).toBe(200);
    expect(res.body.shopperToken).toMatch(/^jfs_/);
    expect(Date.parse(res.body.expiresAt)).toBeGreaterThan(Date.now() + 13 * 24 * 60 * 60 * 1000);
    expect(res.body.redirectTo).toBeUndefined();
    expect(res.cookies).toEqual([]);
    expect(deviceSessions).toHaveLength(1);
    expect(keyState.audits).toContainEqual({ action: "auth.login", detail: "password via frontend client Storefront" });
  });

  it("acts as that shopper on later calls, without cookies or CSRF", async () => {
    const { body } = await signIn();
    const me = await call("GET", "/api/probe/me", frontend(body.shopperToken));
    expect(me.status).toBe(200);
    expect(me.body).toEqual({ userId: user.id, role: "subscriber" });
    expect(me.cookies).toEqual([]);

    const basket = await call("POST", "/api/probe/basket", frontend(body.shopperToken), {});
    expect(basket.status).toBe(200);
    expect(basket.body).toEqual({ userId: user.id, ip: "203.0.113.9", client: "Storefront" });
  });

  it("answers a wrong password and a staff account exactly alike", async () => {
    const wrong = await signIn({ password: "not-the-password" });
    resetRateLimits();
    user.role = "administrator";
    const staff = await signIn();
    resetRateLimits();
    const staffWithPath = await signIn({ adminPath: "/admin" });
    expect(wrong.status).toBe(401);
    expect(staff.status).toBe(401);
    expect(staff.body).toEqual(wrong.body);
    expect(staffWithPath.body).toEqual(wrong.body);
    expect(deviceSessions).toHaveLength(0);
  });

  it("follows the member sign-in while the site is closed", async () => {
    siteState.closed = true;
    expect((await signIn()).status).toBe(503);
  });
});

describe("member capabilities from plugins (justflows-ce#412)", () => {
  const shopperFeature = { id: "acme.shopper:assistant", pluginId: "acme.shop", defaultRoles: ["subscriber"], member: true };
  const staffFeature = { id: "acme.orders:manage", pluginId: "acme.shop", defaultRoles: ["subscriber"] };

  it("signs in a subscriber whose plugin capability is a member capability", async () => {
    pluginState.capabilities = [shopperFeature];
    const res = await signIn();
    expect(res.status).toBe(200);
    expect(res.body.shopperToken).toMatch(/^jfs_/);
    const me = await call("GET", "/api/probe/me", frontend(res.body.shopperToken));
    expect(me.body).toEqual({ userId: user.id, role: "subscriber" });
  });

  it("still treats a plugin capability without the flag as staff", async () => {
    pluginState.capabilities = [staffFeature];
    const res = await signIn();
    expect(res.status).toBe(401);
    expect(deviceSessions).toHaveLength(0);
  });

  /** Registers a new shopper through the frontend client with a fresh form token. */
  async function register(): Promise<Call> {
    const { createRegistrationFormToken } = await import("../../../../src/lib/auth/registration-guard.js");
    return call("POST", "/api/auth/register", frontend(), {
      email: "new-shopper@example.com",
      username: "newshopper",
      password: "correct-horse-battery",
      formToken: createRegistrationFormToken(),
    });
  }

  it("registers a shopper when the default role holds only member capabilities", async () => {
    registration.open = true;
    pluginState.capabilities = [shopperFeature];
    const res = await register();
    expect(res.status).toBe(201);
    expect(res.body.shopperToken).toMatch(/^jfs_/);
    expect(res.cookies).toEqual([]);
    /** No name given: none stored, rather than the username the frontend made up (#417). */
    expect(insertedUsers.at(-1)?.[4]).toBe("");
  });

  it("keeps registration closed to a frontend client when the default role holds a staff capability", async () => {
    registration.open = true;
    pluginState.capabilities = [staffFeature];
    const res = await register();
    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: "Registration is closed" });
  });
});

describe("what a shopper token can never do", () => {
  it("works only with the key that signed the shopper in", async () => {
    const { body } = await signIn();
    const other = await call("GET", "/api/probe/me", frontend(body.shopperToken, OTHER_FRONTEND));
    expect(other.status).toBe(401);
    expect(other.body.code).toBe("shopper_token_invalid");
    const bare = await call("GET", "/api/probe/me", { "x-justflows-shopper": body.shopperToken });
    expect(bare.status).toBe(401);
  });

  it("is refused as a session cookie", async () => {
    const { body } = await signIn();
    const cookie = `jf_session=${encodeURIComponent(String(body.shopperToken).slice(4))}`;
    expect((await call("GET", "/api/probe/me", { cookie })).status).toBe(401);
  });

  it("stops working once the account becomes staff", async () => {
    const { body } = await signIn();
    user.role = "administrator";
    expect((await call("GET", "/api/probe/me", frontend(body.shopperToken))).status).toBe(401);
  });

  it("gives each shopper only their own identity", async () => {
    const first = await signIn();
    const firstId = user.id;
    user = { ...user, id: "33333333-3333-4333-8333-333333333333", email: "second@example.com" };
    resetRateLimits();
    const second = await signIn();
    expect((await call("GET", "/api/probe/me", frontend(second.body.shopperToken))).body.userId).toBe(user.id);
    /** The first token names the first account, which this harness no longer holds, so it resolves to nobody. */
    const stale = await call("GET", "/api/probe/me", frontend(first.body.shopperToken));
    expect(stale.status).toBe(401);
    expect(stale.body.userId).not.toBe(user.id);
    expect(firstId).not.toBe(user.id);
  });

  it("ends with sign-out, which revokes only that device session", async () => {
    const { body } = await signIn();
    const out = await call("POST", "/api/auth/logout", frontend(body.shopperToken), {});
    expect(out.status).toBe(200);
    expect(out.cookies).toEqual([]);
    expect(deviceSessions[0]?.revoked_at).toBeTruthy();
    expect((await call("GET", "/api/probe/me", frontend(body.shopperToken))).status).toBe(401);
  });
});

describe("guests and the frontend client key", () => {
  it("lets a guest through as anonymous, with the shopper's address", async () => {
    const basket = await call("POST", "/api/probe/basket", frontend(), {});
    expect(basket.status).toBe(200);
    expect(basket.body).toEqual({ userId: null, ip: "203.0.113.9", client: "Storefront" });
    expect(keyState.used).toEqual(["key-storefront"]);
  });

  it("ignores a cookie session sent along with the key", async () => {
    const res = await call("GET", "/api/probe/me", frontend(undefined, STOREFRONT, { cookie: "jf_session=anything" }));
    expect(res.status).toBe(401);
  });

  it("refuses the key from an address it does not allow, from a browser, or once revoked", async () => {
    keyState.allowedIps = ["10.0.0.5"];
    expect((await call("POST", "/api/probe/basket", frontend(), {})).status).toBe(401);
    keyState.allowedIps = ["127.0.0.1", "::1", "::ffff:127.0.0.1"];
    expect((await call("POST", "/api/probe/basket", frontend(undefined, STOREFRONT, { origin: "https://shop.example" }), {})).status).toBe(401);
    keyState.rejection = "revoked";
    expect((await call("POST", "/api/probe/basket", frontend(), {})).status).toBe(401);
    expect(keyState.audits.filter((entry) => entry.action === "apikey.auth_failed")).toHaveLength(3);
  });

  it("points email links at the key's account page for the rest of the request, and only then", async () => {
    expect((await call("GET", "/api/probe/link", frontend())).body.link).toBe("https://shop.example/account?action=sign-in");
    expect((await call("GET", "/api/probe/link")).body.link).toBeNull();
    expect((await call("GET", "/api/probe/link", { authorization: `Bearer ${MANAGEMENT}` })).body.link).toBeNull();
  });

  it("carries the shopper's language for the rest of the request and on its links (#417)", async () => {
    const english = await call("GET", "/api/probe/link", frontend(undefined, STOREFRONT, { "x-justflows-shopper-locale": "en-nl" }));
    expect(english.body).toEqual({ link: "https://shop.example/account?action=sign-in&locale=en-NL", locale: "en-NL" });
    const junk = await call("GET", "/api/probe/link", frontend(undefined, STOREFRONT, { "x-justflows-shopper-locale": "en-NL\"><x" }));
    expect(junk.body).toEqual({ link: "https://shop.example/account?action=sign-in", locale: null });
    expect((await call("GET", "/api/probe/link", { "x-justflows-shopper-locale": "en-NL" })).body).toEqual({ link: null, locale: null });
    expect((await call("GET", "/api/probe/link", { authorization: `Bearer ${MANAGEMENT}`, "x-justflows-shopper-locale": "en-NL" })).body.locale).toBeNull();
  });

  it("leaves a management key to the routes' own checks", async () => {
    const res = await call("POST", "/api/probe/basket", { authorization: `Bearer ${MANAGEMENT}` }, {});
    expect(res.status).toBe(200);
    expect(res.body.client).toBeNull();
  });

  it("does not let a forwarded address be anything but an IP address", async () => {
    const res = await call("POST", "/api/probe/basket", frontend(undefined, STOREFRONT, { "x-justflows-shopper-ip": "not-an-ip" }), {});
    expect(res.body.ip).not.toBe("not-an-ip");
  });
});

describe("second factors through a frontend client", () => {
  it("never checks a passkey answer for a key without an account page (#438)", async () => {
    keyState.accountUrl = null;
    passkeyState.enabled = true;
    const passkey = {
      ceremonyId: "a".repeat(64),
      credential: { id: "passkey-1", rawId: "passkey-1", type: "public-key", response: { clientDataJSON: "e30" } },
    };
    const res = await signIn({ passkey });
    expect(res.status).toBe(401);
    expect(res.body.totpRequired).toBe(true);
    expect(res.body.passkeyRequired).toBeUndefined();
    expect(res.body.shopperToken).toBeUndefined();
    expect(passkeyState.checked).toBe(0);
  });
});

describe("refused frontend client requests", () => {
  it("stops an address after 60 refusals a minute, before the key is looked up", async () => {
    keyState.rejection = "revoked";
    for (let attempt = 0; attempt < 60; attempt++) {
      expect((await call("POST", "/api/probe/basket", frontend(), {})).status).toBe(401);
    }
    keyState.rejection = null;
    keyState.audits = [];
    const blocked = await call("POST", "/api/probe/basket", frontend(), {});
    expect(blocked.status).toBe(429);
    expect(keyState.audits).toEqual([]);
  });

  it("counts a refused shopper token, but never an accepted request", async () => {
    for (let attempt = 0; attempt < 70; attempt++) {
      expect((await call("POST", "/api/probe/basket", frontend(), {})).status).toBe(200);
    }
    for (let attempt = 0; attempt < 60; attempt++) {
      expect((await call("GET", "/api/probe/me", frontend("jfs_not-a-token"))).status).toBe(401);
    }
    expect((await call("POST", "/api/probe/basket", frontend(), {})).status).toBe(429);
  });

  it("treats an empty shopper header as a guest", async () => {
    const basket = await call("POST", "/api/probe/basket", frontend(undefined, STOREFRONT, { "x-justflows-shopper": " " }), {});
    expect(basket.status).toBe(200);
    expect(basket.body.userId).toBeNull();
  });

  it("leaves requests without a key alone", async () => {
    for (let attempt = 0; attempt < 70; attempt++) {
      expect((await call("GET", "/api/probe/me")).status).toBe(401);
    }
  });
});

describe("the auth OpenAPI document", () => {
  it("is served without a key, with the frontend client scheme", async () => {
    const res = await call("GET", "/api/auth/openapi.json");
    expect(res.status).toBe(200);
    expect(res.body.servers).toEqual([{ url: "/api/auth" }]);
    expect(res.body.components.securitySchemes.frontendClient).toMatchObject({ type: "http", scheme: "bearer" });
  });
});

describe("renewing a shopper's session (#436)", () => {
  const renew = (token?: string, key = STOREFRONT) => call("POST", "/api/auth/frontend/renew", frontend(token, key), {});
  const me = (token: string) => call("GET", "/api/probe/me", frontend(token));

  it("answers with a new token on the same session, which then lasts longer", async () => {
    const { body } = await signIn();
    deviceSessions[0]!.expires_at = new Date(Date.now() + 60_000).toISOString().replace("T", " ").replace(/\.\d+Z$/, "");
    const renewed = await renew(body.shopperToken);
    expect(renewed.status).toBe(200);
    expect(renewed.cookies).toEqual([]);
    expect(renewed.body).toMatchObject({ ok: true, role: "subscriber" });
    expect(renewed.body.shopperToken).toMatch(/^jfs_/);
    expect(renewed.body.shopperToken).not.toBe(body.shopperToken);
    expect(deviceSessions).toHaveLength(1);
    expect(deviceSessions[0]!.expires_at.replace(" ", "T")).toBe(renewed.body.expiresAt.slice(0, 19));
    /** A page still loading with the old token is not signed out. */
    for (const token of [body.shopperToken, renewed.body.shopperToken]) expect((await me(token)).body.userId).toBe(user.id);
  });

  it("ends with the session: signed out, or the password changed", async () => {
    const renewed = (await renew((await signIn()).body.shopperToken)).body.shopperToken;
    await call("POST", "/api/auth/logout", frontend(renewed), {});
    expect((await me(renewed)).status).toBe(401);
    expect((await renew(renewed)).status).toBe(401);
    const other = (await renew((await signIn()).body.shopperToken)).body.shopperToken;
    user.token_version += 1;
    expect((await renew(other)).status).toBe(401);
  });

  it("refuses a guest, another key, an account that became staff, and a session cookie", async () => {
    const { body } = await signIn();
    expect((await renew()).status).toBe(401);
    expect((await renew(body.shopperToken, OTHER_FRONTEND)).body.code).toBe("shopper_token_invalid");
    user.role = "administrator";
    expect((await renew(body.shopperToken)).status).toBe(401);
    expect((await call("POST", "/api/auth/frontend/renew", {}, {})).status).toBeGreaterThanOrEqual(401);
  });
});

describe("recognising someone who is already signed in (#435)", () => {
  const VERIFIER = "v".repeat(43);
  const challenge = createHash("sha256").update(VERIFIER).digest("base64url");
  const RETURN = "https://shop.example/api/session/callback?market=nl";

  /** Sign in on the site itself, as a browser does, and return its session cookie. */
  async function siteCookie(adminPathSent?: string): Promise<string> {
    const csrf = (await call("GET", "/api/auth/csrf")).cookies.find((item) => item.startsWith("jf_csrf="))!.split(";")[0]!;
    const res = await fetch(`${base}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json", cookie: csrf, "x-csrf-token": csrf.slice("jf_csrf=".length) },
      body: JSON.stringify({ email: user.email, password: "correct-horse-battery", ...(adminPathSent ? { adminPath: adminPathSent } : {}) }),
    });
    const cookie = res.headers.getSetCookie().find((item) => item.startsWith("jf_session="));
    expect(cookie).toBeTruthy();
    return cookie!.split(";")[0]!;
  }

  async function start(returnUrl = RETURN, key = STOREFRONT): Promise<Call> {
    return call("POST", "/api/auth/frontend/handoff", frontend(undefined, key), { returnUrl, codeChallenge: challenge });
  }

  /** Where the browser lands after following the handoff address with these cookies. */
  async function follow(url: string, cookie?: string): Promise<{ status: number; target: URL | null; cache: string | null }> {
    const { pathname, search } = new URL(url);
    const res = await fetch(`${base}${pathname}${search}`, { redirect: "manual", headers: cookie ? { cookie } : {} });
    const location = res.headers.get("location");
    return { status: res.status, target: location ? new URL(location) : null, cache: res.headers.get("cache-control") };
  }

  function swap(code: string | null, key = STOREFRONT, codeVerifier = VERIFIER): Promise<Call> {
    return call("POST", "/api/auth/frontend/token", frontend(undefined, key), { code, codeVerifier });
  }

  /** The code for a signed-in browser. */
  async function codeFor(cookie: string): Promise<string> {
    const { target } = await follow(String((await start()).body.url), cookie);
    return target!.searchParams.get("code")!;
  }

  async function staffToken(): Promise<{ cookie: string; token: string; body: Record<string, any> }> {
    user.role = "administrator";
    keyState.staff = true;
    const cookie = await siteCookie("/admin");
    const { status, body } = await swap(await codeFor(cookie));
    expect(status).toBe(200);
    return { cookie, token: body.shopperToken, body };
  }

  it("gives the frontend a token on the same session", async () => {
    const cookie = await siteCookie();
    const { status, target, cache } = await follow(String((await start()).body.url), cookie);
    expect(status).toBe(303);
    expect(cache).toContain("no-store");
    expect(target!.origin + target!.pathname).toBe("https://shop.example/api/session/callback");
    expect(target!.searchParams.get("market")).toBe("nl");
    const token = await swap(target!.searchParams.get("code"));
    expect(token.body).toMatchObject({ ok: true, staff: false, role: "subscriber" });
    expect(deviceSessions).toHaveLength(1);
    expect((await call("GET", "/api/probe/me", frontend(token.body.shopperToken))).body.userId).toBe(user.id);
  });

  it("ends on both sides, whichever signs out", async () => {
    const first = await staffToken();
    await call("POST", "/api/auth/logout", frontend(first.token), {});
    expect((await call("GET", "/api/probe/me", { cookie: first.cookie })).status).toBe(401);
    const second = await staffToken();
    deviceSessions.at(-1)!.revoked_at = "2026-01-01 00:00:00";
    expect((await call("GET", "/api/auth/me", frontend(second.token))).status).toBe(401);
  });

  it("answers login_required without a session, and alike for staff the key does not allow", async () => {
    const guest = await follow(String((await start()).body.url));
    expect(guest.target!.searchParams.get("error")).toBe("login_required");
    expect(guest.target!.searchParams.get("code")).toBeNull();
    user.role = "administrator";
    const staff = await follow(String((await start()).body.url), await siteCookie("/admin"));
    expect(staff.target!.toString()).toBe(guest.target!.toString());
    expect(staff.target!.toString()).not.toContain("admin");
  });

  it("tells the frontend who staff are and what they may do", async () => {
    const { token, body } = await staffToken();
    expect(body).toMatchObject({ staff: true, role: "administrator" });
    const me = await call("GET", "/api/auth/me?x=1", frontend(token));
    expect(me.status).toBe(200);
    expect(me.body.role).toBe("administrator");
    expect(me.body.capabilities).toContain("content:update");
  });

  it("never lets a staff token act: every other route sees a guest", async () => {
    const { token } = await staffToken();
    expect((await call("GET", "/api/probe/me", frontend(token))).status).toBe(401);
    expect((await call("POST", "/api/probe/basket", frontend(token), {})).body.userId).toBeNull();
    expect((await call("GET", "/api/auth/sessions", frontend(token))).status).toBe(401);
    expect((await call("POST", "/api/auth/password", frontend(token), { currentPassword: "correct-horse-battery", newPassword: "another-horse-battery" })).status).toBe(401);
    expect((await call("GET", "/api/auth/me/", frontend(token))).status).toBe(401);
  });

  it("does not renew a staff token (#436)", async () => {
    const { token } = await staffToken();
    const before = deviceSessions[0]!.expires_at;
    expect((await call("POST", "/api/auth/frontend/renew", frontend(token), {})).status).toBe(401);
    expect(deviceSessions[0]!.expires_at).toBe(before);
  });

  it("stops recognising staff as soon as the key's setting is off", async () => {
    const { token, cookie } = await staffToken();
    const code = await codeFor(cookie);
    keyState.staff = false;
    expect((await call("GET", "/api/auth/me", frontend(token))).body.code).toBe("shopper_token_invalid");
    expect((await swap(code)).body.code).toBe("handoff_invalid");
  });

  it("uses a request and a code once", async () => {
    const cookie = await siteCookie();
    const { body } = await start();
    const { target } = await follow(String(body.url), cookie);
    expect((await follow(String(body.url), cookie)).status).toBe(400);
    const code = target!.searchParams.get("code");
    expect((await swap(code)).status).toBe(200);
    expect((await swap(code)).status).toBe(400);
  });

  it("refuses a code with another key, another verifier, or after it expired", async () => {
    const cookie = await siteCookie();
    expect((await swap(await codeFor(cookie), OTHER_FRONTEND)).status).toBe(400);
    expect((await swap(await codeFor(cookie), STOREFRONT, "w".repeat(43))).status).toBe(400);
    const late = await codeFor(cookie);
    for (const row of handoffs.values()) row.expires_at = "2020-01-01 00:00:00";
    expect((await swap(late)).status).toBe(400);
  });

  it("only returns to the origin of the key's account page", async () => {
    for (const bad of ["https://evil.example/x", "http://shop.example/x", "https://shop.example.evil.example/", "https://a:b@shop.example/", "//shop.example/x", "https://shop.example/#x"]) {
      expect((await start(bad)).status, bad).toBe(400);
    }
  });

  it("needs a frontend client key to start and to swap", async () => {
    expect((await call("POST", "/api/auth/frontend/handoff", frontend(undefined, MANAGEMENT), { returnUrl: RETURN, codeChallenge: challenge })).status).toBe(401);
    expect((await call("POST", "/api/auth/frontend/token", frontend(undefined, MANAGEMENT), { code: "c".repeat(43), codeVerifier: VERIFIER })).status).toBe(401);
  });

  it("keeps the age of the session, so the token never outlives it", async () => {
    const { token, cookie } = await staffToken();
    const payload = (value: string) => JSON.parse(Buffer.from(value.split(".")[0]!, "base64url").toString()) as { iat: number; sid: string };
    const fromCookie = payload(decodeURIComponent(cookie.slice("jf_session=".length)));
    const fromToken = payload(token.slice(4));
    expect(fromToken).toMatchObject({ iat: fromCookie.iat, sid: fromCookie.sid });
  });
});
