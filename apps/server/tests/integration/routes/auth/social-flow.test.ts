// SPDX-License-Identifier: MIT

import express from "express";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Social sign-in for members (#175) through the real routes and CSRF guard.
 * The provider round trip (PKCE, state, nonce, ID token) is the staff OIDC
 * flow, covered by oidc-flow.test.ts; here `finishFlow` answers with an
 * identity, and the member rules are checked: a linked subject signs in, an
 * email never links an existing account, a first sign-in creates a member
 * only when allowed, staff are refused, second factors are asked for, and the
 * account page links a provider.
 */
process.env.APP_SECRET ||= "social-flow-secret-of-at-least-thirty-two-chars";

type Account = { id: string; siteId: string; homeSiteId: string; email: string; role: string; token_version: number };

const state = vi.hoisted(() => ({
  base: "",
  social: null as unknown,
  identities: [] as Array<{ id: string; site_id: string; user_id: string; provider_id: string; subject: string; email: string | null }>,
  users: [] as Array<{ id: string; site_id: string; email: string; username: string; role: string; display_name: string | null }>,
  signIns: [] as Array<{ userId: string; method: string }>,
  audits: [] as string[],
  identity: { subject: "g-1", email: "ada@example.com" as string | null, emailVerified: true, name: "Ada" },
  factors: { totp: false, passkeys: 0 },
  staffRoles: ["administrator"],
  defaultRoleCaps: ["content:read"],
  /** Capabilities active plugins register, marked `member` or not (justflows-ce#412). */
  pluginCaps: [] as Array<{ id: string; pluginId: string; defaultRoles: string[]; member?: boolean }>,
  session: null as { userId: string } | null,
  started: [] as Array<{ redirectUri: string; staff: boolean }>,
}));

vi.mock("../../../../src/lib/settings/site-settings.js", () => ({
  getSiteId: async () => "site-1",
  getSiteSetting: async (_siteId: string, key: string) => (key === "members.socialLogin" ? state.social : null),
  setSiteSetting: async () => undefined,
}));
vi.mock("../../../../src/lib/admin/admin-path.js", () => ({ getAdminPathConfig: async () => ({ path: "/admin" }) }));
vi.mock("../../../../src/lib/auth/auth-surface.js", () => ({
  knowsAdminPath: () => false,
  postAuthRedirect: async () => "/account",
  isStaffAccount: async (role: string) => state.staffRoles.includes(role),
}));
vi.mock("../../../../src/lib/ai/ai-settings.js", () => ({ publicOrigin: () => state.base }));
vi.mock("../../../../src/lib/auth/sign-in.js", () => ({
  finishSignIn: async (_req: unknown, res: express.Response, account: { id: string }, method: string) => {
    state.signIns.push({ userId: account.id, method });
    res.cookie("jf_session", "signed-in");
    return true;
  },
}));
vi.mock("../../../../src/lib/security/audit-log.js", () => ({
  auditContext: () => ({}),
  auditLog: (entry: { action: string; detail?: string }) => state.audits.push(`${entry.action}:${entry.detail ?? ""}`),
  auditFromRequest: (_req: unknown, action: string) => state.audits.push(action),
}));
vi.mock("../../../../src/lib/auth/session.js", () => ({
  getSession: () => state.session,
  /** With a session the CSRF token is bound to it; here it is the test's fixed token. */
  csrfTokenFor: () => "social-test-csrf-token",
  syncCsrfCookie: () => undefined,
}));
vi.mock("../../../../src/middleware/auth.js", () => ({
  requireSession: (req: express.Request & { session?: unknown }, res: express.Response, next: express.NextFunction) => {
    if (!state.session) { res.status(401).json({ error: "Unauthorized" }); return; }
    (req as unknown as { session: unknown }).session = state.session;
    next();
  },
}));
vi.mock("../../../../src/middleware/closed-to-members.js", () => ({ closedToMembers: (_req: unknown, _res: unknown, next: () => void) => next() }));
vi.mock("../../../../src/lib/tenancy/access.js", () => ({
  findLoginAccount: async (siteId: string, email: string): Promise<Account | null> => {
    /** As the real lookup: a guest account has no sign-in. */
    const user = state.users.find((row) => row.site_id === siteId && row.email === email && row.role !== "guest");
    return user ? { id: user.id, siteId, homeSiteId: siteId, email: user.email, role: user.role, token_version: 0 } : null;
  },
}));
vi.mock("../../../../src/lib/auth/mfa-policy.js", () => ({ secondFactorsOf: async () => state.factors }));
vi.mock("../../../../src/lib/settings/general-settings.js", () => ({ getGeneralSettings: async () => ({ defaultRole: "subscriber" }) }));
vi.mock("../../../../src/lib/auth/access-policy.js", async (importOriginal) => ({
  getEffectiveAccess: async () => ({ capabilities: state.defaultRoleCaps }),
  holdsStaffCapability: (await importOriginal<typeof import("../../../../src/lib/auth/access-policy.js")>()).holdsStaffCapability,
}));
vi.mock("../../../../src/lib/tenancy/quotas.js", () => ({ enforceQuota: async () => null }));
vi.mock("../../../../src/lib/auth/password.js", () => ({ hashPassword: async () => "hash" }));
vi.mock("../../../../src/lib/plugins/plugin-runtime.js", () => ({
  getRuntimeHooks: () => ({ dispatchAction: async () => undefined }),
  getPluginLoader: () =>
    state.pluginCaps.length
      ? { roleRegistry: { get: () => undefined, all: () => [] }, capabilityRegistry: { all: () => state.pluginCaps } }
      : undefined,
}));
vi.mock("../../../../src/lib/email/mail.js", () => ({ notifyAdmin: async () => undefined }));
vi.mock("../../../../src/lib/auth/totp-db.js", () => ({
  getTotpState: async () => ({ enabled: true, secret: "secret" }),
  claimTotpStep: async () => true,
  consumeRecoveryCode: async () => false,
}));
vi.mock("../../../../src/lib/auth/totp.js", () => ({ acceptedTotpStep: (_secret: string, code: string) => (code === "123456" ? 1 : null) }));
vi.mock("../../../../src/lib/auth/webauthn/ceremonies.js", async () => {
  const { z } = await import("zod");
  return {
    PasskeyAnswerSchema: z.object({}).passthrough(),
    requestOptions: async () => ({}),
    usablePasskeys: async () => ({ passkeys: [], mode: "allow", policy: {} }),
    verifyPasskeyForAccount: async () => ({ ok: false }),
  };
});
vi.mock("../../../../src/lib/auth/oidc.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../../../src/lib/auth/oidc.js")>();
  return {
    ...real,
    startFlow: async (provider: { id: string }, siteId: string, redirectUri: string, staff: boolean) => {
      state.started.push({ redirectUri, staff });
      return { url: `https://idp.example/authorize?client=${provider.id}`, state: { p: provider.id, s: siteId, v: "v", st: "st", n: "n", staff, exp: Date.now() + 600_000 } };
    },
    finishFlow: async () => ({ ...state.identity }),
  };
});
vi.mock("../../../../src/lib/database/db.js", () => ({
  getDb: async () => ({
    query: async (sql: string, params: unknown[]) => {
      if (sql.includes("FROM user_identities ui JOIN users")) {
        return state.identities.filter((row) => row.provider_id === params[0] && row.subject === params[1])
          .map((row) => ({ user_id: row.user_id, email: state.users.find((user) => user.id === row.user_id)!.email }));
      }
      if (sql.startsWith("SELECT user_id FROM user_identities")) {
        return state.identities.filter((row) => row.site_id === params[0] && row.provider_id === params[1] && row.subject === params[2]).map((row) => ({ user_id: row.user_id }));
      }
      if (sql.startsWith("SELECT id FROM user_identities WHERE site_id = ? AND user_id = ? AND provider_id = ?")) {
        return state.identities.filter((row) => row.site_id === params[0] && row.user_id === params[1] && row.provider_id === params[2]);
      }
      if (sql.startsWith("SELECT id, provider_id, email, created_at")) {
        return state.identities.filter((row) => row.user_id === params[0]).map((row) => ({ ...row, created_at: "2026-12-22 10:00:00", last_used_at: null }));
      }
      if (sql.startsWith("SELECT id, site_id, email FROM users WHERE id = ?")) return state.users.filter((user) => user.id === params[0]);
      if (sql.startsWith("SELECT id, display_name FROM users WHERE site_id = ? AND email = ? AND role = ?")) {
        return state.users.filter((user) => user.site_id === params[0] && user.email === params[1] && user.role === params[2]);
      }
      if (sql.startsWith("SELECT id FROM users WHERE site_id = ? AND username = ?")) return state.users.filter((user) => user.username === params[1]);
      if (sql.startsWith("SELECT email, role, token_version FROM users WHERE id = ?")) {
        return state.users.filter((user) => user.id === params[0]).map((user) => ({ email: user.email, role: user.role, token_version: 0 }));
      }
      return [];
    },
    run: async (sql: string, params: unknown[]) => {
      if (sql.startsWith("INSERT INTO user_identities")) {
        state.identities.push({ id: String(params[0]), site_id: String(params[1]), user_id: String(params[2]), provider_id: String(params[3]), subject: String(params[4]), email: params[5] as string | null });
      } else if (sql.startsWith("INSERT INTO users")) {
        state.users.push({ id: String(params[0]), site_id: String(params[1]), email: String(params[2]), username: String(params[3]), display_name: String(params[4]), role: String(params[6]) });
      } else if (sql.startsWith("UPDATE users SET role")) {
        const user = state.users.find((row) => row.id === params[3]);
        if (user) { user.role = String(params[0]); user.display_name = String(params[1]); }
      }
    },
    execute: async () => 0,
  }),
}));

