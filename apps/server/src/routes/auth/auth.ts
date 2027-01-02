import { Router } from "express";
import rateLimit from "express-rate-limit";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { getDb } from "../../lib/database/db.js";
import { nameOf } from "../../lib/auth/person-name.js";
import { SIGNED_IN_HINT_COOKIE, clearSessionCookie, getSession, setCsrfCookie, setSessionCookie } from "../../lib/auth/session.js";
import { clientIp, consumeRateLimit, rateLimitRetryAfter } from "../../lib/security/rate-limit.js";
import { hashPassword, needsRehash, verifyPassword } from "../../lib/auth/password.js";
import { getGeneralSettings } from "../../lib/settings/general-settings.js";
import { getSiteId } from "../../lib/settings/site-settings.js";
import { isInstalled } from "../../middleware/install-guard.js";
import { auditContext, auditFromRequest, auditLog } from "../../lib/security/audit-log.js";
import { requireSession } from "../../middleware/auth.js";
import { closedToMembers } from "../../middleware/closed-to-members.js";
import { PasswordSchema } from "../../lib/auth/password-policy.js";
import {
  createRegistrationFormToken,
  registrationCaptchaPublic,
  registrationRejected,
  REGISTRATION_REFRESH,
  spendRegistrationFormToken,
} from "../../lib/auth/registration-guard.js";
import { revokeUserSessions } from "../../lib/auth/auth-session.js";
import { createDeviceSession, listDeviceSessions, revokeDeviceSession, revokeOtherDeviceSessions } from "../../lib/auth/device-sessions.js";
import { getAdminPathConfig } from "../../lib/admin/admin-path.js";
import { accountSurface, knowsAdminPath, postAuthRedirect, requestSurface } from "../../lib/auth/auth-surface.js";
import { param } from "../../lib/http/params.js";
import {
  completePasswordReset,
  processForgotPassword,
  resolveResetToken,
} from "../../lib/auth/password-reset.js";
import { clearUserResets, hashResetToken } from "../../lib/auth/password-reset-db.js";
import { emitAuthEvent, finishFrontendSignIn, finishSignIn } from "../../lib/auth/sign-in.js";
import { frontendAccountLink, memberMailNames } from "../../lib/auth/frontend-shoppers.js";

/** Whether `role` lands an account in the admin app: the staff side. */
async function isStaffRole(role: string, siteId: string): Promise<boolean> {
  const { getEffectiveAccess, holdsStaffCapability } = await import("../../lib/auth/access-policy.js");
  const access = await getEffectiveAccess("", siteId, role);
  return holdsStaffCapability(access.capabilities);
}
import { PasskeyAnswerSchema, passkeysAvailable, requestOptions, usablePasskeys, verifyPasskeyForAccount } from "../../lib/auth/webauthn/ceremonies.js";
import passkeyRoutes from "./passkeys.js";
import oidcRoutes, { identityRoutes } from "./oidc.js";
import samlRoutes from "./saml.js";
import frontendHandoffRoutes from "./frontend-handoff.js";
import { sqlTimestamp as now } from "../../lib/database/sql-time.js";
import { startLoginAttempt } from "../../lib/auth/login-limits.js";

const router = Router();
const loginRequestLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  // The route's credential-aware limiter below is deliberately stricter. This
  // middleware is the coarse per-IP ceiling that CodeQL can verify exists.
  limit: 100,
  standardHeaders: true,
  legacyHeaders: false,
});
function accountSecurityRateLimit() {
  return rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 100,
    standardHeaders: true,
    legacyHeaders: false,
  });
}
const registerRequestLimit = accountSecurityRateLimit();
const passwordRequestLimit = accountSecurityRateLimit();
const passwordForgotRequestLimit = accountSecurityRateLimit();
const passwordResetRequestLimit = accountSecurityRateLimit();
const emailConfirmRequestLimit = accountSecurityRateLimit();
const totpSetupRequestLimit = accountSecurityRateLimit();
const logoutRequestLimit = accountSecurityRateLimit();
const totpEnableRequestLimit = accountSecurityRateLimit();
const totpDisableRequestLimit = accountSecurityRateLimit();

router.get("/csrf", (req, res) => {
  if (!req.cookies?.jf_csrf) {
    // Bind to the session when there is one; the pre-session form (login) gets
    // a random value, which is all a request without a session can offer.
    const session = getSession(req);
    if (session) setCsrfCookie(res, session.userId, Number(session.tv ?? 0));
    else setCsrfCookie(res);
  }
  res.json({ ok: true });
});

/**
 * Who the current session belongs to, and their live role.
 *
 * The admin UI uses this to decide what to render — which nav items, which
 * page controls — for a role that authenticated but was not granted the
 * capability. It is a UX convenience, not a security boundary: every route it
 * informs is still enforced independently by `requireRole` on the server.
 */
/**
 * Who is signed in, for the public site's header (`/js/site-session.js`). The
 * session is shared with the admin, so staff signed in there show as signed in
 * here too. Deliberately minimal — no role, capabilities or admin address — and
 * never 401, so an anonymous or expired visit is an ordinary answer.
 */
router.get("/status", async (req, res) => {
  res.set({ "Cache-Control": "private, no-store", "CDN-Cache-Control": "no-store" });
  res.vary("Cookie");
  const { resolveSession } = await import("../../lib/auth/auth-session.js");
  const { sessionMatchesRequestSite } = await import("../../lib/tenancy/access.js");
  const session = await resolveSession(req, res).catch(() => null);
  const siteId = await getSiteId();
  if (!session || !siteId || !sessionMatchesRequestSite(session.siteId)) {
    res.clearCookie(SIGNED_IN_HINT_COOKIE, { path: "/" });
    res.json({ signedIn: false });
    return;
  }
  const { accountHomeUrl } = await import("../../lib/account/pages.js");
  res.json({ signedIn: true, email: session.email, accountUrl: await accountHomeUrl(siteId) });
});

/**
 * The auth routes a headless frontend's server calls with a frontend client
 * key, as OpenAPI, so it can type its client. Public: it describes routes, not
 * data.
 */
router.get("/openapi.json", async (_req, res) => {
  const { AUTH_API_OPENAPI } = await import("../../lib/http/openapi-auth.js");
  res.json(AUTH_API_OPENAPI);
});

