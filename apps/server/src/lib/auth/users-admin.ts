// SPDX-License-Identifier: MIT

import { randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";
import { validBirthDate } from "../account/personal.js";
import { getDb, type DbClient } from "../database/db.js";
import { hashPassword } from "./password.js";
import { getGeneralSettings } from "../settings/general-settings.js";
import { isAssignableRole, listAssignableRoles } from "./assignable-roles.js";
import { STORED_ROLE_ID } from "./rbac.js";
import { PasswordSchema } from "./password-policy.js";
import { revokeUserSessions } from "./auth-session.js";
import { auditLog } from "../security/audit-log.js";
import {
  customRoleCapabilities,
  delegationAuthority,
  exceedsAuthority,
  roleCapabilitiesToDelegate,
  type DelegatingActor,
  type DelegationAuthority,
} from "./delegation.js";
import {
  availableCapabilityDefinitions,
  CAPABILITY_ID_PATTERN,
  capabilitiesOfRoles,
  getEffectiveAccess,
  listAdditionalRoles,
} from "./access-policy.js";
import { sqlTimestamp as now } from "../database/sql-time.js";
import { GUEST_ROLE, isPlaceholderEmail } from "./guest-role.js";
import { NAME_MAX_LENGTH, nameOf, renamed, storedName, type PersonName } from "./person-name.js";

/**
 * Shared user administration behind both `routes/users.ts` (cookie auth) and
 * the federated management API. Covers the CRUD subset the management API
 * federates — list, read, create, update (role / access policy / display
 * name), delete — with the last-administrator floor and audit-logging intact.
 * Invitations, password resets and GDPR export/erase stay route-only.
 */

export interface UserAdminActor extends DelegatingActor {
  ip?: string | null;
  userAgent?: string | null;
}

export interface UserAdminResult {
  status: number;
  body: unknown;
}

const BEYOND_AUTHORITY = { status: 403, body: { error: "You cannot give access you don't have yourself" } };

/**
 * Whether the patch names an email or username other than the stored one,
 * so a form that sends the unchanged values back is not refused.
 */
async function identityWouldChange(
  db: DbClient,
  siteId: string,
  userId: string,
  patch: { email?: string; username?: string },
): Promise<boolean> {
  const row = (
    await db.query<{ email: string; username: string }>(
      "SELECT email, username FROM users WHERE id = ? AND site_id = ? LIMIT 1",
      [userId, siteId],
    )
  )[0];
  if (!row) return true;
  if (patch.email !== undefined && patch.email.trim().toLowerCase() !== row.email.toLowerCase()) return true;
  return patch.username !== undefined && patch.username.trim() !== row.username;
}

/**
 * True when the target holds access the actor could not hand out. Whoever
 * changes a user's email can reset that user's password, and deleting is
 * as final, so both need the same ceiling as giving the access would. The
 * site's default role counts as held, as it does when it is assigned.
 */
async function outranksActor(
  authority: DelegationAuthority,
  db: DbClient,
  siteId: string,
  targetUserId: string,
  targetRole: string,
): Promise<boolean> {
  if (authority.unrestricted) return false;
  if (targetRole === "administrator") return true;
  const current = await getEffectiveAccess(targetUserId, siteId, targetRole, db);
  const primary = current.roleId !== current.roles[0]
    ? await customRoleCapabilities(db, siteId, current.roleId)
    : await roleCapabilitiesToDelegate(authority, targetRole);
  return exceedsAuthority(authority, [
    ...primary,
    ...(await capabilitiesOfRoles(current.additionalRoles)),
    ...(current.policy.grants ?? []),
  ]);
}

export async function emitUserEvent(
  event: "user.created" | "user.updated" | "user.deleted",
  userId: string,
  siteId: string,
): Promise<void> {
  const { getRuntimeHooks } = await import("../plugins/plugin-runtime.js");
  await getRuntimeHooks().dispatchAction(event, { userId }, { siteId, source: "http" });
}

/** Administrators left on the site — the floor the CRUD guards check against. */
/**
 * After staff changed an account's email: log it, end the account's sessions
 * (not the actor's own, when they changed their own address), and tell the
 * old address, so a change nobody asked for does not go unnoticed. A guest
 * has no sign-in and its old address may be a placeholder: nothing to end
 * or tell.
 */
async function afterEmailChange(
  actor: UserAdminActor,
  targetUserId: string,
  changed: { email: string; role: string; displayName: string },
): Promise<void> {
  const guest = changed.role === "guest";
  audit(actor, "user.email_changed", targetUserId, guest ? "guest account email changed by staff" : "account email changed by staff");
  if (guest) return;
  if (targetUserId !== actor.userId) await revokeUserSessions(targetUserId, actor.siteId);
  if (isPlaceholderEmail(changed.email)) return;
  void import("../email/mail.js")
    .then((mail) =>
      mail.sendTemplateMail({
        to: changed.email,
        key: "core.security-alert",
        values: {
          display_name: changed.displayName || changed.email,
          alert: "The email address on your account was changed by a site administrator, so this address no longer signs in. If you did not ask for this, contact the site.",
        },
      }),
    )
    .catch((err) => console.error("Email-change notice failed:", err));
}

export async function countAdministrators(db: DbClient, siteId: string): Promise<number> {
  const rows = await db.query<{ count: number | string }>(
    "SELECT COUNT(*) as count FROM users WHERE site_id = ? AND role = 'administrator'",
    [siteId],
  );
  return Number(rows[0]?.count ?? 0);
}

function audit(
  actor: UserAdminActor,
  action: "user.created" | "user.role_changed" | "user.access_changed" | "user.deleted" | "user.email_changed" | "user.name_changed" | "user.username_changed",
  target: string,
  detail?: string,
): void {
  void auditLog({
    siteId: actor.siteId,
    action,
    // Empty when a visitor creates their own account through a plugin (a checkout, say): no actor.
    actorId: actor.userId || null,
    actorRole: actor.role,
    ip: actor.ip ?? null,
    userAgent: actor.userAgent ?? null,
    target,
    detail: detail ?? null,
  });
}

export async function listUsers(siteId: string): Promise<Record<string, unknown>[]> {
  const db = await getDb();
  const users = await db.query<Record<string, unknown>>(
    "SELECT id, email, username, display_name, role, created_at FROM users WHERE site_id = ? ORDER BY created_at ASC",
    [siteId],
  );
  return withEmailStatus(db, siteId, await withAdditionalRoles(db, siteId, users));
}

/**
 * Marks each user that still waits for its confirm link with
 * `emailUnconfirmed: true` (others get false). A missing table counts as none.
 */
async function withEmailStatus(
  db: DbClient,
  siteId: string,
  users: Record<string, unknown>[],
  onlyUserIds?: string[],
): Promise<Record<string, unknown>[]> {
  if (users.length === 0) return users;
  const pending = await db
    .query<{ user_id: string }>(
      onlyUserIds
        ? `SELECT user_id FROM email_confirmations WHERE site_id = ? AND user_id IN (${onlyUserIds.map(() => "?").join(", ")})`
        : "SELECT user_id FROM email_confirmations WHERE site_id = ?",
      onlyUserIds ? [siteId, ...onlyUserIds] : [siteId],
    )
    .catch(() => []);
  const ids = new Set(pending.map((row) => String(row.user_id)));
  return users.map((user) => ({ ...user, emailUnconfirmed: ids.has(String(user.id)) }));
}

/** The SQL condition for accounts that still wait for their confirm link. */
const UNCONFIRMED_CONDITION = "id IN (SELECT user_id FROM email_confirmations WHERE site_id = ?)";

/** Adds each user's additional roles (never administrator, never the primary role again). */
async function withAdditionalRoles(
  db: DbClient,
  siteId: string,
  users: Record<string, unknown>[],
  onlyUserIds?: string[],
): Promise<Record<string, unknown>[]> {
  if (onlyUserIds && onlyUserIds.length === 0) return users;
  const extra = await db
    .query<{ user_id: string; role: string }>(
      onlyUserIds
        ? `SELECT user_id, role FROM user_additional_roles WHERE site_id = ? AND user_id IN (${onlyUserIds.map(() => "?").join(", ")}) ORDER BY role`
        : "SELECT user_id, role FROM user_additional_roles WHERE site_id = ? ORDER BY role",
      onlyUserIds ? [siteId, ...onlyUserIds] : [siteId],
    )
    .catch(() => []);
  const byUser = new Map<string, string[]>();
  for (const row of extra) {
    if (row.role === "administrator") continue;
    byUser.set(String(row.user_id), [...(byUser.get(String(row.user_id)) ?? []), String(row.role)]);
  }
  return users.map((user) => ({
    ...user,
    additionalRoles: (byUser.get(String(user.id)) ?? []).filter((role) => role !== user.role),
  }));
}

export interface ListUsersPageQuery {
  /** From 1; clamped to the last page. */
  page?: number;
  /** Rows per page, 1–200 (default 50). */
  pageSize?: number;
  /** Include guest accounts (no sign-in yet). Off by default, as in the Users screen. */
  guests?: boolean;
  /** Only users with this primary role. */
  role?: string;
  /** Only accounts that registered but have not confirmed their email yet. */
  unconfirmed?: boolean;
  /** Every word must appear in the email, username or display name (case-insensitive). */
  search?: string;
}

export interface UsersPage {
  users: Record<string, unknown>[];
  /** Users matching the filters. */
  total: number;
  page: number;
  pageSize: number;
  /** Guest accounts matching the role and search filters, whether shown or not: the Users screen's "Show guests" count. */
  guests: number;
  /** Unconfirmed accounts matching the role and search filters, whether shown or not: the "Unconfirmed" filter's count. */
  unconfirmed: number;
}

/**
 * The list query from request params: `page`, `pageSize` (or `limit`),
 * `guests=1`, `unconfirmed=1`, `role`, `q`. Null when `page` is absent, so callers keep the
 * old, unpaged response.
 */
export function usersPageQuery(params: Record<string, unknown>): ListUsersPageQuery | null {
  const one = (value: unknown) => (typeof value === "string" ? value : undefined);
  const page = one(params.page);
  if (page === undefined) return null;
  const role = one(params.role)?.trim();
  return {
    page: Number(page),
    pageSize: Number(one(params.pageSize) ?? one(params.limit) ?? 50),
    guests: ["1", "true"].includes(one(params.guests) ?? ""),
    unconfirmed: ["1", "true"].includes(one(params.unconfirmed) ?? ""),
    ...(role ? { role } : {}),
    search: one(params.q) ?? "",
  };
}

/** LIKE pattern for `text` with `!` as the ESCAPE character, so `%` and `_` match themselves. */
function containsPattern(text: string): string {
  return `%${text.toLowerCase().replace(/[!%_]/g, (char) => `!${char}`)}%`;
}

/**
 * One page of the site's users, oldest first, with the filters run in SQL so
 * `total` is exact. Guests are left out unless `guests` is set; `guests` in
 * the result always counts them.
 */
export async function listUsersPage(siteId: string, query: ListUsersPageQuery = {}): Promise<UsersPage> {
  const db = await getDb();
  const pageSize = Math.min(Math.max(Math.trunc(Number(query.pageSize ?? 50)) || 50, 1), 200);
  const where = ["site_id = ?"];
  const params: Array<string | number> = [siteId];
  if (query.role) {
    where.push("role = ?");
    params.push(query.role);
  }
  const words = (query.search ?? "").trim().slice(0, 100).split(/\s+/).filter(Boolean).slice(0, 8);
  for (const word of words) {
    where.push("(LOWER(email) LIKE ? ESCAPE '!' OR LOWER(username) LIKE ? ESCAPE '!' OR LOWER(display_name) LIKE ? ESCAPE '!' OR LOWER(first_name) LIKE ? ESCAPE '!' OR LOWER(last_name) LIKE ? ESCAPE '!')");
    const pattern = containsPattern(word);
    params.push(pattern, pattern, pattern, pattern, pattern);
  }
  const filtered = where.join(" AND ");
  const narrowed = query.unconfirmed ? `${filtered} AND ${UNCONFIRMED_CONDITION}` : filtered;
  const narrowedParams = query.unconfirmed ? [...params, siteId] : params;
  const shown = query.guests ? narrowed : `${narrowed} AND role <> ?`;
  const shownParams = query.guests ? narrowedParams : [...narrowedParams, GUEST_ROLE];
  const [countRows, guestRows, unconfirmedRows] = await Promise.all([
    db.query<{ total: number | string }>(`SELECT COUNT(*) AS total FROM users WHERE ${shown}`, shownParams),
    db.query<{ total: number | string }>(`SELECT COUNT(*) AS total FROM users WHERE ${filtered} AND role = ?`, [...params, GUEST_ROLE]),
    db
      .query<{ total: number | string }>(`SELECT COUNT(*) AS total FROM users WHERE ${filtered} AND ${UNCONFIRMED_CONDITION}`, [...params, siteId])
      .catch(() => [{ total: 0 }]),
  ]);
  const total = Number(countRows[0]?.total ?? 0);
  const lastPage = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(Math.max(Math.trunc(Number(query.page ?? 1)) || 1, 1), lastPage);
  const rows = await db.query<Record<string, unknown>>(
    `SELECT id, email, username, display_name, role, created_at FROM users WHERE ${shown} ORDER BY created_at ASC, id ASC LIMIT ? OFFSET ?`,
    [...shownParams, pageSize, (page - 1) * pageSize],
  );
  const ids = rows.map((row) => String(row.id));
  const users = await withEmailStatus(db, siteId, await withAdditionalRoles(db, siteId, rows, ids), ids);
  return {
    users,
    total,
    page,
    pageSize,
    guests: Number(guestRows[0]?.total ?? 0),
    unconfirmed: Number(unconfirmedRows[0]?.total ?? 0),
  };
}

/**
 * Additional roles must be built-in or plugin-registered roles (custom access
 * roles live in the access policy instead) and never administrator — admin
 * rights come only from the primary role, which every role check reads.
 */
async function validateAdditionalRoles(roles: readonly string[]): Promise<string | null> {
  const assignable = new Set((await listAssignableRoles()).map((entry) => entry.id));
  for (const role of roles) {
    if (role === "administrator") return "Administrator can only be a primary role";
    if (!assignable.has(role)) return "Unknown role";
  }
  return null;
}

async function writeAdditionalRoles(
  db: DbClient,
  siteId: string,
  userId: string,
  roles: readonly string[],
): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.run("DELETE FROM user_additional_roles WHERE user_id = ? AND site_id = ?", [userId, siteId]);
    for (const role of roles) {
      await tx.run(
        "INSERT INTO user_additional_roles (user_id, site_id, role, created_at) VALUES (?, ?, ?, ?)",
        [userId, siteId, role, now()],
      );
    }
  });
}

