import type { NextFunction, Request, Response } from "express";
import { timingSafeEqual } from "node:crypto";
import { csrfTokenFor, getSession, syncCsrfCookie } from "../lib/auth/session.js";
import { logSafe } from "../lib/security/log-safe.js";

const CSRF_COOKIE = "jf_csrf";
const CSRF_HEADER = "x-csrf-token";

/**
 * Paths that run before a session exists, so there is nothing to bind a token
 * to. `/install` is guarded by blockIfInstalled and the first-run window;
 * `/auth/register` by the registration switch, a single-use form token and its
 * own rate limits. Login is no longer exempt — see below. `/signup` is the
 * public workspace form: it has
 * no session cookie to ride, and its own rate limit. `/mcp` authenticates only
 * by its Bearer header and never reads a cookie, so there is no ambient
 * credential to ride; a tokenless request must reach it to get the 401
 * challenge OAuth discovery starts from.
 */
const SKIP_PREFIXES = ["/auth/register", "/install", "/mcp", "/signup"];

/**
 * The identity provider posts the SAML response from its own site, so it cannot
 * send the admin CSRF header. The response is bound to a single-use request
 * this site stored, and the assertion signature is checked before any session
 * opens. Start, step-up, and settings stay on the normal CSRF check.
 */
const SAML_ACS = /^\/auth\/saml\/[a-z0-9][a-z0-9-]{0,57}\/acs$/;

/**
 * Sign in with Apple posts its answer from Apple's site (`form_post`), so it
 * cannot send the CSRF header either. The sealed flow cookie, its state, the
 * PKCE verifier and the ID token's nonce bind the answer to the browser that
 * started the sign-in (routes/auth/social.ts).
 */
const SOCIAL_CALLBACK = /^\/auth\/oidc\/social\/[a-z]{1,20}\/callback$/;

/**
 * A bearer-token request (the federated management API, `/api/manage/v1`)
 * carries no ambient credential a hostile page could ride, so CSRF does not
 * apply. A request that also presents a session cookie is a cookie request and
 * still needs the token.
 */
function isBearerRequestWithoutCookie(req: Request): boolean {
  return (
    /^Bearer\s+/i.test((req.headers.authorization as string | undefined) ?? "") &&
    !req.cookies?.jf_session
  );
}

function tokensMatch(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

export function csrfProtection(req: Request, res: Response, next: NextFunction): void {
  const method = req.method.toUpperCase();
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") {
    next();
    return;
  }

  const path = req.path;
  if (SKIP_PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`)) || SAML_ACS.test(path) || SOCIAL_CALLBACK.test(path)) {
    next();
    return;
  }

  if (isBearerRequestWithoutCookie(req)) {
    next();
    return;
  }

  const headerToken = req.headers[CSRF_HEADER];
  const session = getSession(req);

  if (typeof headerToken !== "string") {
    // Almost always a missing cookie rather than a hostile request: the admin
    // only attaches the header when it can read one. Re-issue so the retry
    // works, and say which case it was — the response cannot, since it is the
    // same 403 either way.
    if (session) syncCsrfCookie(req, res, session);
    console.warn(
      `[justflows] CSRF rejected (no x-csrf-token header): ${logSafe(req.method)} ${logSafe(req.path)}`,
    );
    res.status(403).json({ error: "Invalid CSRF token" });
    return;
  }

  // With a session, the token must be the one derived from it — a value an
  // attacker cannot compute even if they can plant a cookie on this domain.
  // Without one (login, logout), fall back to comparing the cookie, which is
  // all a pre-session request can offer, and which still forces the attacker
  // to be able to write a cookie rather than merely submit a form.
  const expected =
    session !== null
      ? csrfTokenFor(session.userId, Number(session.tv ?? 0))
      : (req.cookies?.[CSRF_COOKIE] as unknown);

  if (typeof expected !== "string" || !expected || !tokensMatch(expected, headerToken)) {
    // A stale token is the expected failure after sessions are revoked, since
    // the derivation includes the revocation counter. Put the cookie back in
    // step so the caller's next attempt succeeds; this request still fails,
    // because a token that no longer matches must not be honoured.
    if (session) syncCsrfCookie(req, res, session);
    console.warn(
      `[justflows] CSRF rejected (token mismatch): ${logSafe(req.method)} ${logSafe(req.path)}`,
    );
    res.status(403).json({ error: "Invalid CSRF token" });
    return;
  }

  next();
}
