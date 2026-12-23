import type { NextFunction, Request, Response } from "express";
import { getSession } from "../lib/auth/session.js";
import { getEffectiveAccess, holdsStaffCapability } from "../lib/auth/access-policy.js";
import { getAdminPathConfig } from "../lib/admin/admin-path.js";

/**
 * Gate for the /admin surface: a session is required, and a subscriber — who
 * has no admin capability at all, every admin route requires at least
 * contributor — is sent to the site instead of an empty dashboard full of
 * 403s.
 *
 * This is UX only, not the security boundary: every admin API route still
 * enforces its own role independently via `requireRole`, regardless of
 * whether a browser ever reaches this gate.
 */
export function adminAccessGate(req: Request, res: Response, next: NextFunction): void {
  // Static assets under /admin (JS, CSS, images) are not pages — never bounce
  // those, or the app shell itself fails to load.
  if (req.path.match(/\.\w+$/)) {
    next();
    return;
  }

  const session = getSession(req);
  if (!session) {
    // A CDN will cache this redirect. On a renamed admin path that is not in
    // the edge bypass list, the cached 302 sends every later sign-in back to
    // the login page, including one that just set a session cookie.
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("CDN-Cache-Control", "no-store");
    // Staff sign in under the admin path itself. The public /login is for
    // members and will not open a staff session once the path is moved.
    getAdminPathConfig()
      .then((config) => res.redirect(`${config.path}/login`))
      .catch(next);
    return;
  }
  if (session.role !== "subscriber") { next(); return; }
  getEffectiveAccess(session.userId, session.siteId, session.role)
    .then((access) => holdsStaffCapability(access.capabilities))
    .then((staff) => {
      if (staff) next();
      else res.redirect("/");
    })
    .catch(() => res.redirect("/"));
}
