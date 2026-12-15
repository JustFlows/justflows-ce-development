// SPDX-License-Identifier: MIT

import { z } from "zod";
import { getDb } from "../database/db.js";
import { sqlTimestamp as now } from "../database/sql-time.js";
import { isPlaceholderEmail } from "./guest-role.js";

/** A real address: the reserved `.invalid` guest placeholder is never set by hand. */
export const AccountEmailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .email("Enter a valid email address.")
  .max(254)
  .refine((email) => !isPlaceholderEmail(email), { message: "That email address is reserved." });

/** The same rule as sign-up. */
export const UsernameSchema = z
  .string()
  .trim()
  .min(2, "A username needs at least 2 characters.")
  .max(60)
  .regex(/^[a-zA-Z0-9._-]+$/, "Username may only contain letters, numbers, dots, underscores and hyphens");

export const EMAIL_TAKEN = "Another account on this site already uses that email.";
export const USERNAME_TAKEN = "Another account on this site already uses that username.";

export type IdentityConflict = { status: 409; error: string; field: "email" | "username" };

/**
 * Whether another account on the site already has this email or username.
 * Both are unique per site; the database refuses a duplicate too, so this
 * check is what gives staff a clear answer instead of a server error.
 * `exceptUserId` leaves the account being edited out.
 */
export async function findIdentityConflict(
  siteId: string,
  values: { email?: string; username?: string },
  exceptUserId = "",
): Promise<IdentityConflict | null> {
  const db = await getDb();
  /**
   * Only compare ids when there is one to skip: on PostgreSQL `id` is a UUID,
   * and `id <> ''` fails there instead of matching every row.
   */
  const except = exceptUserId ? " AND id <> ?" : "";
  const exceptParams = exceptUserId ? [exceptUserId] : [];
  if (values.email !== undefined) {
    const taken = await db.query<{ id: string }>(
      `SELECT id FROM users WHERE site_id = ? AND email = ?${except} LIMIT 1`,
      [siteId, values.email.toLowerCase(), ...exceptParams],
    );
    if (taken[0]) return { status: 409, error: EMAIL_TAKEN, field: "email" };
  }
  if (values.username !== undefined) {
    const taken = await db.query<{ id: string }>(
      `SELECT id FROM users WHERE site_id = ? AND LOWER(username) = ?${except} LIMIT 1`,
      [siteId, values.username.toLowerCase(), ...exceptParams],
    );
    if (taken[0]) return { status: 409, error: USERNAME_TAKEN, field: "username" };
  }
  return null;
}

/** Which unique key a failed write hit, from the driver's message. */
export function conflictFromError(err: unknown): IdentityConflict | null {
  const message = String((err as { message?: unknown })?.message ?? err);
  if (!/duplicate|unique/i.test(message)) return null;
  return /username/i.test(message)
    ? { status: 409, error: USERNAME_TAKEN, field: "username" }
    : { status: 409, error: EMAIL_TAKEN, field: "email" };
}

export interface IdentityChange {
  ok: true;
  /** The values before the change, for notices and the audit log. */
  before: { email: string; username: string; role: string; displayName: string };
  emailChanged: boolean;
  usernameChanged: boolean;
}

export type IdentityResult = IdentityChange | { ok: false; status: number; error: string; field?: "email" | "username" };

/**
 * Change the email and/or username of any account on a site, for staff.
 * Both are checked first and written together, so a taken value changes
 * nothing. Also refused when another account takes a value at the same
 * moment (the unique keys). A changed email drops password links sent to the
 * old address. Telling the old address and ending sessions is left to the
 * caller, which knows who made the change.
 */
export async function changeUserIdentity(
  siteId: string,
  userId: string,
  input: { email?: string; username?: string },
): Promise<IdentityResult> {
  /** Nothing asked for: no lookup, nothing changed. */
  if (input.email === undefined && input.username === undefined) {
    return { ok: true, before: { email: "", username: "", role: "", displayName: "" }, emailChanged: false, usernameChanged: false };
  }
  let email: string | undefined;
  let username: string | undefined;
  if (input.email !== undefined) {
    const parsed = AccountEmailSchema.safeParse(input.email);
    if (!parsed.success) return { ok: false, status: 400, error: parsed.error.issues[0]?.message ?? "Enter a valid email address.", field: "email" };
    email = parsed.data;
  }
  if (input.username !== undefined) {
    const parsed = UsernameSchema.safeParse(input.username);
    if (!parsed.success) return { ok: false, status: 400, error: parsed.error.issues[0]?.message ?? "Enter a valid username.", field: "username" };
    username = parsed.data;
  }
  const db = await getDb();
  const row = (
    await db.query<{ email: string; username: string; role: string; display_name: string | null }>(
      "SELECT email, username, role, display_name FROM users WHERE id = ? AND site_id = ? LIMIT 1",
      [userId, siteId],
    )
  )[0];
  if (!row) return { ok: false, status: 404, error: "User not found" };
  const before = { email: String(row.email), username: String(row.username), role: String(row.role), displayName: String(row.display_name ?? "") };
  const emailChanged = email !== undefined && email !== before.email.toLowerCase();
  /** A username differing only in case is still a change: it is shown as typed. */
  const usernameChanged = username !== undefined && username !== before.username;
  if (!emailChanged && !usernameChanged) return { ok: true, before, emailChanged, usernameChanged };

  const conflict = await findIdentityConflict(
    siteId,
    {
      ...(emailChanged ? { email } : {}),
      ...(usernameChanged && username!.toLowerCase() !== before.username.toLowerCase() ? { username } : {}),
    },
    userId,
  );
  if (conflict) return { ok: false, ...conflict };

  const fields: string[] = [];
  const values: string[] = [];
  if (emailChanged) {
    fields.push("email = ?");
    values.push(email!);
  }
  if (usernameChanged) {
    fields.push("username = ?");
    values.push(username!);
  }
  try {
    await db.run(`UPDATE users SET ${fields.join(", ")}, updated_at = ? WHERE id = ? AND site_id = ?`, [...values, now(), userId, siteId]);
  } catch (err) {
    const raced = conflictFromError(err);
    if (raced) return { ok: false, ...raced };
    throw err;
  }
  if (emailChanged) {
    const { clearUserResets } = await import("./password-reset-db.js");
    await clearUserResets(userId, siteId);
  }
  return { ok: true, before, emailChanged, usernameChanged };
}
