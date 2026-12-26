// SPDX-License-Identifier: MIT

import { randomBytes } from "node:crypto";
import { getDb } from "../database/db.js";
import { sqlTimestamp as sqlTime } from "../database/sql-time.js";
import { primarySiteOrigin } from "../email/email-asset-url.js";
import { sendTemplateMail } from "../email/mail.js";
import { auditLog } from "../security/audit-log.js";
import { logSafe } from "../security/log-safe.js";
import { frontendAccountLink } from "./frontend-shoppers.js";
import { hashResetToken } from "./password-reset-db.js";

/**
 * Member email confirmation (#413).
 *
 * With "Members confirm their email before they can sign in" on, a member who
 * registers gets a row in `email_confirmations` and an emailed link instead of
 * a session. The row is the pending state: sign-in is refused while it exists,
 * also after its link has expired, and it goes away when a link is used or a
 * password reset by email proves the address. Only the SHA-256 hash of the
 * link's token is stored, as with reset links. Accounts without a row (every
 * account made before the setting, by an administrator, a plugin, a guest
 * checkout or a social sign-in) are never held back.
 */

/** A confirm link stays valid for three days: people do not always read mail at once. */
export const EMAIL_CONFIRM_TTL_MINUTES = 3 * 24 * 60;

function appOrigin(): string {
  return (process.env.APP_URL ?? "").replace(/\/$/, "");
}

/**
 * The link the email carries. A frontend client's request gets its account
 * page (`action=confirm-email`). Otherwise it is the site's own sign-in page,
 * whose script reads the token and sends it: a mail scanner that only opens
 * the link confirms nothing.
 */
export function confirmLinkFor(token: string, origin = appOrigin()): string {
  return frontendAccountLink("confirm-email", token) ?? `${origin}/login?confirm=${encodeURIComponent(token)}`;
}

/** Replace the account's link with a new one. The account stays pending until a link is used. */
async function mintConfirmation(userId: string, siteId: string): Promise<string> {
  const db = await getDb();
  const token = randomBytes(32).toString("base64url");
  const now = new Date();
  const expiresAt = new Date(now.getTime() + EMAIL_CONFIRM_TTL_MINUTES * 60_000);
  await db.run("DELETE FROM email_confirmations WHERE user_id = ?", [userId]);
  await db.run(
    "INSERT INTO email_confirmations (user_id, site_id, token_hash, created_at, expires_at) VALUES (?, ?, ?, ?, ?)",
    [userId, siteId, hashResetToken(token), sqlTime(now), sqlTime(expiresAt)],
  );
  return token;
}

export interface ConfirmRecipient {
  id: string;
  siteId: string;
  email: string;
  displayName: string;
}

/**
 * Mark the account pending and mail its confirm link (`core.registration-confirm`).
 * Returns whether the email was handed to the mailer.
 */
export async function sendEmailConfirmation(user: ConfirmRecipient): Promise<boolean> {
  const token = await mintConfirmation(user.id, user.siteId);
  const link = confirmLinkFor(token, (await primarySiteOrigin(user.siteId)) ?? appOrigin());
  if (process.env.NODE_ENV === "development") {
    console.log(`\n[dev] email confirmation for ${logSafe(user.email)}:\n      ${logSafe(link, 2048)}\n`);
  }
  const result = await sendTemplateMail({
    to: user.email,
    key: "core.registration-confirm",
    values: { display_name: user.displayName || user.email, action_url: link },
    durations: { expiration: EMAIL_CONFIRM_TTL_MINUTES },
  });
  void auditLog({
    siteId: user.siteId,
    action: "auth.email_confirmation_sent",
    outcome: result.ok ? "success" : "failure",
    actorId: user.id,
    actorEmail: user.email,
    target: user.id,
    detail: result.ok ? "confirm link sent" : `confirm link could not be mailed: ${result.error}`,
  });
  return result.ok;
}

/** Whether this account still has to confirm its email. A missing table (migration not run) counts as no. */
export async function emailConfirmationPending(userId: string): Promise<boolean> {
  try {
    const db = await getDb();
    const rows = await db.query<{ user_id: string }>("SELECT user_id FROM email_confirmations WHERE user_id = ? LIMIT 1", [userId]);
    return rows.length > 0;
  } catch {
    return false;
  }
}

/**
 * Use a confirm link on `siteId`: the account is no longer pending. Returns
 * the account, or null for an unknown, used or expired token, or one made for
 * another site.
 */
export async function redeemEmailConfirmation(token: string, siteId: string): Promise<{ userId: string; siteId: string } | null> {
  if (typeof token !== "string" || token.length < 16 || token.length > 512) return null;
  const db = await getDb();
  const hash = hashResetToken(token);
  const rows = await db.query<{ user_id: string; site_id: string }>(
    "SELECT user_id, site_id FROM email_confirmations WHERE token_hash = ? AND site_id = ? AND expires_at > ? LIMIT 1",
    [hash, siteId, sqlTime(new Date())],
  );
  const row = rows[0];
  if (!row) return null;
  /** Only the request that removes the row confirms, so a link used twice at once confirms once. */
  const removed = await db.execute("DELETE FROM email_confirmations WHERE token_hash = ?", [hash]);
  if (removed === 0) return null;
  await markEmailConfirmed(db, String(row.user_id));
  return { userId: String(row.user_id), siteId: String(row.site_id) };
}

/**
 * Record when the address was proven, for the Users screen. A missing column
 * (migration 0078 not run) must not undo a confirmation that already happened.
 */
async function markEmailConfirmed(db: Awaited<ReturnType<typeof getDb>>, userId: string): Promise<void> {
  await db.run("UPDATE users SET email_confirmed_at = ? WHERE id = ?", [sqlTime(new Date()), userId]).catch(() => undefined);
}

/**
 * The address was proven another way (a password reset link reached the
 * mailbox). A pending account becomes confirmed; others are left as they are.
 */
export async function clearEmailConfirmation(userId: string): Promise<void> {
  try {
    const db = await getDb();
    const removed = await db.execute("DELETE FROM email_confirmations WHERE user_id = ?", [userId]);
    if (removed > 0) await markEmailConfirmed(db, userId);
  } catch {
    /** No table yet means nothing is pending. */
  }
}