export interface UserDetailOptions {
  /**
   * Include the user's recent audit trail. The trail holds IP addresses, so
   * only administrators may see it — the same rule as GET /api/audit.
   */
  includeActivity?: boolean;
}

/** A detail section that fails (pending migration, dialect quirk) is empty, not a failed page. */
async function optionalQuery<T>(db: DbClient, sql: string, params: string[]): Promise<T[]> {
  try {
    return await db.query<T>(sql, params);
  } catch {
    return [];
  }
}

export async function getUserWithAccess(
  siteId: string,
  userId: string,
  options: UserDetailOptions = {},
): Promise<UserAdminResult> {
  const db = await getDb();
  const rows = await db.query<Record<string, unknown>>(
    "SELECT id, email, username, display_name, first_name, last_name, birth_date, role, created_at, updated_at, totp_confirmed_at FROM users WHERE id = ? AND site_id = ? LIMIT 1",
    [userId, siteId],
  );
  if (!rows[0]) return { status: 404, body: { error: "User not found" } };
  const row = rows[0] as Record<string, unknown> & { id: string; role: string };
  const access = await getEffectiveAccess(row.id, siteId, row.role, db);

  const statusCounts = await optionalQuery<{ status: string; count: number | string }>(
    db,
    "SELECT status, COUNT(*) AS count FROM content WHERE site_id = ? AND author_id = ? AND trashed_at IS NULL GROUP BY status",
    [siteId, row.id],
  );
  const contentByStatus = Object.fromEntries(statusCounts.map((entry) => [String(entry.status), Number(entry.count)]));
  const recentContent = await optionalQuery<Record<string, unknown>>(
    db,
    "SELECT id, type, title, status, updated_at FROM content WHERE site_id = ? AND author_id = ? AND trashed_at IS NULL ORDER BY updated_at DESC LIMIT 10",
    [siteId, row.id],
  );
  const passkeyCount = await optionalQuery<{ count: number | string }>(
    db,
    "SELECT COUNT(*) AS count FROM webauthn_credentials WHERE user_id = ? AND site_id = ?",
    [row.id, siteId],
  );
  const emailRows = await optionalQuery<{ email_confirmed_at: unknown; link_sent_at: unknown; link_expires_at: unknown }>(
    db,
    "SELECT u.email_confirmed_at, ec.created_at AS link_sent_at, ec.expires_at AS link_expires_at FROM users u LEFT JOIN email_confirmations ec ON ec.user_id = u.id WHERE u.id = ? AND u.site_id = ? LIMIT 1",
    [row.id, siteId],
  );
  const recentActivity = options.includeActivity
    ? await optionalQuery<Record<string, unknown>>(
        db,
        "SELECT id, occurred_at, action, outcome, target, ip FROM audit_log WHERE site_id = ? AND actor_id = ? ORDER BY occurred_at DESC LIMIT 20",
        [siteId, row.id],
      )
    : undefined;

  return {
    status: 200,
    body: {
      user: {
        // Listed explicitly: the row also carries the TOTP column, and the
        // secret-adjacent state is reported only as a boolean.
        id: row.id,
        email: row.email,
        username: row.username,
        display_name: row.display_name,
        first_name: row.first_name ?? null,
        last_name: row.last_name ?? null,
        birth_date: row.birth_date ? String(row.birth_date) : null,
        role: row.role,
        created_at: row.created_at,
        updated_at: row.updated_at ?? null,
        twoFactorEnabled: row.totp_confirmed_at != null,
        passkeys: Number(passkeyCount[0]?.count ?? 0),
        emailConfirmation: emailConfirmationOf(emailRows[0]),
        roleId: access.roleId,
        additionalRoles: access.additionalRoles,
        accessPolicy: access.policy,
        effectiveCapabilities: access.capabilities,
        content: {
          total: Object.values(contentByStatus).reduce((sum, count) => sum + count, 0),
          byStatus: contentByStatus,
          recent: recentContent.map((item) => ({
            id: String(item.id),
            type: String(item.type),
            title: String(item.title),
            status: String(item.status),
            updatedAt: item.updated_at == null ? null : String(item.updated_at),
          })),
        },
        ...(recentActivity && {
          recentActivity: recentActivity.map((entry) => ({
            id: String(entry.id),
            occurredAt: String(entry.occurred_at ?? ""),
            action: String(entry.action),
            outcome: String(entry.outcome ?? "success"),
            target: entry.target == null ? null : String(entry.target),
            ip: entry.ip == null ? null : String(entry.ip),
          })),
        }),
      },
    },
  };
}