router.get("/me", requireSession, async (req, res) => {
  const session = req.session!;
  const { getEffectiveAccess } = await import("../../lib/auth/access-policy.js");
  const access = await getEffectiveAccess(session.userId, session.siteId, session.role);
  const tenancy = await import("../../lib/tenancy/access.js");
  const operator = await tenancy.isPlatformOperator(session.userId);
  /** Lets the admin shell send an account that must enrol a passkey to do so. */
  let passkeyEnrollmentRequired = false;
  try {
    const { getPasskeyPolicy, modeForRole } = await import("../../lib/auth/webauthn/passkey-policy.js");
    if (session.siteId && modeForRole(await getPasskeyPolicy(session.siteId), session.role) === "require") {
      const { countPasskeys } = await import("../../lib/auth/webauthn/passkeys-db.js");
      const { homeSiteOf } = await import("../../lib/auth/webauthn/ceremonies.js");
      const home = await homeSiteOf(session.userId);
      passkeyEnrollmentRequired = Boolean(home) && (await countPasskeys(session.userId, home!)) === 0;
    }
  } catch {
    passkeyEnrollmentRequired = false;
  }
  const { enrolmentRequirement } = await import("../../lib/auth/mfa-policy.js");
  const enrolment = await enrolmentRequirement(session).catch(() => null);
  /** The name the account chose, so Home can greet the person by name. */
  const named = await (await getDb())
    .query<{ display_name: string | null }>("SELECT display_name FROM users WHERE id = ? LIMIT 1", [session.userId])
    .catch(() => []);
  /** What a restricted workspace's staff are told, and where to go (workspace_restrictions); null for operators. */
  const workspaceRestriction = operator || session.role === "subscriber" ? null : await (async () => {
    const { restrictionForCurrentWorkspace } = await import("../../lib/tenancy/restrictions.js");
    return restrictionForCurrentWorkspace().catch(() => null);
  })();
  res.json({
    workspaceRestriction,
    displayName: named[0]?.display_name?.trim() || undefined,
    passkeyEnrollmentRequired: passkeyEnrollmentRequired || enrolment === "passkey",
    mfaEnrollmentRequired: enrolment === "mfa",
    id: session.userId,
    email: session.email,
    role: session.role,
    roleId: access.roleId,
    capabilities: access.capabilities,
    platformOperator: operator,
    installationRoot: tenancy.isInstallationRootRequest(),
    disabledPaths: session.siteId ? await (await import("../../lib/tenancy/site-features.js")).disabledAdminPaths(session.siteId) : [],
    disabledFeatures: session.siteId ? await (await import("../../lib/tenancy/site-features.js")).disabledFeatureKeys(session.siteId) : [],
  });
});

const LoginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
  /** Six-digit authenticator code, or a recovery code, when 2FA is enrolled. */
  totp: z.string().max(64).optional(),
  /** A passkey's answer to the second-factor challenge this route issued. */
  passkey: PasskeyAnswerSchema.optional(),
  /**
   * Sent only by the admin sign-in page, which is served under the configured
   * admin path and reads it from its own URL. Knowing that path is what lets a
   * staff account sign in once the administrator has moved it.
   */
  adminPath: z.string().max(128).optional(),
});

/** Where an account that must enrol a passkey is sent after signing in. */
async function passkeyEnrolmentPath(staff: boolean, adminPath: string, siteId: string): Promise<string> {
  if (staff) return `${adminPath}/settings/account?enrol=passkey`;
  const { accountHomeUrl } = await import("../../lib/account/pages.js");
  return `${await accountHomeUrl(siteId).catch(() => "/account")}?enrol=passkey`;
}