const { encryptSecret } = await import("../../../../src/lib/security/secret-box.js");
const { openFlow } = await import("../../../../src/lib/auth/oidc.js");
const { default: oidcRoutes, identityRoutes } = await import("../../../../src/routes/auth/oidc.js");
const { safeReturn, withOutcome } = await import("../../../../src/routes/auth/social.js");
const { csrfProtection } = await import("../../../../src/middleware/csrf.js");

const CSRF = "social-test-csrf-token";
const csrfHeaders = { "content-type": "application/json", "x-csrf-token": CSRF, cookie: `jf_csrf=${CSRF}` };
const COOKIE_NAMES = ["jf_csrf", "jf_session", "jf_social", "jf_oidc_pending"] as const;

let app: Server;

beforeAll(async () => {
  const site = express();
  site.use(express.json());
  site.use(express.urlencoded({ extended: true }));
  site.use((req, _res, next) => {
    const sent = new Map<string, string>();
    for (const part of String(req.headers.cookie ?? "").split(";")) {
      const at = part.indexOf("=");
      if (at > 0) sent.set(part.slice(0, at).trim(), decodeURIComponent(part.slice(at + 1).trim()));
    }
    const cookies: Record<string, string> = {};
    for (const name of COOKIE_NAMES) {
      const value = sent.get(name);
      if (value !== undefined) cookies[name] = value;
    }
    (req as unknown as { cookies: Record<string, string> }).cookies = cookies;
    next();
  });
  site.use("/api", csrfProtection);
  site.use("/api/auth/oidc", oidcRoutes);
  site.use("/api/auth/identities", identityRoutes);
  app = site.listen(0);
  await new Promise((resolve) => app.once("listening", resolve));
  state.base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise((resolve) => app.close(() => resolve(null)));
});