/**
 * Where the account stands with "Members confirm their email":
 * `unconfirmed` while it waits for its link, `confirmed` once a link (or a
 * password reset link) was used, `not_required` for accounts that never had
 * to confirm.
 */
export interface EmailConfirmationState {
  status: "unconfirmed" | "confirmed" | "not_required";
  confirmedAt: string | null;
  /** When the latest link was sent; a new link replaces the old one. */
  linkSentAt: string | null;
  linkExpiresAt: string | null;
}

function emailConfirmationOf(
  row: { email_confirmed_at: unknown; link_sent_at: unknown; link_expires_at: unknown } | undefined,
): EmailConfirmationState {
  const text = (value: unknown) => (value == null ? null : value instanceof Date ? value.toISOString() : String(value));
  const linkSentAt = text(row?.link_sent_at);
  const confirmedAt = text(row?.email_confirmed_at);
  return {
    status: linkSentAt ? "unconfirmed" : confirmedAt ? "confirmed" : "not_required",
    confirmedAt,
    linkSentAt,
    linkExpiresAt: text(row?.link_expires_at),
  };
}

export const CreateUserSchema = z.object({
  email: z.string().email(),
  username: z.string().min(2).max(60),
  displayName: z.string().min(1),
  /** The real name, next to the display name others see; see person-name.ts. */
  firstName: z.string().trim().max(NAME_MAX_LENGTH).optional(),
  lastName: z.string().trim().max(NAME_MAX_LENGTH).optional(),
  password: PasswordSchema,
  role: z.string().regex(STORED_ROLE_ID).optional(),
});
export type CreateUserInput = z.infer<typeof CreateUserSchema>;

