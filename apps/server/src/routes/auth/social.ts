// SPDX-License-Identifier: MIT

import { randomBytes, randomUUID } from "node:crypto";
import { Router, type Request, type Response } from "express";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import { auditContext, auditLog } from "../../lib/security/audit-log.js";
import { isStaffAccount, postAuthRedirect } from "../../lib/auth/auth-surface.js";
import { finishSignIn } from "../../lib/auth/sign-in.js";
import { getSiteId } from "../../lib/settings/site-settings.js";
import { publicOrigin } from "../../lib/ai/ai-settings.js";
import { getSession } from "../../lib/auth/session.js";
import { requireSession } from "../../middleware/auth.js";
import { closedToMembers } from "../../middleware/closed-to-members.js";
import { param } from "../../lib/http/params.js";
import { findLinkedUser, finishFlow, hasProviderLink, linkIdentity, openFlow, sealFlow, startFlow, touchIdentity, type StartedFlow } from "../../lib/auth/oidc.js";
import {
  appleUserName,
  getSocialSettings,
  readySocialProviders,
  SOCIAL_KINDS,
  socialIdentityId,
  socialOidcProvider,
  socialProviderReady,
  usernameFrom,
  type SocialKind,
} from "../../lib/auth/social-login.js";

/**
 * Social sign-in for members (#175), mounted at `/api/auth/oidc/social`. The
 * member's sign-in and registration pages start it, and the account page links
 * and unlinks providers. A provider subject, once linked, is the person: email
 * never links an existing account by itself, so someone who gets an address
 * at the provider cannot take over an account here. Staff accounts are never
 * signed in this way; they use the admin's own sign-in.
 */
const router = Router();
const flowLimit = rateLimit({ windowMs: 15 * 60 * 1000, limit: 30, standardHeaders: "draft-8", legacyHeaders: false });
const FLOW_COOKIE = "jf_social";
const FLOW_PATH = "/api/auth/oidc/social";
/** The pending provider sign-in of routes/auth/oidc.ts: `/api/auth/oidc/pending` and `/complete` finish it. */
const PENDING_COOKIE = "jf_oidc_pending";

/** Why a member is sent back to the sign-in page; auth.js shows a message for each. */
export type SocialOutcome = "error" | "exists" | "noaccount" | "verify";

type SocialFlow = StartedFlow["state"] & {
  /** Link to this signed-in account instead of signing in. */
  l?: string;
  /** Where to go afterwards: a same-site path. */
  r?: string;
};

function secureCookies(): boolean {
  return process.env.NODE_ENV === "production" || (process.env.APP_URL ?? "").startsWith("https://");
}

/**
 * Apple posts its answer from its own site, so the flow cookie must be sent on
 * a cross-site POST: SameSite=None, which browsers accept only with Secure.
 */
function flowCookieOptions() {
  const secure = secureCookies();
  return { httpOnly: true, sameSite: secure ? ("none" as const) : ("lax" as const), secure, path: FLOW_PATH, maxAge: 10 * 60 * 1000 };
}

/** Same-site paths only: `//host` and `/\host` would leave the site. */
export function safeReturn(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 500) return undefined;
  if (!value.startsWith("/") || value.startsWith("//") || value.startsWith("/\\") || /[\s\x00-\x1f]/.test(value)) return undefined;
  return value;
}

/** Add `?social=<outcome>` to a same-site path, before any `#fragment`. */
export function withOutcome(path: string, key: "social", value: string): string {
  const hashAt = path.indexOf("#");
  const base = hashAt === -1 ? path : path.slice(0, hashAt);
  const hash = hashAt === -1 ? "" : path.slice(hashAt);
  return `${base}${base.includes("?") ? "&" : "?"}${key}=${encodeURIComponent(value)}${hash}`;
}

function kindOf(value: string): SocialKind | null {
  return (SOCIAL_KINDS as readonly string[]).includes(value) ? (value as SocialKind) : null;
}

/** The providers on this site's sign-in pages. Names only. */
router.get("/providers", async (_req, res) => {
  const siteId = await getSiteId();
  res.setHeader("Cache-Control", "private, no-store");
  res.json({ providers: siteId ? await readySocialProviders(siteId).catch(() => []) : [] });
});

const StartSchema = z.object({ intent: z.enum(["signin", "link"]).default("signin"), returnTo: z.string().max(500).optional() });

