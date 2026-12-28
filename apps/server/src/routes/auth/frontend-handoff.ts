// SPDX-License-Identifier: MIT

import { Router, type NextFunction, type Request, type Response } from "express";
import rateLimit from "express-rate-limit";
import { getDb } from "../../lib/database/db.js";
import { effectivePrimaryRole } from "../../lib/auth/plugin-role-fallback.js";
import { getApiKey } from "../../lib/auth/api-keys.js";
import { isStaffAccount } from "../../lib/auth/auth-surface.js";
import { resolveSession } from "../../lib/auth/auth-session.js";
import { extendDeviceSession, isDeviceSessionActive } from "../../lib/auth/device-sessions.js";
import { continueHandoff, handoffToken, startHandoff, takeHandoffCode } from "../../lib/auth/frontend-handoff.js";
import { renewShopperToken } from "../../lib/auth/frontend-shoppers.js";
import { publicOrigin } from "../../lib/ai/ai-settings.js";
import { auditContext, auditLog } from "../../lib/security/audit-log.js";
import { getSiteId } from "../../lib/settings/site-settings.js";
import { sendServerError } from "../../lib/http/send-error.js";

/**
 * The session handoff for frontend clients, mounted at `/api/auth/frontend`
 * (see lib/auth/frontend-handoff.ts and docs/AUTH.md):
 *
 * - `POST /handoff` (frontend's server): where to send the browser
 * - `GET /continue` (browser): back to the frontend with a one-time code
 * - `POST /token` (frontend's server): the code for a token
 *
 * And `POST /renew` (frontend's server): a fresh token for a shopper who is
 * still active.
 */
const router = Router();

function limit(perWindow: number) {
  return rateLimit({ windowMs: 15 * 60 * 1000, limit: perWindow, standardHeaders: true, legacyHeaders: false });
}

/** The answers name a person or carry a code, so no cache may keep them. */
function noStore(_req: Request, res: Response, next: NextFunction): void {
  res.set({ "Cache-Control": "private, no-store", "CDN-Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
  next();
}

router.use(noStore);

router.post("/handoff", limit(300), async (req, res) => {
  try {
    const client = req.frontendClient;
    const record = client ? await getApiKey(client.siteId, client.keyId) : null;
    if (!record) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const request = await startHandoff(record, body["returnUrl"], body["codeChallenge"]);
    if (!request) {
      res.status(400).json({ error: "returnUrl must be on the origin of the key's account page, and codeChallenge a SHA-256 PKCE challenge." });
      return;
    }
    res.json({ url: `${publicOrigin(req)}/api/auth/frontend/continue?request=${request}` });
  } catch (err) {
    sendServerError(res, "auth.frontend.handoff", err);
  }
});

router.get("/continue", limit(100), async (req, res) => {
  try {
    const siteId = await getSiteId();
    const session = req.frontendClient ? null : await resolveSession(req, res);
    const target = siteId
      ? await continueHandoff(siteId, req.query["request"], session, (who) => isStaffAccount(who.role, who.userId, who.siteId))
      : null;
    if (!target) {
      res.status(400).type("text/plain").send("This sign-in link is invalid or has expired. Go back and try again.");
      return;
    }
    res.redirect(303, target);
  } catch (err) {
    sendServerError(res, "auth.frontend.continue", err);
  }
});

router.post("/token", limit(300), async (req, res) => {
  try {
    const client = req.frontendClient;
    if (!client) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const refuse = () => res.status(400).json({ error: "This code is invalid or has expired.", code: "handoff_invalid" });
    const grant = await takeHandoffCode(client.siteId, client.keyId, body["code"], body["codeVerifier"]);
    if (!grant || !(await isDeviceSessionActive(grant.sessionId, grant.userId, client.siteId))) {
      refuse();
      return;
    }
    const rows = await (await getDb()).query<{ role: string; email: string; token_version?: number | null }>(
      "SELECT role, email, token_version FROM users WHERE id = ? AND site_id = ? LIMIT 1",
      [grant.userId, client.siteId],
    );
    const user = rows[0];
    if (!user) {
      refuse();
      return;
    }
    /** Read again: the role or the key's setting may have changed since the code was issued. */
    const role = await effectivePrimaryRole(client.siteId, user.role);
    const staff = await isStaffAccount(role, grant.userId, client.siteId);
    if (staff && !client.staff) {
      refuse();
      return;
    }
    const token = handoffToken(
      { sid: grant.sessionId, userId: grant.userId, siteId: client.siteId, role, email: user.email, tv: Number(user.token_version ?? 0) },
      client.keyId,
      grant.issuedAt,
      staff,
    );
    void auditLog({
      siteId: client.siteId,
      action: "auth.session_handoff",
      actorId: grant.userId,
      actorEmail: user.email,
      actorRole: role,
      ...auditContext(req),
      detail: `to frontend client ${client.name}`.slice(0, 200),
    });
    res.json({ ok: true, role, staff, ...token });
  } catch (err) {
    sendServerError(res, "auth.frontend.token", err);
  }
});

/**
 * The shopper's token again, with a new lifetime. A staff token is a guest
 * here (staffTokenAllowed), so it cannot be renewed; nor can a session cookie.
 */
router.post("/renew", limit(300), async (req, res) => {
  try {
    const client = req.frontendClient;
    const session = client ? await resolveSession(req, res) : null;
    if (!client || !session?.sid) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    const token = renewShopperToken(session, client.keyId);
    await extendDeviceSession(session.sid, session.userId, session.siteId, new Date(token.expiresAt));
    res.json({ ok: true, role: session.role, ...token });
  } catch (err) {
    sendServerError(res, "auth.frontend.renew", err);
  }
});

export default router;