/** Management API: without a password the person chooses their own by email. */
export const ManageCreateUserSchema = CreateUserSchema.partial({ password: true });
export type ManageCreateUserInput = z.infer<typeof ManageCreateUserSchema>;

/**
 * Create a user for the management API. With a password this is `createUser`.
 * Without one the account gets a random password nobody sees, and the person
 * is emailed a single-use link to choose theirs, so a caller such as an AI
 * agent never handles a credential. A mail that could not be sent is reported
 * on the created user instead of failing the request.
 */
export async function createManagedUser(
  input: ManageCreateUserInput,
  actor: UserAdminActor,
): Promise<UserAdminResult> {
  const { password, ...account } = input;
  if (password !== undefined) return createUser({ ...account, password }, actor);
  const result = await createUser({ ...account, password: randomBytes(32).toString("base64url") }, actor);
  if (result.status !== 201) return result;
  const created = result.body as { id: string };
  const { sendPasswordSetup } = await import("./password-reset.js");
  const mail = await sendPasswordSetup(actor.siteId, created.id, { userId: actor.userId, role: actor.role });
  return {
    status: 201,
    body: {
      ...created,
      setupEmail: mail.ok ? { sent: true, expiresAt: mail.expiresAt } : { sent: false, error: mail.error },
    },
  };
}

