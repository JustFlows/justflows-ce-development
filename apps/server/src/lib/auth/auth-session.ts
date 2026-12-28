import { effectivePrimaryRole } from "./plugin-role-fallback.js";
import type { Request, Response } from "express";
import { getDb } from "../database/db.js";
import { logSafe } from "../security/log-safe.js";
import { getSession, setSessionCookie, type SessionPayload } from "./session.js";
import { isDeviceSessionActive } from "./device-sessions.js";
import { userCan } from "./access-policy.js";
import { sessionMatchesRequestSite } from "../tenancy/access.js";

/**
 * Invalidate every session token already issued for a user.
 *
 * Tokens are stateless, so this counter is the only revocation mechanism. Call
 * it on password change and on an explicit "sign out everywhere". Silently a
 * no-op if 0006_session_revocation has not been applied yet.
 */
export async function revokeUserSessions(userId: string, siteId: string): Promise<void> {
  try {
    const db = await getDb();
    await db.run(
      "UPDATE users SET token_version = COALESCE(token_version, 0) + 1 WHERE id = ? AND site_id = ?",
      [userId, siteId],
    );
  } catch (err) {
    console.error("[justflows] could not revoke sessions for user", JSON.stringify(logSafe(userId)), err);
  }
}

/** Load session from cookie and refresh role/email from the database. */
export async function resolveSession(req: Request, res: Response): Promise<SessionPayload | null> {
  const session = getSession(req);
  if (!session) return null;

  if (session.sid && !(await isDeviceSessionActive(session.sid, session.userId, session.siteId))) return null;

  try {
    const db = await getDb();
    type UserRow = { role: string; email: string; token_version?: number | null };

    // 0006_session_revocation adds token_version. If that migration has not run
    // — an upgrade where it failed, or a partially applied schema — the query
    // below errors and the catch would sign every user out. Fall back to the
    // pre-0006 shape instead: revocation is unavailable until the column exists,
    // but the site stays usable.
    let rows: UserRow[];
    try {
      rows = await db.query<UserRow>(
        "SELECT role, email, token_version FROM users WHERE id = ? AND site_id = ? LIMIT 1",
        [session.userId, session.siteId],
      );
    } catch {
      rows = await db.query<UserRow>(
        "SELECT role, email FROM users WHERE id = ? AND site_id = ? LIMIT 1",
        [session.userId, session.siteId],
      );
    }

    const user = rows[0];
    if (!user) return null;

    // The token is self-contained, so this counter is what makes a password
    // change or an explicit "sign out everywhere" take effect. Tokens issued
    // before the column existed carry no tv and are treated as version 0.
    // undefined means the column is absent (see the fallback above); treat that
    // as "revocation not available" rather than as version 0, so an existing
    // token carrying tv: 3 is not rejected while the migration is pending.
    const currentVersion = user.token_version === undefined ? null : Number(user.token_version ?? 0);
    if (currentVersion !== null && Number(session.tv ?? 0) !== currentVersion) return null;

    const role = await effectivePrimaryRole(session.siteId, user.role);
    /**
     * A shopper token never acts for staff: an account that became staff
     * after it signed in through a frontend client is refused, not elevated.
     * Only a staff token from the session handoff names staff.
     */
    if (session.fc) {
      const { isStaffAccount } = await import("./auth-surface.js");
      const staff = await isStaffAccount(role, session.userId, session.siteId);
      /** The middleware already limits an `st` token to its key's setting and its routes. */
      if (staff && !session.st) return null;
      return role !== session.role || user.email !== session.email
        ? { ...session, role, email: user.email, tv: currentVersion ?? session.tv ?? 0 }
        : session;
    }
    if (role !== session.role || user.email !== session.email) {
      setSessionCookie(res, {
        sid: session.sid,
        userId: session.userId,
        siteId: session.siteId,
        role,
        email: user.email,
        tv: currentVersion ?? session.tv ?? 0,
      });
      return { ...session, role, email: user.email, tv: currentVersion ?? session.tv ?? 0 };
    }

    return session;
  } catch {
    return null;
  }
}

/**
 * Whether ?preview=1 may show unpublished content. The session has to belong
 * to this site, and the caller needs content:update on the site as a whole.
 * An author, who can edit only their own content, uses a signed preview link.
 */
export async function isPreviewAllowed(req: Request, res: Response): Promise<boolean> {
  if (req.query.preview !== "1") return false;
  const session = await resolveSession(req, res);
  if (!session || !sessionMatchesRequestSite(session.siteId)) return false;
  return userCan(session, "content:update");
}