router.post("/login", loginRequestLimit, closedToMembers, async (req, res) => {
  /**
   * A frontend client (lib/auth/frontend-shoppers.ts) signs a shopper in from
   * its own server: the same checks, a shopper token instead of a cookie, and
   * never a staff account.
   */
  const frontend = req.frontendClient;
  /** Only failed attempts count toward the limits (#416); see lib/auth/login-limits.ts. */
  const attempt = startLoginAttempt(clientIp(req));
  if (attempt.retryAfter !== null) {
    /** The window grows with each exhausted one, so the caller cannot work it out for themselves any more. */
    res.setHeader("Retry-After", String(attempt.retryAfter));
    res.status(429).json({ error: "Too many login attempts. Try again later." });
    return;
  }

  const body = LoginSchema.safeParse(req.body);
  if (!body.success) {
    attempt.failed();
    res.status(400).json({ error: "Invalid request" });
    return;
  }

  const { email, password } = body.data;
  const normalizedEmail = email.toLowerCase().trim();

  const accountWait = attempt.account(normalizedEmail);
  if (accountWait !== null) {
    res.setHeader("Retry-After", String(accountWait));
    res.status(429).json({ error: "Too many login attempts. Try again later." });
    return;
  }

  try {
    const siteId = await getSiteId();
    if (!siteId) {
      attempt.failed();
      await new Promise((r) => setTimeout(r, 300 + Math.random() * 200));
      res.status(401).json({ error: "Invalid email or password" });
      return;
    }
    const { findLoginAccount } = await import("../../lib/tenancy/access.js");
    const account = await findLoginAccount(siteId, normalizedEmail);
    const user = account
      ? {
          id: account.id,
          site_id: account.siteId,
          home_site_id: account.homeSiteId,
          email: account.email,
          password_hash: account.password_hash,
          role: account.role,
          token_version: account.token_version,
        }
      : undefined;
    const db = await getDb();
    /** Hashed even without an account, so an unknown address takes as long as a wrong password. */
    const valid = (await verifyPassword(password, user?.password_hash ?? "")) && Boolean(user);

    if (!user || !valid) {
      attempt.failed();
      // Recorded with the address attempted, not the password. A run of these
      // from one address is the signal that a credential-stuffing attempt is
      // under way, and it was previously invisible.
      if (user) {
        void auditLog({
          siteId: user.site_id,
          action: "auth.login_failed",
          outcome: "failure",
          actorId: user.id,
          actorEmail: user.email,
          target: normalizedEmail,
          ...auditContext(req),
          detail: "wrong password",
        });
      }
      await new Promise((r) => setTimeout(r, 300 + Math.random() * 200));
      res.status(401).json({ error: "Invalid email or password" });
      return;
    }

    // A staff account outside the hidden admin sign-in gets exactly the answer
    // a wrong password gets, before the second-factor prompt, so neither the
    // response nor its timing confirms the password or that the account is staff.
    const adminPath = (await getAdminPathConfig()).path;
    const redirectTo = await postAuthRedirect(user.role, user.id, user.site_id);
    if (redirectTo === adminPath && (frontend || !knowsAdminPath(body.data.adminPath, adminPath))) {
      void auditLog({
        siteId: user.site_id,
        action: "auth.login_failed",
        outcome: "failure",
        actorId: user.id,
        actorEmail: user.email,
        target: normalizedEmail,
        ...auditContext(req),
        detail: frontend ? "staff sign-in through a frontend client" : "staff sign-in outside the admin path",
      });
      /** Counted like a wrong password, so the limits do not tell a staff account apart either. */
      attempt.failed();
      await new Promise((r) => setTimeout(r, 300 + Math.random() * 200));
      // Never a hint, even on the default path: anything other than the
      // wrong-password answer would confirm the password and the staff role.
      res.status(401).json({ error: "Invalid email or password" });
      return;
    }

    /**
     * A member who registered while confirmation was required and has not
     * opened the link yet (#413). Only reached with the right password, so
     * the answer tells nothing to someone without it.
     */
    if ((await getGeneralSettings(siteId)).membersConfirmEmail) {
      const { emailConfirmationPending } = await import("../../lib/auth/email-confirmation.js");
      if (await emailConfirmationPending(user.id)) {
        void auditLog({
          siteId: user.site_id,
          action: "auth.login_failed",
          outcome: "failure",
          actorId: user.id,
          actorEmail: user.email,
          target: normalizedEmail,
          ...auditContext(req),
          detail: "email not confirmed",
        });
        res.status(403).json({
          error: "Confirm your email address first. Open the link we sent you, or ask for a new one.",
          code: "email_unconfirmed",
        });
        return;
      }
    }

    // Second factor, if this account has one. Checked after the password so a
    // wrong password and a wrong code are indistinguishable to someone who has
    // neither — this must not become an oracle for "that address exists and has
    // 2FA". The rate limits above already counted this attempt.
    const { TotpUnavailableError, claimTotpStep, consumeRecoveryCode, getTotpState } = await import("../../lib/auth/totp-db.js");
    let totpState;
    let factors;
    try {
      totpState = await getTotpState(user.id, user.home_site_id);
    } catch (err) {
      if (err instanceof TotpUnavailableError) {
        res.status(401).json({ error: "Sign-in could not be completed. Try again." });
        return;
      }
      throw err;
    }
    try {
      factors = await usablePasskeys(user.site_id, user.home_site_id, user.id, user.role);
    } catch (err) {
      /** Unknown passkey state fails closed, like an unreadable TOTP secret. */
      console.error("Passkey state unavailable", err);
      res.status(401).json({ error: "Sign-in could not be completed. Try again." });
      return;
    }
    /**
     * Which second factors this account can use. Under a `require` policy an
     * account that has a passkey must use it; an authenticator code is no longer
     * enough. A recovery code is accepted either way, so a lost passkey is not a
     * locked account.
     */
    const passkeyAccepted = factors.passkeys.length > 0;
    const totpAccepted = totpState.enabled && !(factors.mode === "require" && passkeyAccepted);
    if (totpState.enabled || passkeyAccepted) {
      const supplied = body.data.totp?.trim() ?? "";
      /** A frontend client without an account page cannot use passkeys (#438). */
      const passkeyOffered = passkeyAccepted && passkeysAvailable(req);
      const answer = passkeyOffered ? body.data.passkey : undefined;
      const challengeFactors = async (error: string) => {
        const passkeyOptions = passkeyOffered
          ? await requestOptions(req, factors.policy, {
              siteId: user.site_id,
              userId: user.id,
              purpose: "second",
              passkeys: factors.passkeys,
              userVerification: factors.policy.userVerification,
            })
          : undefined;
        res.status(401).json({
          error,
          totpRequired: true,
          totpAccepted,
          ...(passkeyOptions ? { passkeyRequired: true, passkeyOptions } : {}),
        });
      };
      if (!supplied && !answer) {
        // Only reached by someone who already proved the password, so it
        // discloses nothing they do not know.
        await challengeFactors(passkeyAccepted && !totpAccepted ? "Confirm with your passkey, or enter a recovery code" : passkeyAccepted ? "Confirm with your passkey, or enter your authentication code" : "Enter your authentication code");
        return;
      }

      let codeOk = false;
      let detail = "wrong second factor";
      if (answer) {
        const check = await verifyPasskeyForAccount(req, {
          requestSiteId: user.site_id,
          homeSiteId: user.home_site_id,
          userId: user.id,
          role: user.role,
          answer,
          purpose: "second",
          requireUserVerification: false,
        });
        codeOk = check.ok;
        if (!check.ok) detail = `passkey refused (${check.reason})`.slice(0, 200);
      } else if (supplied) {
        const { acceptedTotpStep } = await import("../../lib/auth/totp.js");
        const step = totpAccepted ? acceptedTotpStep(totpState.secret ?? "", supplied) : null;
        codeOk = step !== null
          ? await claimTotpStep(user.id, user.home_site_id, step)
          : await consumeRecoveryCode(user.id, user.home_site_id, supplied);
      }

      if (!codeOk) {
        attempt.failed();
        void auditLog({
          siteId: user.site_id,
          action: "auth.login_failed",
          outcome: "failure",
          actorId: user.id,
          actorEmail: user.email,
          ...auditContext(req),
          detail,
        });
        await new Promise((r) => setTimeout(r, 300 + Math.random() * 200));
        await challengeFactors(answer ? "That passkey could not be verified" : "That code is not valid");
        return;
      }
    }

    // Successful login is the only moment the plaintext is available, so it is
    // where an old work factor can be upgraded without asking the user to do
    // anything. Failure here must not fail the login.
    if (needsRehash(user.password_hash)) {
      try {
        await db.run("UPDATE users SET password_hash = ? WHERE id = ?", [
          await hashPassword(password),
          user.id,
        ]);
      } catch (err) {
        console.error("Password rehash failed", err);
      }
    }

    if (frontend) {
      const issued = await finishFrontendSignIn(req, user);
      if (!issued) {
        res.status(503).json({ error: "Sign-in could not be completed. Try again." });
        return;
      }
      attempt.succeeded();
      res.json({
        ok: true,
        role: user.role,
        ...issued,
        ...(factors.mode === "require" && !passkeyAccepted ? { passkeyEnrollmentRequired: true } : {}),
      });
      return;
    }

    if (!(await finishSignIn(req, res, user, "password"))) {
      res.status(503).json({ error: "Sign-in could not be completed. Try again." });
      return;
    }
    attempt.succeeded();
    // The client needs this to decide where to send the browser next — only
    // certain roles get the admin app; a subscriber belongs on the site itself.
    // `redirectTo` carries the configured admin path so the client does not have
    // to guess it from a page that was served before the session existed.
    /** A role that requires passkeys, on an account without one, goes to enrol first. */
    if (factors.mode === "require" && !passkeyAccepted) {
      const enrolTo = await passkeyEnrolmentPath(redirectTo === adminPath, adminPath, user.site_id);
      res.json({ ok: true, role: user.role, redirectTo: enrolTo, passkeyEnrollmentRequired: true });
      return;
    }
    res.json({ ok: true, role: user.role, redirectTo });
  } catch (err) {
    console.error("Login error", err);
    res.status(500).json({ error: "Server error" });
  } finally {
    /** Anything that neither failed nor signed in (a second-factor prompt, an unconfirmed email, a server error) gives its slots back. */
    attempt.release();
  }
});

router.post("/logout", logoutRequestLimit, async (req, res) => {
  // Revoke this device only. Account-wide revocation remains available after
  // password changes and through the explicit sessions control. For a frontend
  // client this is the shopper token's device session.
  const session = getSession(req);
  if (session) {
    let revoked = false;
    if (session.sid) revoked = await revokeDeviceSession(session.sid, session.userId, session.siteId);
    else await revokeUserSessions(session.userId, session.siteId);
    void auditLog({
      siteId: session.siteId,
      action: "auth.logout",
      actorId: session.userId,
      actorEmail: session.email,
      actorRole: session.role,
      ...auditContext(req),
    });
    /**
     * Plugins and webhooks hear of a sign-out only when a live device session
     * really ended, so a replayed or already revoked cookie announces nothing.
     */
    if (revoked) void emitAuthEvent("auth.logout", { userId: session.userId, email: session.email, siteId: session.siteId });
  }
  if (req.frontendClient) {
    res.json({ ok: true });
    return;
  }
  clearSessionCookie(res);
  res.json({ ok: true });
});