export async function createUser(
  input: CreateUserInput,
  actor: UserAdminActor,
): Promise<UserAdminResult> {
  const { email, username, displayName, password } = input;
  const name = storedName({ first_name: input.firstName, last_name: input.lastName });
  const general = await getGeneralSettings(actor.siteId);
  const role = input.role ?? general.defaultRole;
  if (!(await isAssignableRole(role))) {
    return { status: 400, body: { error: "Unknown role" } };
  }
  const authority = await delegationAuthority(actor, await getDb());
  if (!authority.unrestricted && (role === "administrator" || exceedsAuthority(authority, await roleCapabilitiesToDelegate(authority, role)))) {
    return BEYOND_AUTHORITY;
  }
  const { conflictFromError, findIdentityConflict } = await import("./user-identity.js");
  const conflict = await findIdentityConflict(actor.siteId, { email, username });
  if (conflict) return { status: conflict.status, body: { error: conflict.error, field: conflict.field } };
  const { enforceQuota } = await import("../tenancy/quotas.js");
  const quota = await enforceQuota("users", actor.siteId, 1);
  if (quota) return { status: quota.status, body: { error: quota.error, code: quota.code, meter: quota.meter } };
  const passwordHash = await hashPassword(password);
  const id = randomUUID();
  try {
    await (
      await getDb()
    ).run(
      `INSERT INTO users (id, site_id, email, username, display_name, password_hash, role, created_at, updated_at, first_name, last_name)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, actor.siteId, email.toLowerCase(), username, displayName, passwordHash, role, now(), now(), name.firstName || null, name.lastName || null],
    );
  } catch (err) {
    /** Another account took the email or username at the same moment. */
    const raced = conflictFromError(err);
    if (raced) return { status: raced.status, body: { error: raced.error, field: raced.field } };
    throw err;
  }
  audit(actor, "user.created", id, `role=${role}`);
  await emitUserEvent("user.created", id, actor.siteId);
  return { status: 201, body: { id, email, username, displayName, role } };
}

export const PatchUserSchema = z.object({
  role: z.string().regex(STORED_ROLE_ID).optional(),
  roleId: z.string().min(1).max(80).optional(),
  grants: z.array(z.string().regex(CAPABILITY_ID_PATTERN)).max(250).optional(),
  denies: z.array(z.string().regex(CAPABILITY_ID_PATTERN)).max(250).optional(),
  scopes: z
    .record(
      z.string().regex(CAPABILITY_ID_PATTERN),
      z.object({
        siteIds: z.array(z.string().uuid()).max(50).optional(),
        contentTypes: z.array(z.string().regex(/^[a-z][a-z0-9-]{0,59}$/)).max(50).optional(),
        locales: z.array(z.string().regex(/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/)).max(50).optional(),
        ownership: z.enum(["any", "self"]).optional(),
      }),
    )
    .optional(),
  displayName: z.string().min(1).optional(),
  /** The real name; the display name follows it unless the person shows another one. Empty removes it. */
  firstName: z.string().trim().max(NAME_MAX_LENGTH).optional(),
  lastName: z.string().trim().max(NAME_MAX_LENGTH).optional(),
  /** Any account's sign-in email; see changeUserIdentity(). Administrators' only by an administrator. */
  email: z.string().max(254).optional(),
  /** Any account's username, unique on the site; see changeUserIdentity(). */
  username: z.string().max(60).optional(),
  /** Date of birth, YYYY-MM-DD, or null to remove it. Checked again by validBirthDate(). */
  birthDate: z.string().max(10).nullable().optional(),
  /** Replaces the user's additional roles. See validateAdditionalRoles(). */
  additionalRoles: z.array(z.string().regex(STORED_ROLE_ID)).max(20).optional(),
});
export type PatchUserInput = z.infer<typeof PatchUserSchema>;

export async function updateUser(
  targetUserId: string,
  patch: PatchUserInput,
  actor: UserAdminActor,
): Promise<UserAdminResult> {
  const { role, roleId, grants, denies, scopes, displayName, additionalRoles } = patch;
  const birthDate = patch.birthDate === undefined ? undefined : validBirthDate(patch.birthDate);
  if (patch.birthDate !== undefined && birthDate === undefined) return { status: 400, body: { error: "Enter a date of birth as a real date, not in the future." } };
  const db = await getDb();

  const policyChanged =
    roleId !== undefined || grants !== undefined || denies !== undefined || scopes !== undefined;
  const accessChanged = policyChanged || additionalRoles !== undefined;
  const selfChange = accessChanged && targetUserId === actor.userId;
  if (selfChange && policyChanged) {
    return { status: 400, body: { error: "You cannot change your own access policy" } };
  }
  // Your own additional roles may change as long as that grants nothing you
  // can't already do — an administrator can add Customer to themselves; a
  // users:manage custom role can't hand itself editor.
  if (selfChange && additionalRoles) {
    const current = await getEffectiveAccess(targetUserId, actor.siteId, actor.role, db);
    const held = new Set<string>(current.capabilities);
    if ((await capabilitiesOfRoles(additionalRoles)).some((capability) => !held.has(capability))) {
      return { status: 400, body: { error: "You cannot give yourself access you don't already have" } };
    }
  }
  if (accessChanged) {
    const available = new Set((await availableCapabilityDefinitions()).map(({ id }) => id));
    const requested = [...(grants ?? []), ...(denies ?? []), ...Object.keys(scopes ?? {})];
    if (requested.some((capability) => !available.has(capability))) {
      return { status: 400, body: { error: "Unknown or inactive capability" } };
    }
  }

  if (role && !(await isAssignableRole(role))) {
    return { status: 400, body: { error: "Unknown role" } };
  }
  if (additionalRoles) {
    const invalid = await validateAdditionalRoles(additionalRoles);
    if (invalid) return { status: 400, body: { error: invalid } };
  }

  const target = (
    await db.query<{ role: string; display_name: string; first_name: string | null; last_name: string | null }>(
      "SELECT role, display_name, first_name, last_name FROM users WHERE id = ? AND site_id = ? LIMIT 1",
      [targetUserId, actor.siteId],
    )
  )[0];
  if (!target) return { status: 404, body: { error: "User not found" } };

  let customRoleId: string | null = null;
  const assignable = new Set((await listAssignableRoles()).map((entry) => entry.id));
  if (roleId && !assignable.has(roleId)) {
    const found = await db.query<{ id: string }>(
      "SELECT id FROM access_roles WHERE id = ? AND site_id = ? LIMIT 1",
      [roleId, actor.siteId],
    );
    if (!found[0]) return { status: 400, body: { error: "Role not found" } };
    customRoleId = roleId;
  }

  const storedRole = role ?? (roleId && assignable.has(roleId) ? roleId : undefined);

  const targetRole = target.role;
  /**
   * What the actor may hand out, worked out before looking at what the
   * request changes, so no field in the body decides whether it is checked.
   */
  const authority = await delegationAuthority(actor, db);
  if (storedRole || accessChanged) {
    if (
      storedRole &&
      target.role === "administrator" &&
      storedRole !== "administrator" &&
      (await countAdministrators(db, actor.siteId)) <= 1
    ) {
      return { status: 400, body: { error: "Cannot demote the last administrator" } };
    }
  }

  if (storedRole || accessChanged) {
    if (!authority.unrestricted) {
      // Administrators are only managed by administrators.
      if (targetRole === "administrator") {
        return { status: 403, body: { error: "Only an administrator can change another administrator" } };
      }
      const current = await getEffectiveAccess(targetUserId, actor.siteId, targetRole ?? "subscriber", db);
      if (storedRole === "administrator") return BEYOND_AUTHORITY;
      // Everything the user will hold afterwards, before denies: the primary
      // role (custom or built-in), additional roles, and direct grants.
      const keepsCustomRole = !policyChanged && current.roleId !== current.roles[0];
      const primaryCapabilities = customRoleId
        ? await customRoleCapabilities(db, actor.siteId, customRoleId)
        : keepsCustomRole
          ? await customRoleCapabilities(db, actor.siteId, current.roleId)
          : await roleCapabilitiesToDelegate(authority, storedRole ?? targetRole ?? "subscriber");
      const resulting = [
        ...primaryCapabilities,
        ...(await capabilitiesOfRoles(additionalRoles ?? current.additionalRoles)),
        ...(grants ?? (policyChanged ? current.policy.grants ?? [] : [])),
      ];
      if (exceedsAuthority(authority, resulting)) return BEYOND_AUTHORITY;
      // Changing a scope widens or narrows what a capability reaches; either
      // way it is delegation, so the actor must hold that capability unscoped.
      if (scopes !== undefined) {
        const before = (current.policy.scopes ?? {}) as Record<string, unknown>;
        const changed = new Set([...Object.keys(before), ...Object.keys(scopes)]);
        for (const capability of changed) {
          if (JSON.stringify(before[capability] ?? null) === JSON.stringify(scopes[capability] ?? null)) continue;
          if (exceedsAuthority(authority, [capability])) return BEYOND_AUTHORITY;
        }
      }
    }
  }

  const fields: string[] = [];
  const values: (string | number | boolean | null)[] = [];
  if (storedRole) {
    fields.push("role = ?");
    values.push(storedRole);
  }
  const nameChange = patch.firstName !== undefined || patch.lastName !== undefined
    ? renamed(target, { firstName: patch.firstName, lastName: patch.lastName })
    : null;
  /** A form sends the display name along unchanged; only a different one is a choice. */
  const shownName = displayName && (!nameChange || displayName !== target.display_name) ? displayName : nameChange?.display_name;
  if (shownName) {
    fields.push("display_name = ?");
    values.push(shownName);
  }
  if (nameChange) {
    fields.push("first_name = ?", "last_name = ?");
    values.push(nameChange.first_name, nameChange.last_name);
  }
  if (birthDate !== undefined) {
    fields.push("birth_date = ?");
    values.push(birthDate);
  }

  const identityChanged = patch.email !== undefined || patch.username !== undefined;
  /**
   * Whoever controls an administrator's email can reset its password, so
   * only an administrator changes another administrator's email, as with
   * their role.
   */
  const guardsAdministrator = target.role === "administrator" && targetUserId !== actor.userId && !authority.unrestricted;
  if (guardsAdministrator && patch.email !== undefined) {
    return { status: 403, body: { error: "Only an administrator can change another administrator" } };
  }
  if (
    identityChanged &&
    targetUserId !== actor.userId &&
    !authority.unrestricted &&
    (await identityWouldChange(db, actor.siteId, targetUserId, patch)) &&
    (await outranksActor(authority, db, actor.siteId, targetUserId, targetRole))
  ) {
    return { status: 403, body: { error: "You cannot change the sign-in of someone with access you don't have" } };
  }
  /** Runs for every update; with no email or username in the body it changes nothing. */
  const { changeUserIdentity } = await import("./user-identity.js");
  const changed = await changeUserIdentity(actor.siteId, targetUserId, {
    ...(patch.email !== undefined ? { email: patch.email } : {}),
    ...(patch.username !== undefined ? { username: patch.username } : {}),
  });
  if (!changed.ok) return { status: changed.status, body: { error: changed.error, ...(changed.field ? { field: changed.field } : {}) } };
  if (changed.usernameChanged) audit(actor, "user.username_changed", targetUserId, "username changed by staff");
  if (changed.emailChanged) await afterEmailChange(actor, targetUserId, changed.before);

  if (fields.length === 0 && !accessChanged && !identityChanged) {
    return { status: 400, body: { error: "No fields to update" } };
  }

  if (fields.length > 0) {
    fields.push("updated_at = ?");
    values.push(now(), targetUserId, actor.siteId);
    await db.run(`UPDATE users SET ${fields.join(", ")} WHERE id = ? AND site_id = ?`, values);
  }
  // A role change can land on a role the user also held as an additional
  // one; drop it there so the same role is never listed twice.
  const primaryRole = storedRole ?? targetRole ?? "subscriber";
  if (additionalRoles !== undefined) {
    await writeAdditionalRoles(db, actor.siteId, targetUserId, [...new Set(additionalRoles)].filter((entry) => entry !== primaryRole));
  } else if (storedRole) {
    const held = await listAdditionalRoles(targetUserId, actor.siteId, db);
    if (held.includes(storedRole)) {
      await writeAdditionalRoles(db, actor.siteId, targetUserId, held.filter((entry) => entry !== storedRole));
    }
  }
  if (policyChanged) {
    const current = await getEffectiveAccess(targetUserId, actor.siteId, primaryRole, db);
    await db.transaction(async (tx) => {
      await tx.run("DELETE FROM user_access_policies WHERE user_id = ? AND site_id = ?", [
        targetUserId,
        actor.siteId,
      ]);
      await tx.run(
        `INSERT INTO user_access_policies
           (user_id, site_id, role_id, grants_json, denies_json, scopes_json, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
          targetUserId,
          actor.siteId,
          customRoleId,
          JSON.stringify(grants ?? current.policy.grants ?? []),
          JSON.stringify(denies ?? current.policy.denies ?? []),
          JSON.stringify(scopes ?? current.policy.scopes ?? {}),
          now(),
        ],
      );
    });
  }
  if (accessChanged) {
    const current = await getEffectiveAccess(targetUserId, actor.siteId, primaryRole, db);
    // Signing everyone out after an access change also signs out the admin
    // who just saved their own roles. Capabilities resolve per request, and a
    // self-change can't add any, so there is nothing to cut off.
    if (!selfChange) await revokeUserSessions(targetUserId, actor.siteId);
    audit(
      actor,
      "user.access_changed",
      targetUserId,
      `role=${roleId ?? role ?? current.roleId}; additional=${current.additionalRoles.join(",") || "none"}`,
    );
    const { getRuntimeHooks } = await import("../plugins/plugin-runtime.js");
    await getRuntimeHooks().dispatchAction(
      "user.accessChanged",
      { userId: targetUserId, roleId: roleId ?? role ?? current.roleId },
      { siteId: actor.siteId, source: "http", actor: { userId: actor.userId, role: actor.role } },
    );
  }
  if (storedRole) audit(actor, "user.role_changed", targetUserId, `role=${storedRole}`);
  if (nameChange) audit(actor, "user.name_changed", targetUserId, "first or last name changed by staff");
  await emitUserEvent("user.updated", targetUserId, actor.siteId);
  return { status: 200, body: { ok: true, ...(nameChange ? { displayName: shownName || target.display_name } : {}) } };
}

