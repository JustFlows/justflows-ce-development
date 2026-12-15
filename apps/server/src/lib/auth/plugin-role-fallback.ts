// SPDX-License-Identifier: MIT
import { isAssignableRole } from "./assignable-roles.js";
import { getGeneralSettings } from "../settings/general-settings.js";
import { GUEST_ROLE } from "./guest-role.js";

/**
 * Resolve access without changing the stored assignment, so reactivation restores it.
 * A guest stays a guest: that role grants nothing, and must never fall back to the default role.
 */
export async function effectivePrimaryRole(siteId: string, storedRole: string): Promise<string> {
  if (storedRole === GUEST_ROLE || (await isAssignableRole(storedRole))) return storedRole;
  const { defaultRole } = await getGeneralSettings(siteId);
  return defaultRole;
}