beforeEach(() => {
  state.social = {
    createAccounts: true,
    providers: [{ kind: "google", enabled: true, clientId: "client.apps", clientSecretCipher: encryptSecret("shh"), teamId: "", keyId: "", privateKeyCipher: "" }],
  };
  state.identities = [];
  state.users = [{ id: "user-ada", site_id: "site-1", email: "ada@example.com", username: "ada", role: "subscriber", display_name: "Ada" }];
  state.signIns = [];
  state.audits = [];
  state.identity = { subject: "g-1", email: "ada@example.com", emailVerified: true, name: "Ada" };
  state.factors = { totp: false, passkeys: 0 };
  state.defaultRoleCaps = ["content:read"];
  state.pluginCaps = [];
  state.session = null;
  state.started = [];
});

const cookieOf = (res: Response, name: string) =>
  res.headers.getSetCookie().find((cookie) => cookie.startsWith(`${name}=`) && !cookie.startsWith(`${name}=;`));

/** Start a sign-in (or a link), then come back from the provider like a browser. */
async function flow(body: Record<string, unknown> = {}, method: "GET" | "POST" = "GET") {
  const start = await fetch(`${state.base}/api/auth/oidc/social/google/start`, { method: "POST", headers: csrfHeaders, body: JSON.stringify(body) });
  expect(start.status).toBe(200);
  const cookie = cookieOf(start, "jf_social")!.split(";")[0]!;
  const callback = `${state.base}/api/auth/oidc/social/google/callback`;
  return method === "GET"
    ? fetch(`${callback}?code=c&state=st`, { redirect: "manual", headers: { cookie } })
    /** No CSRF header: Apple posts the answer from its own site. */
    : fetch(callback, { method: "POST", redirect: "manual", headers: { cookie, "content-type": "application/x-www-form-urlencoded" }, body: "code=c&state=st" });
}