/** An account as `ctx.users` answers it, with every role it holds. */
export interface AccountUser extends PersonName {
  id: string;
  email: string;
  username: string;
  displayName: string;
  birthDate: string | null;
  role: string;
  roles: string[];
}

const ACCOUNT_COLUMNS = "id, email, username, display_name, first_name, last_name, birth_date, role";

function toAccountUser(row: Record<string, unknown>, additional: readonly string[]): AccountUser {
  return {
    id: String(row.id),
    email: String(row.email),
    username: String(row.username),
    displayName: String(row.display_name),
    ...nameOf(row),
    birthDate: row.birth_date ? String(row.birth_date) : null,
    role: String(row.role),
    roles: [String(row.role), ...additional.filter((entry) => entry !== row.role)],
  };
}

/** Anything else is no account id, and PostgreSQL refuses to compare it with one. */
const ACCOUNT_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
/** Most accounts one `findUsers` call reads. */
export const FIND_USERS_LIMIT = 200;

/** Several accounts of the site by id, for `ctx.users.findMany()`. Ids that are not on the site are left out. */
export async function findUsers(siteId: string, userIds: readonly string[]): Promise<AccountUser[]> {
  const ids = [...new Set(userIds.filter((id) => typeof id === "string" && ACCOUNT_ID.test(id)))].slice(0, FIND_USERS_LIMIT);
  if (ids.length === 0) return [];
  const db = await getDb();
  const marks = ids.map(() => "?").join(", ");
  const [rows, roles] = await Promise.all([
    db.query<Record<string, unknown>>(`SELECT ${ACCOUNT_COLUMNS} FROM users WHERE site_id = ? AND id IN (${marks})`, [siteId, ...ids]),
    db.query<{ user_id: string; role: string }>(
      `SELECT user_id, role FROM user_additional_roles WHERE site_id = ? AND user_id IN (${marks}) AND role <> 'administrator' ORDER BY role`,
      [siteId, ...ids],
    ),
  ]);
  return rows.map((row) => toAccountUser(row, roles.filter((entry) => entry.user_id === row.id).map((entry) => entry.role)));
}

