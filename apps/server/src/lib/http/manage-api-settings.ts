// SPDX-License-Identifier: MIT

import { getSiteId, getSiteSetting, setSiteSetting } from "../settings/site-settings.js";
import { getPublicApiPolicy, savePublicApiPolicy, type PublicApiMode } from "./public-api-access.js";

/**
 * The two HTTP-API switches, surfaced together on Admin → Settings → API.
 *
 * - `public_api_mode` — the read-only public content API (`/api/v1`,
 *   `/api/site`, plugin routes with `publicApi: true`): `off` (the default;
 *   404 to anonymous callers), `public`, or `restricted` (read tokens only,
 *   with an optional IP allowlist; justflows-ce#406). Its allowlists and
 *   per-token limit live in `public-api-access.ts`; this page reads and saves
 *   them alongside the management switch. `public_api_enabled` mirrors it for
 *   older readers.
 * - `manage_api_enabled` — master switch for the federated management API
 *   (#135). Off by default; when off, every key-authenticated request is
 *   refused regardless of the key. Checked per request, so toggling it takes
 *   effect without a restart.
 * - `manage_api_rate_limit` — default per-minute ceiling applied per key and
 *   per IP when a key does not set its own `rateLimitPerMin`.
 * - `manage_api_allowed_origins` — browser origins allowed to call the
 *   management API with CORS in addition to any a key lists. Server-to-server
 *   clients need none of this.
 */

export const MANAGE_API_DEFAULT_RATE_LIMIT = 120;

export async function isManageApiEnabled(): Promise<boolean> {
  try {
    const siteId = await getSiteId();
    if (!siteId) return false;
    return (await getSiteSetting<boolean>(siteId, "manage_api_enabled")) === true;
  } catch {
    // Fail closed: never expose the management API when the setting cannot be read.
    return false;
  }
}

export async function getManageApiRateLimit(): Promise<number> {
  try {
    const siteId = await getSiteId();
    if (!siteId) return MANAGE_API_DEFAULT_RATE_LIMIT;
    const value = await getSiteSetting<number>(siteId, "manage_api_rate_limit");
    if (typeof value === "number" && Number.isFinite(value) && value > 0) {
      return Math.min(Math.floor(value), 100_000);
    }
    return MANAGE_API_DEFAULT_RATE_LIMIT;
  } catch {
    return MANAGE_API_DEFAULT_RATE_LIMIT;
  }
}

export async function getManageApiAllowedOrigins(): Promise<string[]> {
  try {
    const siteId = await getSiteId();
    if (!siteId) return [];
    const value = await getSiteSetting<unknown>(siteId, "manage_api_allowed_origins");
    if (!Array.isArray(value)) return [];
    return value.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
  } catch {
    return [];
  }
}

export interface ManageApiSettings {
  /** Whether the public content API answers anyone besides staff (`public` or `restricted`). */
  publicApiEnabled: boolean;
  /** Who may read the public content API (justflows-ce#406). */
  publicApiMode: PublicApiMode;
  /** Restricted mode: addresses and CIDR ranges read tokens may be used from. Empty: any. */
  publicApiAllowedIps: string[];
  /** Browser origins the public API's CORS allows. Empty: any. */
  publicApiAllowedOrigins: string[];
  /** Per-minute ceiling per read token without its own limit. */
  publicApiTokenRateLimit: number;
  /** The federated management API master switch (`/api/manage/v1`). */
  enabled: boolean;
  rateLimitPerMin: number;
  allowedOrigins: string[];
}

export async function getManageApiSettings(): Promise<ManageApiSettings> {
  const [policy, enabled, rateLimitPerMin, allowedOrigins] = await Promise.all([
    getPublicApiPolicy(),
    isManageApiEnabled(),
    getManageApiRateLimit(),
    getManageApiAllowedOrigins(),
  ]);
  return {
    publicApiEnabled: policy.mode !== "off",
    publicApiMode: policy.mode,
    publicApiAllowedIps: policy.allowedIps,
    publicApiAllowedOrigins: policy.allowedOrigins,
    publicApiTokenRateLimit: policy.tokenRateLimitPerMin,
    enabled,
    rateLimitPerMin,
    allowedOrigins,
  };
}

export async function saveManageApiSettings(patch: Partial<ManageApiSettings>): Promise<ManageApiSettings> {
  const siteId = await getSiteId();
  if (!siteId) throw new Error("Site is not installed");
  await savePublicApiPolicy(siteId, {
    ...(patch.publicApiMode !== undefined ? { mode: patch.publicApiMode } : {}),
    ...(patch.publicApiAllowedIps !== undefined ? { allowedIps: patch.publicApiAllowedIps } : {}),
    ...(patch.publicApiAllowedOrigins !== undefined ? { allowedOrigins: patch.publicApiAllowedOrigins } : {}),
    ...(patch.publicApiTokenRateLimit !== undefined ? { tokenRateLimitPerMin: patch.publicApiTokenRateLimit } : {}),
  });
  if (patch.enabled !== undefined) {
    await setSiteSetting(siteId, "manage_api_enabled", patch.enabled === true);
  }
  if (patch.rateLimitPerMin !== undefined) {
    const value = Math.max(1, Math.min(Math.floor(patch.rateLimitPerMin), 100_000));
    await setSiteSetting(siteId, "manage_api_rate_limit", value);
  }
  if (patch.allowedOrigins !== undefined) {
    const list = [
      ...new Set(
        (patch.allowedOrigins ?? [])
          .filter((item): item is string => typeof item === "string")
          .map((item) => item.trim())
          .filter(Boolean),
      ),
    ].slice(0, 50);
    await setSiteSetting(siteId, "manage_api_allowed_origins", list);
  }
  return getManageApiSettings();
}