describe("social sign-in: start", () => {
  it("lists ready providers and starts a member flow with the callback as redirect URI", async () => {
    expect(await (await fetch(`${state.base}/api/auth/oidc/social/providers`)).json()).toEqual({ providers: [{ id: "google", name: "Google" }] });
    const res = await fetch(`${state.base}/api/auth/oidc/social/google/start`, { method: "POST", headers: csrfHeaders, body: "{}" });
    expect(await res.json()).toEqual({ url: "https://idp.example/authorize?client=google" });
    expect(state.started).toEqual([{ redirectUri: `${state.base}/api/auth/oidc/social/google/callback`, staff: false }]);
    expect(cookieOf(res, "jf_social")).toMatch(/Path=\/api\/auth\/oidc\/social/);
  });

  it("refuses a provider that is off, unknown, or a start without the CSRF header", async () => {
    expect((await fetch(`${state.base}/api/auth/oidc/social/apple/start`, { method: "POST", headers: csrfHeaders, body: "{}" })).status).toBe(404);
    expect((await fetch(`${state.base}/api/auth/oidc/social/corp/start`, { method: "POST", headers: csrfHeaders, body: "{}" })).status).toBe(404);
    expect((await fetch(`${state.base}/api/auth/oidc/social/google/start`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status).toBe(403);
  });

  it("needs a session to link", async () => {
    const res = await fetch(`${state.base}/api/auth/oidc/social/google/start`, { method: "POST", headers: csrfHeaders, body: JSON.stringify({ intent: "link" }) });
    expect(res.status).toBe(401);
  });
});

describe("social sign-in: callback", () => {
  it("signs in the account a subject is linked to, even when the provider reports another email", async () => {
    state.identities.push({ id: "i-1", site_id: "site-1", user_id: "user-ada", provider_id: "social:google", subject: "g-1", email: "ada@example.com" });
    state.identity.email = "ada@other.example";
    const res = await flow({ returnTo: "/shop/basket" });
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/shop/basket");
    expect(state.signIns).toEqual([{ userId: "user-ada", method: "oidc:social:google" }]);
  });

  it("never links an existing account by email", async () => {
    const res = await flow();
    expect(res.headers.get("location")).toBe("/login?social=exists");
    expect(state.signIns).toEqual([]);
    expect(state.identities).toEqual([]);
  });

  it("creates a member on first sign-in and links the subject", async () => {
    state.identity = { subject: "g-2", email: "grace@example.com", emailVerified: true, name: "Grace Hopper" };
    const res = await flow();
    expect(res.headers.get("location")).toBe("/account");
    const created = state.users.find((user) => user.email === "grace@example.com")!;
    expect(created).toMatchObject({ username: "grace", role: "subscriber", display_name: "Grace Hopper" });
    expect(state.identities).toEqual([expect.objectContaining({ user_id: created.id, provider_id: "social:google", subject: "g-2" })]);
    expect(state.signIns).toEqual([{ userId: created.id, method: "oidc:social:google" }]);
  });

  /** Calls the account step directly: every full flow counts against the route's 30-per-15-minutes limit. */
  it("creates a member when the default role holds only a plugin member capability", async () => {
    const { memberAccountFor } = await import("../../../../src/routes/auth/social.js");
    state.defaultRoleCaps = ["content:read", "acme.shopper:assistant"];
    state.pluginCaps = [{ id: "acme.shopper:assistant", pluginId: "acme.shop", defaultRoles: ["subscriber"], member: true }];
    expect(await memberAccountFor("site-1", true, "lin@example.com", "Lin")).toMatchObject({ guest: false });
    expect(state.users.find((user) => user.email === "lin@example.com")).toMatchObject({ role: "subscriber" });
    state.pluginCaps = [{ id: "acme.shopper:assistant", pluginId: "acme.shop", defaultRoles: ["subscriber"] }];
    expect(await memberAccountFor("site-1", true, "max@example.com", "Max")).toMatchObject({ refused: "noaccount" });
  });

  it("claims a guest account with the verified email", async () => {
    state.users.push({ id: "user-guest", site_id: "site-1", email: "guest@example.com", username: "guest-1", role: "guest", display_name: null });
    state.identity = { subject: "g-3", email: "guest@example.com", emailVerified: true, name: "Gus" };
    const res = await flow();
    expect(res.headers.get("location")).toBe("/account");
    expect(state.users.find((user) => user.id === "user-guest")).toMatchObject({ role: "subscriber", display_name: "Gus" });
    expect(state.signIns).toEqual([{ userId: "user-guest", method: "oidc:social:google" }]);
  });

  it("refuses when creation is off, the default role is staff, or the email is unverified", async () => {
    state.identity = { subject: "g-2", email: "grace@example.com", emailVerified: true, name: "" };
    (state.social as { createAccounts: boolean }).createAccounts = false;
    expect((await flow()).headers.get("location")).toBe("/login?social=noaccount");
    (state.social as { createAccounts: boolean }).createAccounts = true;
    state.defaultRoleCaps = ["content:read", "content:write"];
    expect((await flow()).headers.get("location")).toBe("/login?social=noaccount");
    state.defaultRoleCaps = ["content:read"];
    state.identity.emailVerified = false;
    expect((await flow()).headers.get("location")).toBe("/login?social=error");
    expect(state.users).toHaveLength(1);
    expect(state.signIns).toEqual([]);
  });

  it("never signs in a staff account", async () => {
    state.users[0]!.role = "administrator";
    state.identities.push({ id: "i-1", site_id: "site-1", user_id: "user-ada", provider_id: "social:google", subject: "g-1", email: "ada@example.com" });
    expect((await flow()).headers.get("location")).toBe("/login?social=error");
    expect(state.signIns).toEqual([]);
    expect(state.audits.some((entry) => entry.includes("staff sign-in"))).toBe(true);
  });

  it("asks for the account's second factor, then finishes and returns to where the member was", async () => {
    state.identities.push({ id: "i-1", site_id: "site-1", user_id: "user-ada", provider_id: "social:google", subject: "g-1", email: "ada@example.com" });
    state.factors = { totp: true, passkeys: 0 };
    const res = await flow({ returnTo: "/shop/basket" });
    expect(res.headers.get("location")).toBe("/login?social=verify");
    expect(state.signIns).toEqual([]);
    const pendingCookie = cookieOf(res, "jf_oidc_pending")!;
    expect(pendingCookie).toMatch(/Path=\/api\/auth\/oidc/);
    const sealed = decodeURIComponent(pendingCookie.split(";")[0]!.slice("jf_oidc_pending=".length));
    expect(openFlow<{ u: string; p: string; r: string; exp: number }>(sealed)).toMatchObject({ u: "user-ada", p: "social:google", r: "/shop/basket" });
    const headers = { ...csrfHeaders, cookie: `${csrfHeaders.cookie}; jf_oidc_pending=${encodeURIComponent(sealed)}` };
    expect(await (await fetch(`${state.base}/api/auth/oidc/pending`, { method: "POST", headers, body: "{}" })).json()).toEqual({ totpAccepted: true });
    expect((await fetch(`${state.base}/api/auth/oidc/complete`, { method: "POST", headers, body: JSON.stringify({ totp: "000000" }) })).status).toBe(401);
    const done = await fetch(`${state.base}/api/auth/oidc/complete`, { method: "POST", headers, body: JSON.stringify({ totp: "123456" }) });
    expect(await done.json()).toEqual({ ok: true, role: "subscriber", redirectTo: "/shop/basket" });
    expect(state.signIns).toEqual([{ userId: "user-ada", method: "oidc:social:google" }]);
  });

  it("accepts a posted answer without the CSRF header, and refuses a callback without the flow cookie", async () => {
    state.identities.push({ id: "i-1", site_id: "site-1", user_id: "user-ada", provider_id: "social:google", subject: "g-1", email: "ada@example.com" });
    const posted = await flow({}, "POST");
    expect(posted.status).toBe(303);
    expect(posted.headers.get("location")).toBe("/account");
    const blind = await fetch(`${state.base}/api/auth/oidc/social/google/callback?code=c&state=st`, { redirect: "manual" });
    expect(blind.headers.get("location")).toBe("/login?social=error");
  });
});

describe("social sign-in: account page", () => {
  it("links a provider to the signed-in account, lists it, and refuses a subject someone else has", async () => {
    state.session = { userId: "user-ada" };
    const res = await flow({ intent: "link", returnTo: "/account#connected-accounts" });
    expect(res.headers.get("location")).toBe("/account?social=linked#connected-accounts");
    expect(state.identities).toEqual([expect.objectContaining({ user_id: "user-ada", provider_id: "social:google", subject: "g-1" })]);
    expect(state.signIns).toEqual([]);

    const connected = await (await fetch(`${state.base}/api/auth/oidc/social/connected`)).json();
    expect(connected.providers).toEqual([{ id: "google", name: "Google", linked: { identityId: state.identities[0]!.id, email: "ada@example.com", createdAt: expect.any(String) } }]);

    state.users.push({ id: "user-bob", site_id: "site-1", email: "bob@example.com", username: "bob", role: "subscriber", display_name: "Bob" });
    state.session = { userId: "user-bob" };
    const stolen = await flow({ intent: "link" });
    expect(stolen.headers.get("location")).toBe("/account?social=error");
    expect(state.identities).toHaveLength(1);
  });
});

describe("helpers", () => {
  it("keeps return paths on this site and puts the outcome before the fragment", () => {
    expect(safeReturn("/account")).toBe("/account");
    expect(safeReturn("//evil.example")).toBeUndefined();
    expect(safeReturn("/\\evil.example")).toBeUndefined();
    expect(safeReturn("https://evil.example")).toBeUndefined();
    expect(safeReturn("/a\nb")).toBeUndefined();
    expect(withOutcome("/account#connected", "social", "linked")).toBe("/account?social=linked#connected");
    expect(withOutcome("/login?next=x", "social", "error")).toBe("/login?next=x&social=error");
  });
});