/** One user with every role they hold, for `ctx.users.get()`. */
export async function getUserRoles(
  siteId: string,
  userId: string,
): Promise<AccountUser | null> {
  const db = await getDb();
  const row = (
    await db.query<Record<string, unknown>>(
      `SELECT ${ACCOUNT_COLUMNS} FROM users WHERE id = ? AND site_id = ? LIMIT 1`,
      [userId, siteId],
    )
  )[0];
  if (!row) return null;
  return toAccountUser(row, await listAdditionalRoles(String(row.id), siteId, db));
}

export type AdditionalRoleTarget = { userId: string } | { email: string };

/**
 * Site users matching every word of `query` in email, username, display name,
 * or first or last name, case-insensitively.
 * `offset` pages past the first matches. Order includes id so a page boundary is stable.
 */
export async function searchUsers(
  siteId: string,
  query: string,
  limit = 20,
  offset = 0,
): Promise<Array<PersonName & { id: string; email: string; username: string; displayName: string; role: string }>> {
  const db = await getDb();
  const take = Math.max(1, Math.min(50, Math.trunc(limit) || 20));
  const skip = Math.max(0, Math.min(100_000, Math.trunc(offset) || 0));
  const words = query.trim().slice(0, 100).split(/\s+/).filter(Boolean).slice(0, 8);
  const columns = ["email", "username", "display_name", "first_name", "last_name"];
  const matches = words.map(() => ` AND (${columns.map((column) => `LOWER(${column}) LIKE ? ESCAPE '!'`).join(" OR ")})`).join("");
  const rows = await db.query<Record<string, unknown>>(
    `SELECT id, email, username, display_name, first_name, last_name, role FROM users WHERE site_id = ?${matches} ORDER BY display_name, email, id LIMIT ` +
      take +
      " OFFSET " +
      skip,
    [siteId, ...words.flatMap((word) => columns.map(() => containsPattern(word)))],
  );
  return rows.map((row) => ({
    id: String(row.id),
    email: String(row.email),
    username: String(row.username),
    displayName: String(row.display_name ?? ""),
    ...nameOf(row),
    role: String(row.role),
  }));
}

