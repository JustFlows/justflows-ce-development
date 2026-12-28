// SPDX-License-Identifier: MIT

import type { PluginUsersApi } from "@justflows/sdk";
import { NAME_MAX_LENGTH } from "../auth/person-name.js";
import { pluginCallSiteId } from "./request-site.js";

/**
 * `ctx.users` for one plugin. Every call works on the request's site
 * (`pluginCallSiteId`), not the site that loaded the plugin module: one module
 * serves every site that activated the plugin, so the loading site would read,
 * create, or change accounts on the wrong website. Boot and background work
 * keep the site the plugin was activated for. The loader has already checked
 * permissions and role ownership.
 */
export function createPluginUsersApi(pluginId: string, siteId: string): PluginUsersApi {
  return {
    create: async (input, actor) => {
      const { createUser, CreateUserSchema } = await import("../auth/users-admin.js");
      const parsed = CreateUserSchema.safeParse(input);
      if (!parsed.success) {
        return {
          ok: false,
          status: 400,
          error: parsed.error.issues[0]?.message ?? "Invalid user",
        };
      }
      try {
        const result = await createUser(parsed.data, {
          siteId: pluginCallSiteId(siteId),
          userId: actor.userId,
          role: actor.role,
          // The loader only lets a plugin create users in a role it registered.
          trustedCaller: true,
        });
        const body = result.body as { error?: string; id?: string; email?: string; username?: string; displayName?: string; role?: string };
        if (result.status >= 400 || !body.id || !body.email || !body.username || !body.displayName || !body.role) {
          return { ok: false, status: result.status, error: body.error ?? "Could not create the user." };
        }
        return {
          ok: true,
          user: {
            id: body.id,
            email: body.email,
            username: body.username,
            displayName: body.displayName,
            role: body.role,
          },
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (/unique|duplicate/i.test(message)) {
          return { ok: false, status: 409, error: "A user with that email or username already exists." };
        }
        throw err;
      }
    },
    addRole: async (target, role, actor) => {
      const { addAdditionalRole } = await import("../auth/users-admin.js");
      return addAdditionalRole(pluginCallSiteId(siteId), target, role, actor);
    },
    removeRole: async (target, role, actor) => {
      const { removeAdditionalRole } = await import("../auth/users-admin.js");
      return removeAdditionalRole(pluginCallSiteId(siteId), target, role, actor);
    },
    sendPasswordSetup: async (target, actor) => {
      const { findUserRoles } = await import("../auth/users-admin.js");
      const { sendPasswordSetup } = await import("../auth/password-reset.js");
      const site = pluginCallSiteId(siteId);
      const user = await findUserRoles(site, target);
      if (!user) return { ok: false, status: 404, error: "User not found." };
      return sendPasswordSetup(site, user.id, actor);
    },
    /** The loader has already checked that the actor is the member, or that the account is wholly the plugin's. */
    updateProfile: async (target, fields, actor) => {
      const { emitUserEvent, findUserRoles } = await import("../auth/users-admin.js");
      const { validBirthDate } = await import("../account/personal.js");
      const { auditLog } = await import("../security/audit-log.js");
      const { getDb } = await import("../database/db.js");
      const site = pluginCallSiteId(siteId);
      const user = await findUserRoles(site, target);
      if (!user) return { ok: false, status: 404, error: "User not found." };
      const birthDate = fields.birthDate === undefined ? undefined : validBirthDate(fields.birthDate);
      if (fields.birthDate !== undefined && birthDate === undefined) return { ok: false, status: 400, error: "Enter a date of birth as a real date, not in the future." };
      const db = await getDb();
      const set: Record<string, string | null> = {};
      if (birthDate !== undefined && (user.birthDate ?? null) !== birthDate) set.birth_date = birthDate;
      if (typeof fields.firstName === "string" || typeof fields.lastName === "string") {
        const { renamed } = await import("../auth/person-name.js");
        const row = (await db.query<Record<string, unknown>>("SELECT display_name, first_name, last_name, role FROM users WHERE id = ? AND site_id = ? LIMIT 1", [user.id, site]))[0] ?? {};
        const next = renamed(row, {
          ...(typeof fields.firstName === "string" ? { firstName: fields.firstName } : {}),
          ...(typeof fields.lastName === "string" ? { lastName: fields.lastName } : {}),
        });
        if (!next.first_name && !next.last_name) return { ok: false, status: 400, error: "Enter a name." };
        if (next.first_name !== (row.first_name ?? null) || next.last_name !== (row.last_name ?? null) || next.display_name !== row.display_name) Object.assign(set, next);
      }
      const columns = Object.keys(set);
      if (columns.length === 0) return { ok: true };
      await db.run(`UPDATE users SET ${columns.map((column) => `${column} = ?`).join(", ")}, updated_at = ? WHERE id = ? AND site_id = ?`, [...Object.values(set), new Date().toISOString().replace("T", " ").replace(/\.\d+Z$/, ""), user.id, site]);
      /** The values themselves stay out of the audit trail. */
      const by = { siteId: site, actorId: actor.userId, actorRole: actor.role, target: user.id };
      if ("birth_date" in set) await auditLog({ ...by, action: "user.birth_date_changed", detail: `${birthDate ? "set" : "cleared"} by plugin ${pluginId}` });
      if ("first_name" in set) await auditLog({ ...by, action: "user.name_changed", detail: `changed by plugin ${pluginId}` });
      await emitUserEvent("user.updated", user.id, site);
      return { ok: true };
    },
    /** The loader has already checked that every role of the user is the calling plugin's. */
    delete: async (target, actor) => {
      const { deleteUser, findUserRoles } = await import("../auth/users-admin.js");
      const site = pluginCallSiteId(siteId);
      const user = await findUserRoles(site, target);
      if (!user) return { ok: false, status: 404, error: "User not found." };
      const result = await deleteUser(user.id, { siteId: site, userId: actor.userId, role: actor.role });
      return result.status < 400 ? { ok: true } : { ok: false, status: result.status, error: (result.body as { error?: string }).error ?? "Could not delete the user." };
    },
    /** The loader has already checked the `users:guests` or `users:manage` permission. */
    ensureGuest: async (input, actor) => {
      const { ensureGuestUser } = await import("../auth/guests.js");
      return ensureGuestUser(pluginCallSiteId(siteId), input ?? {}, actor, `plugin ${pluginId}`);
    },
    /**
     * Staff editing an account from a plugin screen, under the Users rules
     * (updateUser). The actor's role and capabilities are read from the
     * database, not taken from the plugin: only staff who hold `users:manage`
     * on this site may change an account.
     */
    updateAccount: async (target, fields, actor) => {
      const { findUserRoles, updateUser } = await import("../auth/users-admin.js");
      const { getEffectiveAccess } = await import("../auth/access-policy.js");
      const site = pluginCallSiteId(siteId);
      const staff = actor?.userId ? await findUserRoles(site, { userId: actor.userId }) : null;
      const access = staff ? await getEffectiveAccess(staff.id, site, staff.role) : null;
      if (!staff || !access?.capabilities.includes("users:manage")) {
        return { ok: false, status: 403, error: "Only staff who manage users can change an account." };
      }
      const user = await findUserRoles(site, target);
      if (!user) return { ok: false, status: 404, error: "User not found." };
      const patch: { displayName?: string; firstName?: string; lastName?: string; email?: string; username?: string } = {};
      if (typeof fields.displayName === "string") {
        const name = fields.displayName.trim();
        if (!name) return { ok: false, status: 400, error: "A display name cannot be empty." };
        if (name !== user.displayName) patch.displayName = name;
      }
      if (typeof fields.firstName === "string" && fields.firstName.trim() !== user.firstName) patch.firstName = fields.firstName.trim();
      if (typeof fields.lastName === "string" && fields.lastName.trim() !== user.lastName) patch.lastName = fields.lastName.trim();
      if ((patch.firstName ?? user.firstName).length + (patch.lastName ?? user.lastName).length === 0 && (patch.firstName !== undefined || patch.lastName !== undefined)) {
        return { ok: false, status: 400, error: "Enter a name." };
      }
      if ([patch.firstName, patch.lastName].some((part) => (part ?? "").length > NAME_MAX_LENGTH)) {
        return { ok: false, status: 400, error: `A first or last name can have at most ${NAME_MAX_LENGTH} characters.` };
      }
      if (typeof fields.email === "string") patch.email = fields.email;
      if (typeof fields.username === "string") patch.username = fields.username;
      if (Object.keys(patch).length === 0) return { ok: true, changed: false };
      const result = await updateUser(user.id, patch, { siteId: site, userId: staff.id, role: staff.role });
      const body = (result.body ?? {}) as { error?: string; field?: "email" | "username" };
      if (result.status >= 400) {
        return { ok: false, status: result.status, error: body.error ?? "Could not update the account.", ...(body.field ? { field: body.field } : {}) };
      }
      return { ok: true, changed: true };
    },
    get: async (userId) => {
      const { getUserRoles } = await import("../auth/users-admin.js");
      return getUserRoles(pluginCallSiteId(siteId), userId);
    },
    /** The request's site, like the i18n facade: a shared plugin module may have been loaded by another site. */
    find: async (target) => {
      const { findUserRoles } = await import("../auth/users-admin.js");
      return findUserRoles(pluginCallSiteId(siteId), target);
    },
    findMany: async (userIds) => {
      const { findUsers } = await import("../auth/users-admin.js");
      return findUsers(pluginCallSiteId(siteId), userIds);
    },
    search: async (input) => {
      const { searchUsers } = await import("../auth/users-admin.js");
      return searchUsers(pluginCallSiteId(siteId), input.query, input.limit, input.offset);
    },
    /** Only for an account on the calling site, so a plugin cannot probe other sites' accounts. */
    secondFactors: async (userId) => {
      const { findUserRoles } = await import("../auth/users-admin.js");
      const user = await findUserRoles(pluginCallSiteId(siteId), { userId });
      if (!user) return null;
      const { secondFactorsOf } = await import("../auth/mfa-policy.js");
      const factors = await secondFactorsOf(user.id);
      return { totp: factors.totp, passkeys: factors.passkeys };
    },
  };
}