/** Start a sign-in, or with `intent: "link"` connect a provider to the signed-in account. */
router.post("/:id/start", flowLimit, closedToMembers, async (req, res) => {
  try {
    const body = StartSchema.safeParse(req.body ?? {});
    const kind = kindOf(param(req.params.id));
    const siteId = await getSiteId();
    const stored = siteId && kind ? (await getSocialSettings(siteId)).providers.find((item) => item.kind === kind) : undefined;
    if (!body.success || !siteId || !stored || !socialProviderReady(stored)) {
      res.status(404).json({ error: "This sign-in option is not available" });
      return;
    }
    let linkTo: string | undefined;
    if (body.data.intent === "link") {
      const session = getSession(req);
      if (!session) {
        res.status(401).json({ error: "Sign in first." });
        return;
      }
      linkTo = session.userId;
    }
    const provider = socialOidcProvider(stored);
    const flow = await startFlow(provider, siteId, `${publicOrigin(req)}${FLOW_PATH}/${kind}/callback`, false);
    const returnTo = safeReturn(body.data.returnTo);
    const state: SocialFlow = { ...flow.state, ...(linkTo ? { l: linkTo } : {}), ...(returnTo ? { r: returnTo } : {}) };
    res.cookie(FLOW_COOKIE, sealFlow({ ...state }), flowCookieOptions());
    res.json({ url: flow.url });
  } catch (error) {
    console.error("Social sign-in start failed:", JSON.stringify(error instanceof Error ? error.message : String(error)));
    res.status(502).json({ error: "The sign-in provider could not be reached" });
  }
});

/** The answer as openid-client reads it: the URL for a redirect, the posted form for Apple. */
function callbackInput(req: Request): URL | globalThis.Request {
  const origin = publicOrigin(req);
  if (req.method !== "POST") return new URL(`${origin}${req.originalUrl}`);
  const form = new URLSearchParams();
  for (const [key, value] of Object.entries((req.body ?? {}) as Record<string, unknown>)) {
    if (typeof value === "string") form.set(key, value);
  }
  return new globalThis.Request(`${origin}${req.originalUrl}`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: form.toString() });
}

async function fail(req: Request, res: Response, siteId: string | null, outcome: SocialOutcome, reason: string, flow?: SocialFlow | null, actor?: { id: string; email: string }): Promise<void> {
  if (siteId) {
    void auditLog({
      siteId,
      action: flow?.l ? "auth.identity_link_failed" : "auth.login_failed",
      outcome: "failure",
      ...(actor ? { actorId: actor.id, actorEmail: actor.email } : {}),
      ...auditContext(req),
      detail: reason.slice(0, 200),
    });
  }
  res.clearCookie(FLOW_COOKIE, { path: FLOW_PATH });
  res.redirect(303, withOutcome(flow?.l ? (flow.r ?? "/account") : "/login", "social", outcome));
}