/** One site user by id or sign-in email, with every role; null when there is none. */
export async function findUserRoles(
  siteId: string,
  target: AdditionalRoleTarget,
): Promise<AccountUser | null> {
  if ("userId" in target) return getUserRoles(siteId, target.userId);
  const email = target.email.trim().toLowerCase();
  if (!email) return null;
  const db = await getDb();
  const row = (
    await db.query<Record<string, unknown>>(
      "SELECT id FROM users WHERE email = ? AND site_id = ? LIMIT 1",
      [email, siteId],
    )
  )[0];
  return row ? getUserRoles(siteId, String(row.id)) : null;
}

export type AddRoleResult =
  | {
      ok: true;
      user: { id: string; email: string; username: string; displayName: string; role: string; roles: string[] };
    }
  | { ok: false; status: number; error: string };

/**
 * Give an existing user one more role, keeping their primary role and sign-in.
 * Behind `ctx.users.addRole()`: a plugin uses it to give an existing subscriber
 * a role it owns, such as a customer role. The plugin loader has already checked the plugin owns the role.
 *
 * Sessions are not revoked: capabilities are resolved on every request, and
 * adding a role only ever adds them — signing a visitor out mid-checkout for
 * gaining a role would be the wrong trade.
 */
export async function addAdditionalRole(
  siteId: string,
  target: AdditionalRoleTarget,
  role: string,
  actor: Pick<UserAdminActor, "userId" | "role">,
): Promise<AddRoleResult> {
  const invalid = await validateAdditionalRoles([role]);
  if (invalid) return { ok: false, status: 400, error: invalid };
  const db = await getDb();
  const [column, value] = "userId" in target
    ? (["id", target.userId] as const)
    : (["email", target.email.toLowerCase()] as const);
  const row = (
    await db.query<Record<string, unknown>>(
      `SELECT id, email, username, display_name, role FROM users WHERE ${column} = ? AND site_id = ? LIMIT 1`,
      [value, siteId],
    )
  )[0];
  if (!row) return { ok: false, status: 404, error: "User not found" };
  const userId = String(row.id);
  const held = await listAdditionalRoles(userId, siteId, db);
  if (row.role !== role && !held.includes(role)) {
    await db.run(
      "INSERT INTO user_additional_roles (user_id, site_id, role, created_at) VALUES (?, ?, ?, ?)",
      [userId, siteId, role, now()],
    );
    held.push(role);
    audit({ siteId, ...actor }, "user.access_changed", userId, `additional+=${role}`);
    await emitUserEvent("user.updated", userId, siteId);
  }
  return {
    ok: true,
    user: {
      id: userId,
      email: String(row.email),
      username: String(row.username),
      displayName: String(row.display_name),
      role: String(row.role),
      roles: [String(row.role), ...held.filter((entry) => entry !== row.role)],
    },
  };
}

/**
 * Take back one additional role, behind `ctx.users.removeRole()`: a plugin uses
 * it when, for example, a membership subscription ends. The primary role is never changed. The
 * plugin loader has already checked the plugin owns the role. Capabilities are
 * resolved on every request, so the user loses the role's access at once.
 */
export async function removeAdditionalRole(
  siteId: string,
  target: AdditionalRoleTarget,
  role: string,
  actor: Pick<UserAdminActor, "userId" | "role">,
): Promise<AddRoleResult> {
  const db = await getDb();
  const [column, value] = "userId" in target
    ? (["id", target.userId] as const)
    : (["email", target.email.toLowerCase()] as const);
  const row = (
    await db.query<Record<string, unknown>>(
      `SELECT id, email, username, display_name, role FROM users WHERE ${column} = ? AND site_id = ? LIMIT 1`,
      [value, siteId],
    )
  )[0];
  if (!row) return { ok: false, status: 404, error: "User not found" };
  const userId = String(row.id);
  const held = await listAdditionalRoles(userId, siteId, db);
  if (held.includes(role)) {
    await db.run("DELETE FROM user_additional_roles WHERE user_id = ? AND site_id = ? AND role = ?", [userId, siteId, role]);
    audit({ siteId, ...actor }, "user.access_changed", userId, `additional-=${role}`);
    await emitUserEvent("user.updated", userId, siteId);
  }
  const remaining = held.filter((entry) => entry !== role && entry !== row.role);
  return {
    ok: true,
    user: {
      id: userId,
      email: String(row.email),
      username: String(row.username),
      displayName: String(row.display_name),
      role: String(row.role),
      roles: [String(row.role), ...remaining],
    },
  };
}

export async function deleteUser(
  targetUserId: string,
  actor: UserAdminActor,
): Promise<UserAdminResult> {
  if (targetUserId === actor.userId) {
    return { status: 400, body: { error: "Cannot delete yourself" } };
  }
  const db = await getDb();
  const target = (
    await db.query<{ role: string }>("SELECT role FROM users WHERE id = ? AND site_id = ? LIMIT 1", [
      targetUserId,
      actor.siteId,
    ])
  )[0];
  if (!target) return { status: 404, body: { error: "User not found" } };
  if (target.role === "administrator" && (await countAdministrators(db, actor.siteId)) <= 1) {
    return { status: 400, body: { error: "Cannot delete the last administrator" } };
  }
  const authority = await delegationAuthority(actor, db);
  if (!authority.unrestricted) {
    if (target.role === "administrator") {
      return { status: 403, body: { error: "Only an administrator can delete another administrator" } };
    }
    if (await outranksActor(authority, db, actor.siteId, targetUserId, target.role)) {
      return { status: 403, body: { error: "You cannot delete someone with access you don't have" } };
    }
  }
  await db.run("DELETE FROM users WHERE id = ? AND site_id = ?", [targetUserId, actor.siteId]);
  audit(actor, "user.deleted", targetUserId);
  await emitUserEvent("user.deleted", targetUserId, actor.siteId);
  return { status: 200, body: { ok: true } };
}
