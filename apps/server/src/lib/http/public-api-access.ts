import type { Request, Response } from "express";
import { resolveSession } from "../auth/auth-session.js";
import { getSiteId, getSiteSetting, getSiteSettings, setSiteSetting } from "../settings/site-settings.js";
import { normalizeIpAllowlist } from "../security/ip-allowlist.js";

const BYPASS_ROLES = new Set(["administrator", "editor"]);

/**
 * Who may read the public-facing API (`/api/v1/*`, `/api/site/*`, and plugin
 * routes registered with `publicApi: true`).
 *
 * - `off`: nobody but logged-in administrators and editors; everyone else gets 404.
 * - `public`: everyone.
 * - `restricted` (justflows-ce#406): callers presenting an API key that holds
 *   `content:read` (`Authorization: Bearer jfk_…`), optionally only from the
 *   addresses on the site's IP allowlist. Staff sessions still pass, for preview.
 */
export type PublicApiMode = "off" | "public" | "restricted";

export const PUBLIC_API_MODES: readonly PublicApiMode[] = ["off", "public", "restricted"];

/** Per-minute ceiling for one read token that sets no limit of its own. */
export const PUBLIC_API_DEFAULT_TOKEN_RATE_LIMIT = 600;

/** Site setting keys. `public_api_enabled` is the pre-#406 switch, still written for older readers. */
export const PUBLIC_API_SETTING_KEYS = {
  mode: "public_api_mode",
  enabled: "public_api_enabled",
  allowedIps: "public_api_allowed_ips",
  allowedOrigins: "public_api_allowed_origins",
  tokenRateLimit: "public_api_token_rate_limit",
} as const;

export interface PublicApiPolicy {
  mode: PublicApiMode;
  /** Restricted mode only: addresses and CIDR ranges a token may be used from. Empty: any. */
  allowedIps: string[];
  /** Browser origins CORS allows. Empty: any (`*`). Not access control. */
  allowedOrigins: string[];
  /** Per-minute ceiling per read token without its own limit. */
  tokenRateLimitPerMin: number;
}

const CLOSED: PublicApiPolicy = { mode: "off", allowedIps: [], allowedOrigins: [], tokenRateLimitPerMin: PUBLIC_API_DEFAULT_TOKEN_RATE_LIMIT };

function isMode(value: unknown): value is PublicApiMode {
  return typeof value === "string" && (PUBLIC_API_MODES as readonly string[]).includes(value);
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && item.trim().length > 0).map((item) => item.trim()) : [];
}

/** Trimmed, unique origins such as `https://shop.example.com`, at most 50. */
export function normalizeOrigins(values: unknown): string[] {
  const origins = new Set<string>();
  for (const value of stringList(values)) {
    try {
      const url = new URL(value);
      if ((url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password) origins.add(url.origin);
    } catch {
      continue;
    }
  }
  return [...origins].slice(0, 50);
}

/** The mode from the stored values: the explicit mode, else the pre-#406 switch. */
export function modeFrom(mode: unknown, enabled: unknown): PublicApiMode {
  if (isMode(mode)) return mode;
  return enabled === true ? "public" : "off";
}

/** The site's public API policy. Fails closed (`off`) when the settings cannot be read. */
export async function getPublicApiPolicy(): Promise<PublicApiPolicy> {
  try {
    const siteId = await getSiteId();
    if (!siteId) return CLOSED;
    const values = await getSiteSettings(siteId, Object.values(PUBLIC_API_SETTING_KEYS));
    const limit = Number(values[PUBLIC_API_SETTING_KEYS.tokenRateLimit]);
    return {
      mode: modeFrom(values[PUBLIC_API_SETTING_KEYS.mode], values[PUBLIC_API_SETTING_KEYS.enabled]),
      allowedIps: normalizeIpAllowlist(values[PUBLIC_API_SETTING_KEYS.allowedIps]),
      allowedOrigins: normalizeOrigins(values[PUBLIC_API_SETTING_KEYS.allowedOrigins]),
      tokenRateLimitPerMin: Number.isInteger(limit) && limit >= 1 ? limit : PUBLIC_API_DEFAULT_TOKEN_RATE_LIMIT,
    };
  } catch {
    return CLOSED;
  }
}

/**
 * Whether the public-facing API answers anyone besides staff: `public` or
 * `restricted`. Internal admin routes (/api/content, /api/settings, …) are
 * session-protected and never affected.
 */
export async function isPublicApiEnabled(): Promise<boolean> {
  return (await getPublicApiPolicy()).mode !== "off";
}

export interface PublicApiPolicyPatch {
  mode?: PublicApiMode;
  allowedIps?: string[];
  allowedOrigins?: string[];
  tokenRateLimitPerMin?: number;
}

/** Store a policy change. `public_api_enabled` follows the mode, so older readers see "on" for both open modes. */
export async function savePublicApiPolicy(siteId: string, patch: PublicApiPolicyPatch): Promise<void> {
  if (patch.mode !== undefined) {
    await setSiteSetting(siteId, PUBLIC_API_SETTING_KEYS.mode, patch.mode);
    await setSiteSetting(siteId, PUBLIC_API_SETTING_KEYS.enabled, patch.mode !== "off");
  }
  if (patch.allowedIps !== undefined) await setSiteSetting(siteId, PUBLIC_API_SETTING_KEYS.allowedIps, normalizeIpAllowlist(patch.allowedIps));
  if (patch.allowedOrigins !== undefined) await setSiteSetting(siteId, PUBLIC_API_SETTING_KEYS.allowedOrigins, normalizeOrigins(patch.allowedOrigins));
  if (patch.tokenRateLimitPerMin !== undefined) {
    await setSiteSetting(siteId, PUBLIC_API_SETTING_KEYS.tokenRateLimit, Math.max(1, Math.min(Math.floor(patch.tokenRateLimitPerMin), 100_000)));
  }
}

/**
 * The mode the pre-#406 on/off switch asks for. Switching "on" keeps a
 * restricted API restricted, so an older client can never open it to everyone.
 */
export async function modeForLegacySwitch(siteId: string, enabled: boolean): Promise<PublicApiMode> {
  if (!enabled) return "off";
  const current = modeFrom(await getSiteSetting<unknown>(siteId, PUBLIC_API_SETTING_KEYS.mode), true);
  return current === "restricted" ? "restricted" : "public";
}

/** Logged-in administrators and editors keep their access in every mode. */
export async function canUsePublicApiWhileOff(req: Request, res: Response): Promise<boolean> {
  const session = await resolveSession(req, res);
  return session !== null && BYPASS_ROLES.has(session.role);
}