const RegisterSchema = z.object({
  email: z.string().email(),
  username: z
    .string()
    .min(2)
    .max(60)
    .regex(
      /^[a-zA-Z0-9._-]+$/,
      "Username may only contain letters, numbers, dots, underscores and hyphens",
    ),
  password: PasswordSchema,
  displayName: z.string().min(1).max(255).optional(),
  formToken: z.string().max(512).optional(),
  website_url: z.string().max(500).optional(),
  captchaToken: z.string().max(4096).optional(),
});

router.get("/registration", async (_req, res) => {
  if (!isInstalled()) {
    res.json({ enabled: false });
    return;
  }
  try {
    const general = await getGeneralSettings();
    if (!general.usersCanRegister) {
      res.json({ enabled: false });
      return;
    }
    const captcha = await registrationCaptchaPublic().catch(() => null);
    res.json({
      enabled: true,
      defaultRole: general.defaultRole,
      formToken: createRegistrationFormToken(),
      captcha,
    });
  } catch {
    res.json({ enabled: false });
  }
});

/**
 * Where the welcome email's sign-in link goes. Read while the request is
 * handled, as a frontend client's account page is only known then.
 */
function welcomeLoginUrl(origin = (process.env.APP_URL ?? "").replace(/\/$/, "")): string {
  return frontendAccountLink("sign-in") ?? (origin ? `${origin}/login` : "/login");
}

/**
 * The "Account created" email for someone who registered: at once, or after
 * they confirmed their email (#413). Its sign-in link goes to the frontend
 * client's account page when one made the request.
 */
function sendWelcomeMail(user: { email: string; displayName: string; username: string }, loginUrl = welcomeLoginUrl()): void {
  void import("../../lib/email/mail.js")
    .then((mail) => mail.sendTemplateMail({
      to: user.email,
      key: "core.account-created",
      values: { display_name: user.displayName, action_url: loginUrl, username: user.username },
    }))
    .catch((err) => console.error("Registration mail failed:", err));
}

