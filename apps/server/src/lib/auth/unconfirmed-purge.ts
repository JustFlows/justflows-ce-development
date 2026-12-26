// SPDX-License-Identifier: MIT

import { getDb } from "../database/db.js";
import { sqlTimestamp } from "../database/sql-time.js";
import { registerCoreJob } from "../jobs/core-jobs.js";
import { auditLog } from "../security/audit-log.js";
import { getGeneralSettings } from "../settings/general-settings.js";
import { isStaffAccount } from "./auth-surface.js";
import { emitUserEvent } from "./users-admin.js";

/** Accounts removed per site in one run, so a large backlog is spread over days. */
export const UNCONFIRMED_PURGE_BATCH = 200;
export const UNCONFIRMED_PURGE_JOB = "auth.purge-unconfirmed";

/**
 * Remove accounts that registered while "Members confirm their email" was on
 * and still wait for their link after the site's "Remove unconfirmed accounts
 * after" days. Runs only on sites where both settings are on: with
 * confirmation off a waiting account can sign in, so it is left alone.
 *
 * Never touches staff, an account that has a session (it signed in at some
 * point), or one without a pending confirmation: confirmed accounts and
 * accounts made by an administrator, a plugin, a guest checkout or a social
 * sign-in have none. Each removal is deleted like any other account: audited
 * as `user.deleted` and announced to plugins, which clean up their own data.
 */
export async function purgeUnconfirmedAccounts(now: Date = new Date()): Promise<number> {
  const db = await getDb();
  const sites = await db.query<{ id: string }>("SELECT id FROM sites");
  let removed = 0;
  for (const site of sites) {
    const settings = await getGeneralSettings(site.id);
    const days = settings.membersRemoveUnconfirmedDays;
    if (!settings.membersConfirmEmail || days <= 0) continue;
    const cutoff = sqlTimestamp(new Date(now.getTime() - days * 86_400_000));
    const stale = await db
      .query<{ id: string; role: string }>(
        `SELECT u.id, u.role FROM users u
         JOIN email_confirmations ec ON ec.user_id = u.id
         WHERE u.site_id = ? AND ec.site_id = ? AND u.created_at < ?
           AND NOT EXISTS (SELECT 1 FROM user_sessions s WHERE s.user_id = u.id)
         ORDER BY u.created_at ASC LIMIT ${UNCONFIRMED_PURGE_BATCH}`,
        [site.id, site.id, cutoff],
      )
      .catch(() => []);
    for (const row of stale) {
      if (await isStaffAccount(row.role, row.id, site.id)) continue;
      const deleted = await db.execute("DELETE FROM users WHERE id = ? AND site_id = ?", [row.id, site.id]);
      if (deleted === 0) continue;
      await auditLog({
        siteId: site.id,
        action: "user.deleted",
        outcome: "success",
        target: row.id,
        detail: `unconfirmed for ${days} days`,
      });
      await emitUserEvent("user.deleted", row.id, site.id);
      removed += 1;
    }
  }
  return removed;
}

export function startUnconfirmedPurgeJob(): void {
  registerCoreJob({
    name: UNCONFIRMED_PURGE_JOB,
    schedule: "53 3 * * *",
    handler: async () => ({
      success: true,
      message: `Removed ${await purgeUnconfirmedAccounts()} unconfirmed accounts`,
    }),
  });
}