async function callback(req: Request, res: Response): Promise<void> {
  const flow = openFlow<SocialFlow>(req.cookies?.[FLOW_COOKIE]);
  const siteId = await getSiteId();
  const kind = kindOf(param(req.params.id));
  if (!flow || !siteId || !kind || flow.s !== siteId || flow.p !== kind || flow.staff) {
    await fail(req, res, siteId, "error", `social:${param(req.params.id)} missing or expired sign-in state`);
    return;
  }
  const settings = await getSocialSettings(siteId);
  const stored = settings.providers.find((item) => item.kind === kind);
  if (!stored || !socialProviderReady(stored)) {
    await fail(req, res, siteId, "error", `social:${kind} provider not enabled`, flow);
    return;
  }
  let identity;
  try {
    identity = await finishFlow(socialOidcProvider(stored), callbackInput(req), flow);
  } catch (error) {
    await fail(req, res, siteId, "error", `social:${kind} ${error instanceof Error ? error.message : "token check failed"}`, flow);
    return;
  }
  res.clearCookie(FLOW_COOKIE, { path: FLOW_PATH });
  const providerId = socialIdentityId(kind);
  const { getDb } = await import("../../lib/database/db.js");
  const db = await getDb();

  /** Connect the provider to the account that started the flow. */
  if (flow.l) {
    const user = (await db.query<{ id: string; site_id: string; email: string }>("SELECT id, site_id, email FROM users WHERE id = ? LIMIT 1", [flow.l]))[0];
    const back = flow.r ?? "/account";
    if (!user) {
      await fail(req, res, siteId, "error", `social:${kind} account to link is gone`, flow);
      return;
    }
    const homeSiteId = String(user.site_id);
    const owner = await findLinkedUser(homeSiteId, providerId, identity.subject);
    if (owner && owner !== String(user.id)) {
      await fail(req, res, siteId, "error", `social:${kind} identity is linked to another account`, flow, { id: String(user.id), email: String(user.email) });
      return;
    }
    if (!owner) {
      if (await hasProviderLink(homeSiteId, String(user.id), providerId)) {
        await fail(req, res, siteId, "error", `social:${kind} account is linked to a different identity at this provider`, flow, { id: String(user.id), email: String(user.email) });
        return;
      }
      await linkIdentity({ homeSiteId, userId: String(user.id), providerId, subject: identity.subject, email: identity.email });
      void auditLog({ siteId, action: "auth.identity_linked", actorId: String(user.id), actorEmail: String(user.email), target: providerId, ...auditContext(req), detail: "linked from the account page" });
    }
    res.redirect(303, withOutcome(back, "social", "linked"));
    return;
  }

  const { findLoginAccount } = await import("../../lib/tenancy/access.js");
  /** A linked subject identifies the person. */
  const linked = await db.query<{ user_id: string; email: string }>(
    `SELECT ui.user_id, u.email FROM user_identities ui JOIN users u ON u.id = ui.user_id
     WHERE ui.provider_id = ? AND ui.subject = ? LIMIT 5`,
    [providerId, identity.subject],
  );
  let account = null;
  for (const row of linked) {
    const candidate = await findLoginAccount(siteId, String(row.email).toLowerCase());
    if (candidate && candidate.id === String(row.user_id) && (await findLinkedUser(candidate.homeSiteId, providerId, identity.subject)) === candidate.id) {
      account = candidate;
      break;
    }
  }

  if (!account) {
    if (!identity.email || !identity.emailVerified) {
      await fail(req, res, siteId, "error", `social:${kind} no linked account and no verified email`, flow);
      return;
    }
    /** Email never links an existing account: its owner signs in and connects the provider from the account page. */
    if (await findLoginAccount(siteId, identity.email)) {
      await fail(req, res, siteId, "exists", `social:${kind} an account with this email exists and is not linked`, flow);
      return;
    }
    const created = await memberAccountFor(siteId, settings.createAccounts, identity.email, identity.name || (kind === "apple" ? appleUserName((req.body as Record<string, unknown> | undefined)?.["user"]) : ""));
    if ("refused" in created) {
      await fail(req, res, siteId, created.refused, `social:${kind} ${created.reason}`, flow);
      return;
    }
    await linkIdentity({ homeSiteId: siteId, userId: created.id, providerId, subject: identity.subject, email: identity.email });
    void auditLog({ siteId, action: "auth.identity_linked", actorId: created.id, actorEmail: identity.email, target: providerId, ...auditContext(req), detail: created.guest ? "guest account claimed at first sign-in" : "account created at first sign-in" });
    account = await findLoginAccount(siteId, identity.email);
    if (!account) {
      await fail(req, res, siteId, "error", `social:${kind} new account could not be read`, flow);
      return;
    }
  }

  /** The member surface never signs in staff: the same answer as any failure. */
  if (await isStaffAccount(account.role, account.id, account.siteId)) {
    await fail(req, res, siteId, "error", `social:${kind} staff sign-in outside the admin path`, flow, { id: account.id, email: account.email });
    return;
  }
  await touchIdentity(account.homeSiteId, providerId, identity.subject).catch(() => undefined);

  /** An account with its own second factor is asked for it, as with a password. */
  const { secondFactorsOf } = await import("../../lib/auth/mfa-policy.js");
  const factors = await secondFactorsOf(account.id);
  if (factors.totp || factors.passkeys > 0) {
    const pending = { u: account.id, s: account.siteId, h: account.homeSiteId, role: account.role, p: providerId, ...(flow.r ? { r: flow.r } : {}), exp: Date.now() + 5 * 60 * 1000 };
    res.cookie(PENDING_COOKIE, sealFlow(pending), { httpOnly: true, sameSite: "lax", secure: secureCookies(), path: "/api/auth/oidc", maxAge: 5 * 60 * 1000 });
    res.redirect(303, withOutcome("/login", "social", "verify"));
    return;
  }
  const signedIn = await finishSignIn(req, res, { id: account.id, site_id: account.siteId, email: account.email, role: account.role, token_version: account.token_version }, `oidc:${providerId}`);
  if (!signedIn) {
    await fail(req, res, siteId, "error", `social:${kind} session could not be stored`, flow);
    return;
  }
  res.redirect(303, flow.r ?? (await postAuthRedirect(account.role, account.id, account.siteId)));
}