router.post("/register", registerRequestLimit, closedToMembers, async (req, res) => {
  if (!isInstalled()) {
    res.status(404).json({ error: "Not found" });
    return;
  }

  const ip = clientIp(req);
  if (!consumeRateLimit(`register:ip:${ip}`, 8, 15 * 60 * 1000)) {
    res.status(429).json({ error: "Too many registration attempts. Try again later." });
    return;
  }

  const parsed = RegisterSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid request" });
    return;
  }

  const email = parsed.data.email.toLowerCase().trim();
  const username = parsed.data.username.trim();
  /** A frontend client's member without a name gets none, rather than the username it made up (#417). */
  const displayName = (parsed.data.displayName ?? (req.frontendClient ? "" : username)).trim();

  if (!consumeRateLimit(`register:email:${email}`, 5, 15 * 60 * 1000)) {
    res.status(429).json({ error: "Too many registration attempts. Try again later." });
    return;
  }

  try {
    const siteId = await getSiteId();
    if (!siteId) {
      res.status(500).json({ error: "Site is not configured" });
      return;
    }

    const general = await getGeneralSettings(siteId);
    /**
     * A frontend client registers shoppers only: when new accounts would get a
     * staff role, its registration is closed, as a shopper token could never
     * act for that account anyway.
     */
    const frontend = req.frontendClient;
    if (!general.usersCanRegister || (frontend && (await isStaffRole(general.defaultRole, siteId)))) {
      res.status(403).json({ error: "Registration is closed" });
      return;
    }

    const proofError = await registrationRejected(
      {
        formToken: parsed.data.formToken,
        websiteUrl: parsed.data.website_url,
        captchaToken: parsed.data.captchaToken,
      },
      ip,
    );
    if (proofError) {
      res.status(400).json({ error: proofError });
      return;
    }

    const db = await getDb();
    const existing = await db.query<{ id: string; email: string; role: string }>(
      "SELECT id, email, role FROM users WHERE site_id = ? AND (email = ? OR username = ?) LIMIT 2",
      [siteId, email, username],
    );
    /**
     * The email of a guest account (someone who booked or bought before) is
     * not taken: the person proves it is theirs through an emailed link, and
     * that link turns the guest into their account. The password typed here
     * is not used, so nobody can take over a guest by knowing the address.
     */
    const { GUEST_ROLE } = await import("../../lib/auth/guest-role.js");
    const guest = existing.find((row) => String(row.email) === email && String(row.role) === GUEST_ROLE);
    if (existing.some((row) => row !== guest)) {
      res.status(409).json({ error: "That email or username is already registered" });
      return;
    }

    const { enforceQuota } = await import("../../lib/tenancy/quotas.js");
    const quota = await enforceQuota("users", siteId, 1);
    if (quota) {
      res.status(quota.status).json({ error: quota.error, code: quota.code, meter: quota.meter });
      return;
    }

    if (!spendRegistrationFormToken(parsed.data.formToken ?? "")) {
      res.status(400).json({ error: REGISTRATION_REFRESH });
      return;
    }

    if (guest) {
      const { sendPasswordSetup } = await import("../../lib/auth/password-reset.js");
      const mail = await sendPasswordSetup(siteId, String(guest.id), { userId: String(guest.id), role: GUEST_ROLE });
      if (!mail.ok) {
        res.status(503).json({ error: "We could not send the email to finish your account. Try again later." });
        return;
      }
      res.status(202).json({ ok: true, emailed: true });
      return;
    }

    const passwordHash = await hashPassword(parsed.data.password);
    const id = randomUUID();
    /** A frontend's sign-up form asks for the person's name, not for one to show. */
    const ownName = req.frontendClient ? nameOf({ display_name: displayName }) : { firstName: "", lastName: "" };
    await db.run(
      `INSERT INTO users (id, site_id, email, username, display_name, password_hash, role, created_at, updated_at, first_name, last_name)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, siteId, email, username, displayName, passwordHash, general.defaultRole, now(), now(), ownName.firstName || null, ownName.lastName || null],
    );

    try {
      const { getRuntimeHooks } = await import("../../lib/plugins/plugin-runtime.js");
      await getRuntimeHooks().dispatchAction(
        "user.created",
        { userId: id },
        { siteId, source: "http" },
      );
    } catch {
      // hooks are optional during early boot
    }

    /** The site's own address; empty when it has none, so the email names no other site. */
    const origin = (await (await import("../../lib/email/email-asset-url.js")).emailSiteOrigin(siteId)) ?? "";
    /** The administrator's notice; the welcome email, when one is sent now, follows it. */
    const notifyAdmin = () => import("../../lib/email/mail.js")
      .then((mail) => mail.notifyAdmin(
        "New user registration",
        `A new user registered:\n\nName: ${displayName}\nUsername: ${username}\nEmail: ${email}\nRole: ${general.defaultRole}`,
        email,
      ))
      .catch((err) => console.error("Registration mail failed:", err));

    /**
     * Members confirm their email first (#413): no session or shopper token,
     * only the emailed link. The answer is the one a guest's address gets
     * above, so it does not tell the two apart. The welcome email follows
     * once the address is confirmed.
     */
    if (general.membersConfirmEmail) {
      const { sendEmailConfirmation } = await import("../../lib/auth/email-confirmation.js");
      const sent = await sendEmailConfirmation({ id, siteId, email, displayName });
      void notifyAdmin();
      if (!sent) {
        /** The account exists and stays pending: signing in later with its password offers a new link. */
        res.status(503).json({
          error: "Your account was created, but the confirmation email could not be sent. Sign in later to get a new link.",
          code: "confirmation_not_sent",
        });
        return;
      }
      res.status(202).json({ ok: true, emailed: true });
      return;
    }

    /** A frontend client gets a shopper token for the new account; a browser gets the cookie. */
    let issued: { shopperToken: string; expiresAt: string } | null = null;
    if (frontend) {
      issued = await finishFrontendSignIn(req, { id, site_id: siteId, email, role: general.defaultRole, token_version: 0 }, "registration");
      if (!issued) {
        res.status(503).json({ error: "Registration could not be completed. Try again." });
        return;
      }
    } else {
      const sid = await createDeviceSession({
        userId: id,
        siteId,
        userAgent: req.get("user-agent"),
        ip: clientIp(req),
      });
      if (!sid) {
        res.status(503).json({ error: "Registration could not be completed. Try again." });
        return;
      }
      setSessionCookie(res, {
        sid,
        userId: id,
        siteId,
        role: general.defaultRole,
        email,
        tv: 0,
      });
    }

    const welcomeLink = welcomeLoginUrl(origin);
    void notifyAdmin().then(() => sendWelcomeMail({ email, ...memberMailNames({ display_name: displayName, username }, Boolean(req.frontendClient)) }, welcomeLink));

    if (issued) {
      res.status(201).json({ ok: true, role: general.defaultRole, ...issued });
      return;
    }

    // Public self-registration never learns a moved admin path, even when the
    // default role is a staff role; that user signs in on the hidden page later.
    const registeredRedirect = await postAuthRedirect(general.defaultRole, id, siteId);
    const { path: adminPath } = await getAdminPathConfig();
    res.status(201).json({
      ok: true,
      role: general.defaultRole,
      redirectTo: adminPath !== "/admin" && registeredRedirect === adminPath ? "/" : registeredRedirect,
    });
  } catch (err) {
    console.error("Register error", err);
    res.status(500).json({ error: "Server error" });
  }
});

const ConfirmPasswordSchema = z.object({ password: z.string().min(1).max(1000) });

/**
 * Type your password again before a sensitive change in a plugin. Answers a short-lived proof the
 * plugin's page sends along; the plugin itself only hears that the password was confirmed.
 */
router.post("/password/confirm", passwordRequestLimit, requireSession, async (req, res) => {
  const session = req.session!;
  res.setHeader("Cache-Control", "private, no-store");
  /** Shared with changing the password, so this adds no extra guesses. */
  if (!consumeRateLimit(`password:user:${session.userId}`, 10, 15 * 60 * 1000)) {
    res.status(429).json({ error: "Too many attempts. Try again later." });
    return;
  }
  const body = ConfirmPasswordSchema.safeParse(req.body);
  if (!body.success) {
    res.status(400).json({ error: "Invalid request" });
    return;
  }
  try {
    const db = await getDb();
    const rows = await db.query<{ password_hash: string }>("SELECT password_hash FROM users WHERE id = ? AND site_id = ? LIMIT 1", [session.userId, session.siteId]);
    if (!rows[0] || !(await verifyPassword(body.data.password, rows[0].password_hash))) {
      await new Promise((r) => setTimeout(r, 300 + Math.random() * 200));
      auditFromRequest(req, "auth.password_confirm_failed");
      /** 403, not 401: the session is fine, and clients treat 401 as "signed out". */
      res.status(403).json({ error: "Password is incorrect", code: "password_incorrect" });
      return;
    }
    const { createPasswordConfirmation, PASSWORD_CONFIRMATION_TTL_SECONDS } = await import("../../lib/auth/password-confirmation.js");
    res.json({ confirmation: createPasswordConfirmation(session), expiresIn: PASSWORD_CONFIRMATION_TTL_SECONDS });
  } catch (err) {
    console.error("Password confirmation error", err);
    res.status(500).json({ error: "Server error" });
  }
});

const ChangePasswordSchema = z.object({
  currentPassword: z.string().min(1),
  newPassword: PasswordSchema,
});

/**
 * Change your own password.
 *
 * There was no way to do this — not here, not in /api/users. A user who
 * believed their password was compromised had no remedy inside the product,
 * and neither did an administrator; with a stateless 14-day token, an attacker
 * who captured a password held the account until someone edited the database.
 */
router.post("/password", passwordRequestLimit, requireSession, async (req, res) => {
  const session = req.session!;

  // Guessing the current password is a credential test like any other.
  if (!consumeRateLimit(`password:user:${session.userId}`, 10, 15 * 60 * 1000)) {
    res.status(429).json({ error: "Too many attempts. Try again later." });
    return;
  }

  const body = ChangePasswordSchema.safeParse(req.body);
  if (!body.success) {
    res.status(400).json({ error: body.error.issues[0]?.message ?? "Invalid request" });
    return;
  }

  const { currentPassword, newPassword } = body.data;
  if (currentPassword === newPassword) {
    res.status(400).json({ error: "The new password must be different from the current one" });
    return;
  }

  try {
    const db = await getDb();
    const rows = await db.query<{ password_hash: string }>(
      "SELECT password_hash FROM users WHERE id = ? AND site_id = ? LIMIT 1",
      [session.userId, session.siteId],
    );
    const user = rows[0];
    if (!user || !(await verifyPassword(currentPassword, user.password_hash))) {
      await new Promise((r) => setTimeout(r, 300 + Math.random() * 200));
      res.status(401).json({ error: "Current password is incorrect" });
      return;
    }

    await db.run(
      "UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ? AND site_id = ?",
      [await hashPassword(newPassword), now(), session.userId, session.siteId],
    );

    // Ends every other session, which is the point: a password change is what
    // someone does after a compromise. Re-issue this caller's cookie at the new
    // counter so the tab they are sitting in keeps working.
    await revokeUserSessions(session.userId, session.siteId);
    // A pending "forgot password" link must not outlive the password it would
    // have changed.
    await clearUserResets(session.userId, session.siteId);
    const bumped = await db
      .query<{ token_version: number | null }>(
        "SELECT token_version FROM users WHERE id = ? AND site_id = ? LIMIT 1",
        [session.userId, session.siteId],
      )
      .catch(() => []);

    setSessionCookie(res, {
      sid: session.sid,
      userId: session.userId,
      siteId: session.siteId,
      role: session.role,
      email: session.email,
      tv: Number(bumped[0]?.token_version ?? (session.tv ?? 0) + 1),
    });

    auditFromRequest(req, "auth.password_changed");

    void import("../../lib/email/mail.js")
      .then((mail) =>
        mail.sendTemplateMail({
          to: session.email,
          key: "core.password-changed",
          values: { display_name: session.email },
        }),
      )
      .catch((err) => console.error("Password-change notice failed:", err));

    res.json({ ok: true });
  } catch (err) {
    console.error("Password change error", err);
    res.status(500).json({ error: "Server error" });
  }
});

// ── Self-service password recovery (#93) ─────────────────────────────────────

/**
 * Whether the login and registration screens should offer a "Forgot password?"
 * entry point. Mirrors GET /registration: a single boolean, nothing an
 * unauthenticated caller could not infer by trying the form anyway.
 */
router.get("/password/forgot", async (_req, res) => {
  if (!isInstalled()) {
    res.json({ enabled: false });
    return;
  }
  try {
    const general = await getGeneralSettings();
    res.json({ enabled: general.passwordResetEnabled });
  } catch {
    res.json({ enabled: false });
  }
});

const ConfirmEmailSchema = z.object({ token: z.string().min(16).max(512) });

/**
 * Use the link a member got when they registered while confirmation was
 * required (#413). It confirms the address and sends the welcome email, but
 * signs nobody in: the person signs in with their password next, so a link
 * opened by someone else's mail scanner or browser gains them nothing.
 */
router.post("/email/confirm", emailConfirmRequestLimit, closedToMembers, async (req, res) => {
  const ip = clientIp(req);
  if (!consumeRateLimit(`email-confirm:ip:${ip}`, 30, 15 * 60 * 1000)) {
    res.setHeader("Retry-After", String(rateLimitRetryAfter(`email-confirm:ip:${ip}`)));
    res.status(429).json({ error: "Too many requests. Try again later." });
    return;
  }
  const body = ConfirmEmailSchema.safeParse(req.body);
  const invalid = () => res.status(400).json({
    error: "This confirmation link is invalid or has expired. Sign in to get a new one.",
    code: "confirm_link_invalid",
  });
  if (!body.success) {
    invalid();
    return;
  }
  try {
    const siteId = await getSiteId();
    const { redeemEmailConfirmation } = await import("../../lib/auth/email-confirmation.js");
    const confirmed = siteId ? await redeemEmailConfirmation(body.data.token, siteId) : null;
    if (!confirmed) {
      await new Promise((r) => setTimeout(r, 200 + Math.random() * 150));
      invalid();
      return;
    }
    const db = await getDb();
    const rows = await db.query<{ email: string; display_name: string | null; username: string }>(
      "SELECT email, display_name, username FROM users WHERE id = ? AND site_id = ? LIMIT 1",
      [confirmed.userId, confirmed.siteId],
    );
    const user = rows[0];
    void auditLog({
      siteId: confirmed.siteId,
      action: "auth.email_confirmed",
      actorId: confirmed.userId,
      actorEmail: user?.email ?? null,
      target: confirmed.userId,
      ...auditContext(req),
      detail: "confirmed via emailed link",
    });
    if (user) sendWelcomeMail({ email: String(user.email), ...memberMailNames(user, Boolean(req.frontendClient)) });
    res.json({ ok: true });
  } catch (err) {
    console.error("Email confirm error", err);
    res.status(500).json({ error: "Server error" });
  }
});

const ResendConfirmSchema = z.object({ email: z.string().email() });

/**
 * Mail a new confirm link. The answer is the same for every address, known,
 * unknown or already confirmed, and the work is not awaited, so neither the
 * answer nor its timing tells them apart. Rate limited per IP and per address.
 */
router.post("/email/confirm/resend", emailConfirmRequestLimit, closedToMembers, async (req, res) => {
  const ip = clientIp(req);
  if (!consumeRateLimit(`email-confirm:resend:ip:${ip}`, 5, 15 * 60 * 1000)) {
    res.setHeader("Retry-After", String(rateLimitRetryAfter(`email-confirm:resend:ip:${ip}`)));
    res.status(429).json({ error: "Too many requests. Try again later." });
    return;
  }
  const body = ResendConfirmSchema.safeParse(req.body);
  if (!body.success) {
    res.status(400).json({ error: "Enter a valid email address" });
    return;
  }
  const email = body.data.email.toLowerCase().trim();
  if (!consumeRateLimit(`email-confirm:resend:email:${email}`, 3, 15 * 60 * 1000)) {
    res.setHeader("Retry-After", String(rateLimitRetryAfter(`email-confirm:resend:email:${email}`)));
    res.status(429).json({ error: "Too many requests. Try again later." });
    return;
  }
  void (async () => {
    const siteId = await getSiteId();
    if (!siteId) return;
    const db = await getDb();
    const rows = await db.query<{ id: string; email: string; display_name: string | null; username: string }>(
      `SELECT u.id, u.email, u.display_name, u.username FROM users u
       JOIN email_confirmations c ON c.user_id = u.id
       WHERE u.site_id = ? AND u.email = ? LIMIT 1`,
      [siteId, email],
    );
    const user = rows[0];
    if (!user) return;
    const { sendEmailConfirmation } = await import("../../lib/auth/email-confirmation.js");
    await sendEmailConfirmation({ id: String(user.id), siteId, email: String(user.email), displayName: memberMailNames(user, Boolean(req.frontendClient)).displayName });
  })().catch((err) => console.error("Confirm link resend failed:", err));
  res.json({ ok: true });
});

/** `adminPath` is sent by the admin's own pages only; see lib/auth/auth-surface.ts. */
const SurfaceField = { adminPath: z.string().max(128).optional() };

const ForgotPasswordSchema = z.object({ email: z.string().email(), ...SurfaceField });

/**
 * A reset token only works on the surface whose page it was mailed for: a staff
 * token on the admin's reset page, a member token on the site's. Anything else
 * is answered as an invalid link, so a token cannot be used to tell which
 * surface an account belongs to.
 */
async function resolveResetForSurface(token: string, adminPath: unknown) {
  const reset = await resolveResetToken(token);
  if (!reset) return null;
  const db = await getDb();
  const rows = await db.query<{ role: string }>("SELECT role FROM users WHERE id = ? AND site_id = ? LIMIT 1", [reset.userId, reset.siteId]);
  if (!rows[0]) return null;
  const [surface, own] = await Promise.all([requestSurface(adminPath), accountSurface(rows[0].role, reset.userId, reset.siteId)]);
  return surface === own ? reset : null;
}

/**
 * Ask for a reset link.
 *
 * The response is identical whether or not the address is known, whether or not
 * self-service reset is enabled for it, and whether or not the mail was sent —
 * so it cannot be used to enumerate accounts. The work is handed off and not
 * awaited, which keeps the response time flat across all of those cases. Only a
 * rate-limit rejection looks different, and that is keyed on the submitted
 * address regardless of whether it exists.
 */
router.post("/password/forgot", passwordForgotRequestLimit, closedToMembers, async (req, res) => {
  const ip = clientIp(req);
  const sameAnswer = () => res.json({ ok: true });

  if (!consumeRateLimit(`pwreset:forgot:ip:${ip}`, 5, 15 * 60 * 1000)) {
    res.setHeader("Retry-After", String(rateLimitRetryAfter(`pwreset:forgot:ip:${ip}`)));
    res.status(429).json({ error: "Too many requests. Try again later." });
    return;
  }

  const body = ForgotPasswordSchema.safeParse(req.body);
  if (!body.success) {
    // A malformed address cannot belong to anyone, so this leaks nothing.
    res.status(400).json({ error: "Enter a valid email address" });
    return;
  }

  const email = body.data.email.toLowerCase().trim();
  if (!consumeRateLimit(`pwreset:forgot:email:${email}`, 3, 15 * 60 * 1000)) {
    res.setHeader("Retry-After", String(rateLimitRetryAfter(`pwreset:forgot:email:${email}`)));
    res.status(429).json({ error: "Too many requests. Try again later." });
    return;
  }

  /** A frontend client only ever serves members: never the admin's surface. */
  void requestSurface(req.frontendClient ? undefined : body.data.adminPath)
    .then((surface) => processForgotPassword(email, {
      ip,
      userAgent: (req.get("user-agent") ?? "").slice(0, 255) || null,
    }, surface))
    .catch((err) => console.error("Forgot-password dispatch failed:", err));

  sameAnswer();
});

const VerifyResetSchema = z.object({ token: z.string().min(16).max(512), ...SurfaceField });

/**
 * Whether a reset token is still good, for the reset page to show the form or an
 * "expired link" message. The token is a high-entropy secret the caller already
 * holds, so answering does not disclose anything they do not have.
 */
router.post("/password/reset/verify", passwordResetRequestLimit, closedToMembers, async (req, res) => {
  const ip = clientIp(req);
  if (!consumeRateLimit(`pwreset:verify:ip:${ip}`, 30, 15 * 60 * 1000)) {
    res.status(429).json({ error: "Too many requests. Try again later." });
    return;
  }
  const body = VerifyResetSchema.safeParse(req.body);
  if (!body.success) {
    res.json({ valid: false });
    return;
  }
  try {
    const reset = await resolveResetForSurface(body.data.token, req.frontendClient ? undefined : body.data.adminPath);
    res.json({ valid: reset !== null });
  } catch (err) {
    console.error("Reset verify error", err);
    res.status(500).json({ error: "Server error" });
  }
});

const ResetPasswordSchema = z.object({
  token: z.string().min(16).max(512),
  newPassword: PasswordSchema,
  ...SurfaceField,
});

/**
 * Redeem a reset link.
 *
 * Rate limited per IP and per token. A valid token sets the new password,
 * revokes every session for the account, and invalidates the token and its
 * siblings — but never signs the caller in, so TOTP, lockout and the rest still
 * apply when they next sign in.
 */
router.post("/password/reset", passwordResetRequestLimit, closedToMembers, async (req, res) => {
  const ip = clientIp(req);
  if (!consumeRateLimit(`pwreset:reset:ip:${ip}`, 10, 15 * 60 * 1000)) {
    res.setHeader("Retry-After", String(rateLimitRetryAfter(`pwreset:reset:ip:${ip}`)));
    res.status(429).json({ error: "Too many attempts. Try again later." });
    return;
  }

  const body = ResetPasswordSchema.safeParse(req.body);
  if (!body.success) {
    res.status(400).json({ error: body.error.issues[0]?.message ?? "Invalid request" });
    return;
  }

  const tokenKey = hashResetToken(body.data.token).slice(0, 32);
  if (!consumeRateLimit(`pwreset:reset:token:${tokenKey}`, 5, 15 * 60 * 1000)) {
    res.status(429).json({ error: "Too many attempts. Try again later." });
    return;
  }

  try {
    const { ResetNotClaimedError } = await import("../../lib/auth/password-reset-db.js");
    const reset = await resolveResetForSurface(body.data.token, req.frontendClient ? undefined : body.data.adminPath);
    if (!reset) {
      await new Promise((r) => setTimeout(r, 200 + Math.random() * 150));
      res
        .status(400)
        .json({ error: "This reset link is invalid or has expired. Request a new one." });
      return;
    }

    try {
      await completePasswordReset(reset, body.data.newPassword, {
        ip,
        userAgent: (req.get("user-agent") ?? "").slice(0, 255) || null,
      });
    } catch (err) {
      if (err instanceof ResetNotClaimedError) {
        res
          .status(400)
          .json({ error: "This reset link is invalid or has expired. Request a new one." });
        return;
      }
      throw err;
    }

    res.json({ ok: true });
  } catch (err) {
    console.error("Password reset error", err);
    res.status(500).json({ error: "Server error" });
  }
});

// ── Two-factor authentication ────────────────────────────────────────────────

/**
 * Enrolment is two steps on purpose. POST /2fa/setup mints a secret and stores
 * it unconfirmed; POST /2fa/enable proves the user can generate a code before
 * it comes into force. Minting and enabling in one call would lock out anyone
 * whose clock is wrong or who mistyped the secret.
 */

router.get("/2fa", requireSession, async (req, res) => {
  const session = req.session!;
  try {
    const { TotpUnavailableError, getTotpState } = await import("../../lib/auth/totp-db.js");
    let state;
    try {
      state = await getTotpState(session.userId, session.siteId);
    } catch (err) {
      if (err instanceof TotpUnavailableError) {
        res.status(503).json({ error: "Two-factor state cannot be read" });
        return;
      }
      throw err;
    }
    res.json({
      enabled: state.enabled,
      pending: state.pending,
      recoveryCodesRemaining: state.enabled ? state.recoveryCodes.length : 0,
    });
  } catch (err) {
    console.error("2FA status error", err);
    res.status(500).json({ error: "Server error" });
  }
});

router.post("/2fa/setup", totpSetupRequestLimit, requireSession, async (req, res) => {
  const session = req.session!;
  try {
    const { TotpUnavailableError, getTotpState, startTotpEnrolment } = await import("../../lib/auth/totp-db.js");
    let existing;
    try {
      existing = await getTotpState(session.userId, session.siteId);
    } catch (err) {
      if (err instanceof TotpUnavailableError) {
        res.status(503).json({ error: "Two-factor state cannot be read" });
        return;
      }
      throw err;
    }
    if (existing.enabled) {
      res.status(409).json({ error: "Two-factor authentication is already on" });
      return;
    }

    const { generateTotpSecret, totpUri } = await import("../../lib/auth/totp.js");
    const secret = generateTotpSecret();
    const started = await startTotpEnrolment(session.userId, session.siteId, secret);
    if (!started) {
      res.status(409).json({ error: "Two-factor authentication is already on" });
      return;
    }

    const { getDb: db2 } = await import("../../lib/database/db.js");
    const db = await db2();
    const siteRows = await db
      .query<{ name: string }>("SELECT name FROM sites WHERE id = ? LIMIT 1", [session.siteId])
      .catch(() => []);
    const issuer = siteRows[0]?.name?.trim() || "Justflows";

    // The secret is returned once, for the QR code and for manual entry. After
    // /2fa/enable it is never readable again through the API.
    res.json({ secret, uri: totpUri(secret, session.email, issuer) });
  } catch (err) {
    console.error("2FA setup error", err);
    res.status(500).json({ error: "Server error" });
  }
});

const EnableTotpSchema = z.object({ code: z.string().min(1).max(16) });

router.post("/2fa/enable", totpEnableRequestLimit, requireSession, async (req, res) => {
  const session = req.session!;
  if (!consumeRateLimit(`2fa:enable:${session.userId}`, 10, 15 * 60 * 1000)) {
    res.status(429).json({ error: "Too many attempts. Try again later." });
    return;
  }

  const body = EnableTotpSchema.safeParse(req.body);
  if (!body.success) {
    res.status(400).json({ error: "Enter the six-digit code from your authenticator app" });
    return;
  }

  try {
    const { TotpUnavailableError, confirmTotp, getTotpState } = await import("../../lib/auth/totp-db.js");
    let state;
    try {
      state = await getTotpState(session.userId, session.siteId);
    } catch (err) {
      if (err instanceof TotpUnavailableError) {
        res.status(503).json({ error: "Two-factor state cannot be read" });
        return;
      }
      throw err;
    }
    if (state.enabled) {
      res.status(409).json({ error: "Two-factor authentication is already on" });
      return;
    }
    if (!state.pending || !state.secret) {
      res.status(400).json({ error: "Start setup first" });
      return;
    }

    const { acceptedTotpStep, generateRecoveryCodes } = await import("../../lib/auth/totp.js");
    const step = acceptedTotpStep(state.secret, body.data.code);
    if (step === null) {
      res
        .status(400)
        .json({ error: "That code is not valid. Check your device's clock and try again." });
      return;
    }

    const recoveryCodes = generateRecoveryCodes();
    const confirmed = await confirmTotp(session.userId, session.siteId, recoveryCodes, now(), step);
    if (!confirmed) {
      res.status(409).json({ error: "Two-factor authentication is already on" });
      return;
    }
    auditFromRequest(req, "auth.2fa_enabled");

    void import("../../lib/email/mail.js")
      .then((mail) =>
        mail.sendTemplateMail({
          to: session.email,
          key: "core.two-factor-enabled",
          values: { display_name: session.email },
        }),
      )
      .catch((err) => console.error("2FA notice failed:", err));

    // Shown once. Storing them anywhere the user can re-read would make them a
    // second copy of the secret rather than a break-glass measure.
    (await import("../../lib/auth/mfa-policy.js")).forgetSecondFactors(session.userId);
    res.json({ ok: true, recoveryCodes });
  } catch (err) {
    console.error("2FA enable error", err);
    res.status(500).json({ error: "Server error" });
  }
});

const DisableTotpSchema = z.object({
  password: z.string().min(1),
  code: z.string().max(64).optional(),
});

/**
 * Turning 2FA off is a downgrade, so it costs a password and a current code —
 * otherwise a borrowed session is enough to remove the factor that a borrowed
 * session was supposed to stop.
 */
router.post("/2fa/disable", totpDisableRequestLimit, requireSession, async (req, res) => {
  const session = req.session!;
  if (!consumeRateLimit(`2fa:disable:${session.userId}`, 10, 15 * 60 * 1000)) {
    res.status(429).json({ error: "Too many attempts. Try again later." });
    return;
  }

  const body = DisableTotpSchema.safeParse(req.body);
  if (!body.success) {
    res.status(400).json({ error: "Invalid request" });
    return;
  }

  try {
    const db = await getDb();
    const rows = await db.query<{ password_hash: string }>(
      "SELECT password_hash FROM users WHERE id = ? AND site_id = ? LIMIT 1",
      [session.userId, session.siteId],
    );
    if (!rows[0] || !(await verifyPassword(body.data.password, rows[0].password_hash))) {
      await new Promise((r) => setTimeout(r, 300 + Math.random() * 200));
      res.status(401).json({ error: "Password is incorrect" });
      return;
    }
    /** The MFA policy must not be weakened by turning off the last factor. */
    const mfa = await import("../../lib/auth/mfa-policy.js");
    if ((await mfa.getMfaPolicy(session.siteId)).requiredRoles.includes(session.role) && (await mfa.secondFactorsOf(session.userId)).passkeys === 0) {
      res.status(409).json({ error: "Your role must use two-factor authentication. Add a passkey before turning off the authenticator app." });
      return;
    }
    mfa.forgetSecondFactors(session.userId);

    const { TotpUnavailableError, claimTotpStep, consumeRecoveryCode, disableTotp, getTotpState } = await import("../../lib/auth/totp-db.js");
    let state;
    try {
      state = await getTotpState(session.userId, session.siteId);
    } catch (err) {
      if (err instanceof TotpUnavailableError) {
        res.status(503).json({ error: "Two-factor state cannot be read" });
        return;
      }
      throw err;
    }
    if (state.enabled) {
      const supplied = body.data.code?.trim() ?? "";
      const { acceptedTotpStep } = await import("../../lib/auth/totp.js");
      const step = supplied ? acceptedTotpStep(state.secret ?? "", supplied) : null;
      const codeOk = step !== null
        ? await claimTotpStep(session.userId, session.siteId, step)
        : Boolean(supplied) && (await consumeRecoveryCode(session.userId, session.siteId, supplied));
      if (!codeOk) {
        res.status(401).json({ error: "Enter a current authentication code to turn this off" });
        return;
      }
    }

    /** Recovery codes stay while passkeys remain: they back those up too. */
    const { countPasskeys } = await import("../../lib/auth/webauthn/passkeys-db.js");
    const keepCodes = (await countPasskeys(session.userId, session.siteId).catch(() => 1)) > 0;
    const disabled = await disableTotp(session.userId, session.siteId, state.enabled, keepCodes);
    if (!disabled) {
      res.status(409).json({ error: "Two-factor authentication could not be changed" });
      return;
    }
    auditFromRequest(req, "auth.2fa_disabled");

    void import("../../lib/email/mail.js")
      .then((mail) =>
        mail.sendTemplateMail({
          to: session.email,
          key: "core.two-factor-disabled",
          values: { display_name: session.email },
        }),
      )
      .catch((err) => console.error("2FA notice failed:", err));

    res.json({ ok: true });
  } catch (err) {
    console.error("2FA disable error", err);
    res.status(500).json({ error: "Server error" });
  }
});

router.use(passkeyRoutes);
router.use("/oidc", oidcRoutes);
router.use("/saml", samlRoutes);
router.use("/identities", identityRoutes);
router.use("/frontend", frontendHandoffRoutes);

router.get("/sessions", requireSession, async (req, res) => {
  const session = req.session!;
  try {
    res.json({ sessions: await listDeviceSessions(session.userId, session.siteId, session.sid) });
  } catch (err) {
    console.error("Session list error", err);
    res.status(500).json({ error: "Server error" });
  }
});

router.delete("/sessions/:id", requireSession, async (req, res) => {
  const session = req.session!;
  const id = param(req.params.id);
  if (id === session.sid) {
    res.status(400).json({ error: "Use sign out to end the current session" });
    return;
  }
  const revoked = await revokeDeviceSession(id, session.userId, session.siteId);
  if (!revoked) { res.status(404).json({ error: "Session not found" }); return; }
  auditFromRequest(req, "auth.session_revoked", { target: id });
  res.json({ ok: true });
});

router.post("/sessions/revoke-others", requireSession, async (req, res) => {
  const session = req.session!;
  if (!session.sid) { res.status(409).json({ error: "Sign in again to manage device sessions" }); return; }
  const revoked = await revokeOtherDeviceSessions(session.sid, session.userId, session.siteId);
  auditFromRequest(req, "auth.other_sessions_revoked", { detail: `count=${revoked}` });
  res.json({ ok: true, revoked });
});

export default router;
