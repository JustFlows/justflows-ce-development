import { getDb } from "../database/db.js";
import { onTableWrite } from "../database/table-writes.js";
import {
  DEFAULT_DATE_FORMAT,
  DEFAULT_START_OF_WEEK,
  DEFAULT_TIME_FORMAT,
  DEFAULT_TIMEZONE,
  formatPhpDate,
  isValidTimeZone,
} from "../i18n/datetime-format.js";
import { listAssignableRoles } from "../auth/assignable-roles.js";
import { USER_ROLE_VALUES } from "../auth/rbac.js";
import { getSiteId, getSiteSettings } from "./site-settings.js";
import { forgetRequestMemo, requestMemo } from "../runtime/request-memo.js";

export interface GeneralSettings {
  adminEmail: string;
  usersCanRegister: boolean;
  /**
   * Whether a member who registers must open an emailed link before they can
   * sign in (#413). Off unless turned on; see lib/auth/email-confirmation.ts.
   */
  membersConfirmEmail: boolean;
  /** Days after which an account still waiting for its confirm link is removed; 0 is off. */
  membersRemoveUnconfirmedDays: number;
  defaultRole: string;
  /** Whether the emailed self-service "forgot password" flow is offered. */
  passwordResetEnabled: boolean;
  /**
   * Roles the self-service reset is limited to. Empty means every role — the
   * default. A non-empty list restricts it (an administrator wanting staff to
   * recover by email while subscribers cannot, or the reverse).
   */
  passwordResetRoles: string[];
  timezone: string;
  dateFormat: string;
  timeFormat: string;
  startOfWeek: number;
}

function asString(value: unknown, fallback: string): string {
  return typeof value === "string" && value.trim() ? value : fallback;
}

function asBool(value: unknown, fallback: boolean): boolean {
  if (typeof value === "boolean") return value;
  return fallback;
}

function asInt(value: unknown, fallback: number): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() && Number.isFinite(Number(value))) {
    return Number(value);
  }
  return fallback;
}

async function fallbackAdminEmail(siteId: string): Promise<string> {
  try {
    const db = await getDb();
    const rows = await db.query<{ email: string }>(
      "SELECT email FROM users WHERE site_id = ? AND role = ? ORDER BY created_at ASC LIMIT 1",
      [siteId, "administrator"],
    );
    if (rows[0]?.email) return rows[0].email;
    const members = await db.query<{ email: string }>(
      `SELECT u.email FROM site_memberships m
       JOIN users u ON u.id = m.user_id
       WHERE m.site_id = ? AND m.role = ?
       ORDER BY m.created_at ASC LIMIT 1`,
      [siteId, "administrator"],
    );
    return members[0]?.email ?? "";
  } catch {
    return "";
  }
}

const GENERAL_SETTINGS_MEMO = "general-settings:";

onTableWrite(["site_settings", "site_memberships", "users"], () => forgetRequestMemo(GENERAL_SETTINGS_MEMO));

/** Read in one query, once per request; every caller gets its own copy. */
export async function getGeneralSettings(siteId?: string | null): Promise<GeneralSettings> {
  const id = siteId ?? (await getSiteId());
  if (!id) return readGeneralSettings(null);
  return structuredClone(await requestMemo(`${GENERAL_SETTINGS_MEMO}${id}`, () => readGeneralSettings(id)));
}

async function readGeneralSettings(id: string | null): Promise<GeneralSettings> {
  if (!id) {
    return {
      adminEmail: "",
      usersCanRegister: false,
      membersConfirmEmail: false,
      membersRemoveUnconfirmedDays: 0,
      defaultRole: "subscriber",
      passwordResetEnabled: true,
      passwordResetRoles: [],
      timezone: DEFAULT_TIMEZONE,
      dateFormat: DEFAULT_DATE_FORMAT,
      timeFormat: DEFAULT_TIME_FORMAT,
      startOfWeek: DEFAULT_START_OF_WEEK,
    };
  }

  const stored = await getSiteSettings(id, [
    "admin_email",
    "users_can_register",
    "members_confirm_email",
    "members_remove_unconfirmed_days",
    "default_role",
    "password_reset_enabled",
    "password_reset_roles",
    "timezone",
    "date_format",
    "time_format",
    "start_of_week",
  ]);
  const storedEmail = stored["admin_email"];
  const usersCanRegister = stored["users_can_register"];
  const membersConfirmEmailRaw = stored["members_confirm_email"];
  const removeUnconfirmedRaw = asInt(stored["members_remove_unconfirmed_days"], 0);
  const defaultRoleRaw = stored["default_role"];
  const passwordResetEnabledRaw = stored["password_reset_enabled"];
  const passwordResetRolesRaw = stored["password_reset_roles"];
  const timezoneRaw = stored["timezone"];
  const dateFormat = stored["date_format"];
  const timeFormat = stored["time_format"];
  const startOfWeekRaw = stored["start_of_week"];

  const timezone = asString(timezoneRaw, DEFAULT_TIMEZONE);
  const defaultRole = asString(defaultRoleRaw, "subscriber");
  const startOfWeek = asInt(startOfWeekRaw, DEFAULT_START_OF_WEEK);
  const assignable = new Set((await listAssignableRoles()).map((role) => role.id));
  const passwordResetRoles = Array.isArray(passwordResetRolesRaw)
    ? passwordResetRolesRaw.filter((role): role is string => assignable.has(String(role)))
    : [];
  const coversEveryCoreRole = USER_ROLE_VALUES.every((role) => passwordResetRoles.includes(role));

  return {
    adminEmail: asString(storedEmail, "") || (await fallbackAdminEmail(id)),
    usersCanRegister: asBool(usersCanRegister, false),
    membersConfirmEmail: asBool(membersConfirmEmailRaw, false),
    membersRemoveUnconfirmedDays: removeUnconfirmedRaw >= 1 && removeUnconfirmedRaw <= 365 ? removeUnconfirmedRaw : 0,
    defaultRole: assignable.has(defaultRole) ? defaultRole : "subscriber",
    // Absent setting means "on": recovery is a safety net you have to opt out of.
    passwordResetEnabled: asBool(passwordResetEnabledRaw, true),
    passwordResetRoles: coversEveryCoreRole ? [] : passwordResetRoles,
    timezone: isValidTimeZone(timezone) ? timezone : DEFAULT_TIMEZONE,
    dateFormat: asString(dateFormat, DEFAULT_DATE_FORMAT),
    timeFormat: asString(timeFormat, DEFAULT_TIME_FORMAT),
    startOfWeek: startOfWeek >= 0 && startOfWeek <= 6 ? startOfWeek : DEFAULT_START_OF_WEEK,
  };
}

export async function formatContentDate(date: Date | string): Promise<string> {
  const settings = await getGeneralSettings();
  const d = typeof date === "string" ? new Date(date) : date;
  return formatPhpDate(d, settings.dateFormat, { timeZone: settings.timezone });
}