/**
 * The member account for a first sign-in: a guest account with this email (an
 * earlier order or booking) becomes the member's, as the provider has verified
 * the address; otherwise a new account, when the site allows it.
 */
export async function memberAccountFor(
  siteId: string,
  createAccounts: boolean,
  email: string,
  name: string,
): Promise<{ id: string; guest: boolean } | { refused: SocialOutcome; reason: string }> {
  if (!createAccounts) return { refused: "noaccount", reason: "no account and account creation is off" };
  const { getGeneralSettings } = await import("../../lib/settings/general-settings.js");
  const general = await getGeneralSettings(siteId);
  const { getEffectiveAccess } = await import("../../lib/auth/access-policy.js");
  const access = await getEffectiveAccess("", siteId, general.defaultRole);
  if (access.capabilities.some((capability) => capability !== "content:read")) {
    return { refused: "noaccount", reason: "new accounts would get a staff role" };
  }
  const { getDb } = await import("../../lib/database/db.js");
  const { GUEST_ROLE } = await import("../../lib/auth/guest-role.js");
  const { sqlTimestamp } = await import("../../lib/database/sql-time.js");
  const db = await getDb();
  const guest = (await db.query<{ id: string; display_name: string | null }>(
    "SELECT id, display_name FROM users WHERE site_id = ? AND email = ? AND role = ? LIMIT 1",
    [siteId, email, GUEST_ROLE],
  ))[0];
  if (guest) {
    await db.run("UPDATE users SET role = ?, display_name = ?, updated_at = ? WHERE id = ? AND role = ?", [
      general.defaultRole, String(guest.display_name ?? "").trim() || name || email.split("@")[0]!, sqlTimestamp(), String(guest.id), GUEST_ROLE,
    ]);
    return { id: String(guest.id), guest: true };
  }
  const { enforceQuota } = await import("../../lib/tenancy/quotas.js");
  const quota = await enforceQuota("users", siteId, 1);
  if (quota) return { refused: "noaccount", reason: `user quota: ${quota.code ?? "reached"}` };
  const base = usernameFrom(email);
  let username = base;
  for (let attempt = 0; attempt < 6; attempt++) {
    const taken = await db.query("SELECT id FROM users WHERE site_id = ? AND username = ? LIMIT 1", [siteId, username]);
    if (!taken.length) break;
    username = `${base.slice(0, 40)}-${randomBytes(3).toString("hex")}`;
  }
  const { hashPassword } = await import("../../lib/auth/password.js");
  /** No password: the member signs in with the provider, or sets one with "Forgot your password?". */
  const passwordHash = await hashPassword(randomBytes(32).toString("base64url"));
  const id = randomUUID();
  const displayName = name || username;
  await db.run(
    `INSERT INTO users (id, site_id, email, username, display_name, password_hash, role, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, siteId, email, username, displayName, passwordHash, general.defaultRole, sqlTimestamp(), sqlTimestamp()],
  );
  try {
    const { getRuntimeHooks } = await import("../../lib/plugins/plugin-runtime.js");
    await getRuntimeHooks().dispatchAction("user.created", { userId: id }, { siteId, source: "http" });
  } catch {
    /** Hooks are optional during early boot. */
  }
  void import("../../lib/email/mail.js")
    .then((mail) => mail.notifyAdmin("New user registration", `A new user registered with a social sign-in:\n\nName: ${displayName}\nUsername: ${username}\nEmail: ${email}\nRole: ${general.defaultRole}`, email))
    .catch((err) => console.error("Registration mail failed:", err));
  return { id, guest: false };
}

router.get("/:id/callback", flowLimit, callback);
/** Apple posts the answer (`response_mode=form_post`). No CSRF header: the sealed state, PKCE and nonce are the check. */
router.post("/:id/callback", flowLimit, callback);

/** The providers this site offers, and which of them the signed-in account has connected. */
router.get("/connected", requireSession, async (req, res) => {
  res.setHeader("Cache-Control", "private, no-store");
  const siteId = await getSiteId();
  const ready = siteId ? await readySocialProviders(siteId).catch(() => []) : [];
  const { listLinkedIdentities } = await import("../../lib/auth/oidc.js");
  const linked = await listLinkedIdentities(req.session!.userId);
  res.json({
    providers: ready.map((provider) => {
      const link = linked.find((item) => item.providerId === socialIdentityId(provider.id));
      return { id: provider.id, name: provider.name, linked: link ? { identityId: link.id, email: link.email, createdAt: link.createdAt } : null };
    }),
  });
});

export default router;
