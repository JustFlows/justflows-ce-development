// SPDX-License-Identifier: MIT

import { randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";
import { getDb } from "../database/db.js";
import { getGeneralSettings } from "../settings/general-settings.js";
import { isUniqueViolation } from "../database/unique-violation.js";
import { auditLog } from "../security/audit-log.js";
import { sqlTimestamp as now } from "../database/sql-time.js";
import { GUEST_PASSWORD_HASH, GUEST_PLACEHOLDER_DOMAIN, GUEST_ROLE, isPlaceholderEmail } from "./guest-role.js";
import { fullName, NAME_MAX_LENGTH, storedName } from "./person-name.js";

/**
 * Guest accounts.
 *
 * Someone who booked, bought, or asked for help without signing up is still a
 * person on the site, so they get a row in `users` instead of a name and email
 * kept only inside a plugin. A guest:
 *
 * - holds the stored role `guest`, which grants no capabilities;
 * - has no password (`GUEST_PASSWORD_HASH` never verifies), so cannot sign in
 *   with a password, a passkey, or single sign-on (`findLoginAccount` skips
 *   guests);
 * - does not count towards the `users` quota;
 * - becomes a normal account in the site's default role once the person proves
 *   the email is theirs, by finishing an emailed password link (forgot
 *   password, or registering with that email).
 *
 * Someone with only a name gets a placeholder address on the reserved
 * `.invalid` domain (RFC 2606), which mail is never sent to.
 */

export { GUEST_PASSWORD_HASH, GUEST_PLACEHOLDER_DOMAIN, GUEST_ROLE, isPlaceholderEmail };

export const EnsureGuestSchema = z
  .object({
    email: z.string().trim().toLowerCase().email().max(254).optional(),
    name: z.string().trim().max(120).optional(),
    /** The real name; together they stand in for `name`. */
    firstName: z.string().trim().max(NAME_MAX_LENGTH).optional(),
    lastName: z.string().trim().max(NAME_MAX_LENGTH).optional(),
  })
  .refine((input) => Boolean(input.email || input.name || input.firstName || input.lastName), { message: "A guest needs an email or a name." })
  .refine((input) => !input.email || !isPlaceholderEmail(input.email), { message: "That email address is reserved." });
export type EnsureGuestInput = z.infer<typeof EnsureGuestSchema>;

export interface GuestUser {
  id: string;
  email: string;
  username: string;
  displayName: string;
  role: string;
}

export type EnsureGuestResult =
  | { ok: true; user: GuestUser; created: boolean }
  | { ok: false; status: number; error: string };

export interface GuestActor {
  userId: string;
  role: string;
}

/** How many usernames are tried for one guest. */
const USERNAME_ATTEMPTS = 5;

/** A username from the address or name, made unique with a random suffix: `jane.doe-3fa9c1`. */
export function guestUsername(seed: string): string {
  const base = seed
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[-._]+|[-._]+$/g, "")
    .slice(0, 40);
  return `${base.length >= 2 ? base : "guest"}-${randomBytes(3).toString("hex")}`;
}

function toGuestUser(row: Record<string, unknown>): GuestUser {
  return {
    id: String(row.id),
    email: String(row.email),
    username: String(row.username),
    displayName: String(row.display_name ?? ""),
    role: String(row.role),
  };
}

async function findByEmail(siteId: string, email: string): Promise<GuestUser | null> {
  const db = await getDb();
  const row = (
    await db.query<Record<string, unknown>>(
      "SELECT id, email, username, display_name, role FROM users WHERE site_id = ? AND email = ? LIMIT 1",
      [siteId, email],
    )
  )[0];
  return row ? toGuestUser(row) : null;
}

async function emitUser(event: "user.created" | "user.updated", userId: string, siteId: string): Promise<void> {
  const { emitUserEvent } = await import("./users-admin.js");
  await emitUserEvent(event, userId, siteId);
}

/**
 * The account for this email, made as a guest when there is none. An existing
 * account, guest or not, is returned as it is: its name and role are never
 * changed here, so a booking cannot rename a member. Without an email a new
 * guest is made every time; keep its id. `source` is recorded in the audit log.
 */
export async function ensureGuestUser(
  siteId: string,
  input: { email?: string; name?: string; firstName?: string; lastName?: string },
  actor: GuestActor,
  source: string,
): Promise<EnsureGuestResult> {
  const parsed = EnsureGuestSchema.safeParse(input);
  if (!parsed.success) return { ok: false, status: 400, error: parsed.error.issues[0]?.message ?? "Invalid guest" };
  const { email } = parsed.data;
  const real = storedName({ first_name: parsed.data.firstName, last_name: parsed.data.lastName });
  const name = parsed.data.name || fullName(real).slice(0, 120);
  if (email) {
    const existing = await findByEmail(siteId, email);
    if (existing) return { ok: true, user: existing, created: false };
  }
  const id = randomUUID();
  const address = email ?? `${id}@${GUEST_PLACEHOLDER_DOMAIN}`;
  const displayName = name || (email ? email.split("@")[0]! : "Guest");
  const db = await getDb();
  let username = "";
  for (let attempt = 1; ; attempt += 1) {
    username = guestUsername(email ? email.split("@")[0]! : displayName);
    try {
      await db.run(
        `INSERT INTO users (id, site_id, email, username, display_name, password_hash, role, created_at, updated_at, first_name, last_name)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [id, siteId, address, username, displayName, GUEST_PASSWORD_HASH, GUEST_ROLE, now(), now(), real.firstName || null, real.lastName || null],
      );
      break;
    } catch (err) {
      /** Two requests for the same email at once: the other one made it. */
      const raced = email ? await findByEmail(siteId, email) : null;
      if (raced) return { ok: true, user: raced, created: false };
      /** The email is free, so the username was taken: thousands of guests can share its first part (`info`). */
      if (!isUniqueViolation(err) || attempt >= USERNAME_ATTEMPTS) throw err;
    }
  }
  void auditLog({
    siteId,
    action: "user.guest_created",
    actorId: actor.userId,
    actorRole: actor.role,
    target: id,
    detail: `guest account made by ${source}${email ? "" : " without an email"}`,
  });
  await emitUser("user.created", id, siteId);
  return { ok: true, user: { id, email: address, username, displayName, role: GUEST_ROLE }, created: true };
}

/**
 * Turn a guest into a normal account in the site's default role, once the
 * person proved the email is theirs. Does nothing for any other account.
 * Returns whether the account was a guest.
 */
export async function claimGuest(siteId: string, userId: string): Promise<boolean> {
  const { defaultRole } = await getGeneralSettings(siteId);
  const db = await getDb();
  const rows = await db.query<{ role: string }>(
    "SELECT role FROM users WHERE id = ? AND site_id = ? LIMIT 1",
    [userId, siteId],
  );
  if (rows[0]?.role !== GUEST_ROLE) return false;
  const role = defaultRole && defaultRole !== GUEST_ROLE ? defaultRole : "subscriber";
  await db.run(
    "UPDATE users SET role = ?, updated_at = ? WHERE id = ? AND site_id = ? AND role = ?",
    [role, now(), userId, siteId, GUEST_ROLE],
  );
  void auditLog({
    siteId,
    action: "user.guest_claimed",
    actorId: userId,
    actorRole: role,
    target: userId,
    detail: `guest account claimed by email; role=${role}`,
  });
  await emitUser("user.updated", userId, siteId);
  return true;
}
