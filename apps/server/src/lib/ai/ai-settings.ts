// SPDX-License-Identifier: MIT

import type { Request } from "express";
import { getTenantContext } from "../tenancy/context.js";
import { isInstallationRootRequest } from "../tenancy/access.js";
import { getSiteId, getSiteSetting, setSiteSetting } from "../settings/site-settings.js";
import { getManageApiRateLimit, isManageApiEnabled } from "../http/manage-api-settings.js";
import { siteFeatureEnabled } from "../tenancy/site-features.js";

/**
 * Site settings for bring-your-own-AI (#159). Every value is read per request,
 * so a change takes effect without a restart, and every read fails closed.
 *
 * - `mcp_enabled` — the MCP server at `/api/mcp`. Off by default, and it also
 *   requires the management API master switch (`manage_api_enabled`).
 * - `ai_assistant_enabled` — the in-admin assistant. Off by default.
 * - `ai_allow_private_endpoints` — lets an administrator point an
 *   OpenAI-compatible provider at a private or loopback address (a local
 *   Ollama or LM Studio). Never applies to `media_upload` source URLs. This
 *   is installation network policy, so only the root site can turn it on; on
 *   any other site the effective value is always false.
 * - `ai_user_daily_limit` — optional assistant requests per user per day.
 * - `mcp_rate_limit` — per-minute MCP ceiling per key/token and per IP; falls
 *   back to `manage_api_rate_limit`.
 * - `mcp_public_enabled` — the public read-only tools at `/api/mcp/public`
 *   (#177), without a key or sign-in. Off by default; also needs MCP on.
 * - `mcp_public_rate_limit` — per-minute ceiling per client address there;
 *   `MCP_PUBLIC_DEFAULT_RATE_LIMIT` when unset.
 */

/** Calls a minute per client address at the public MCP endpoint when no limit is set. */
export const MCP_PUBLIC_DEFAULT_RATE_LIMIT = 30;

export interface AiSettings {
  mcpEnabled: boolean;
  assistantEnabled: boolean;
  allowPrivateEndpoints: boolean;
  /** null means unlimited. */
  userDailyLimit: number | null;
  /** null means "use the management API limit". */
  mcpRateLimit: number | null;
  /** Public read-only tools without sign-in (#177). */
  mcpPublicEnabled: boolean;
  /** null means `MCP_PUBLIC_DEFAULT_RATE_LIMIT`. */
  mcpPublicRateLimit: number | null;
}

async function readBoolean(key: string): Promise<boolean> {
  try {
    const siteId = await getSiteId();
    if (!siteId) return false;
    return (await getSiteSetting<boolean>(siteId, key)) === true;
  } catch {
    return false;
  }
}

async function readPositiveInt(key: string): Promise<number | null> {
  try {
    const siteId = await getSiteId();
    if (!siteId) return null;
    const value = await getSiteSetting<number>(siteId, key);
    if (typeof value === "number" && Number.isFinite(value) && value > 0) {
      return Math.min(Math.floor(value), 100_000);
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * MCP is served only when the plan allows both MCP and the API, and both its
 * own switch and the management API are on. The management API is the master
 * switch: MCP tools run through it, so with the API off (on the site or in the
 * plan) no agent can connect, whatever the MCP switch says.
 */
export async function isMcpEnabled(): Promise<boolean> {
  const [allowed, api, mcp, manage] = await Promise.all([
    siteFeatureEnabled("feature.mcp").catch(() => false),
    siteFeatureEnabled("feature.api").catch(() => false),
    readBoolean("mcp_enabled"),
    isManageApiEnabled(),
  ]);
  return allowed && api && mcp && manage;
}

/** The public read-only tools answer only while MCP itself is served and their own switch is on. */
export async function isPublicMcpEnabled(): Promise<boolean> {
  const [mcp, open] = await Promise.all([isMcpEnabled(), readBoolean("mcp_public_enabled")]);
  return mcp && open;
}

export async function getPublicMcpRateLimit(): Promise<number> {
  return (await readPositiveInt("mcp_public_rate_limit")) ?? MCP_PUBLIC_DEFAULT_RATE_LIMIT;
}

export async function isAssistantEnabled(): Promise<boolean> {
  return readBoolean("ai_assistant_enabled");
}

export async function allowPrivateAiEndpoints(): Promise<boolean> {
  if (!isInstallationRootRequest()) return false;
  return readBoolean("ai_allow_private_endpoints");
}

export async function getAiUserDailyLimit(): Promise<number | null> {
  return readPositiveInt("ai_user_daily_limit");
}

export async function getMcpRateLimit(): Promise<number> {
  return (await readPositiveInt("mcp_rate_limit")) ?? (await getManageApiRateLimit());
}

export async function getAiSettings(): Promise<AiSettings> {
  const [mcpEnabled, assistantEnabled, allowPrivateEndpoints, userDailyLimit, mcpRateLimit, mcpPublicEnabled, mcpPublicRateLimit] =
    await Promise.all([
      readBoolean("mcp_enabled"),
      isAssistantEnabled(),
      allowPrivateAiEndpoints(),
      getAiUserDailyLimit(),
      readPositiveInt("mcp_rate_limit"),
      readBoolean("mcp_public_enabled"),
      readPositiveInt("mcp_public_rate_limit"),
    ]);
  return { mcpEnabled, assistantEnabled, allowPrivateEndpoints, userDailyLimit, mcpRateLimit, mcpPublicEnabled, mcpPublicRateLimit };
}

export class AiSettingsError extends Error {}

export async function saveAiSettings(patch: Partial<AiSettings>): Promise<AiSettings> {
  const siteId = await getSiteId();
  if (!siteId) throw new Error("Site is not installed");
  const mcpPatch = patch.mcpEnabled !== undefined || patch.mcpRateLimit !== undefined || patch.mcpPublicEnabled !== undefined || patch.mcpPublicRateLimit !== undefined;
  if (mcpPatch && !(await siteFeatureEnabled("feature.mcp", siteId))) {
    throw new AiSettingsError("MCP is not available on this website.");
  }
  if (
    (patch.assistantEnabled !== undefined || patch.allowPrivateEndpoints !== undefined || patch.userDailyLimit !== undefined) &&
    !(await siteFeatureEnabled("feature.ai", siteId))
  ) {
    throw new AiSettingsError("The AI agent is not available on this website.");
  }
  if (patch.mcpEnabled !== undefined) await setSiteSetting(siteId, "mcp_enabled", patch.mcpEnabled === true);
  if (patch.mcpPublicEnabled !== undefined) await setSiteSetting(siteId, "mcp_public_enabled", patch.mcpPublicEnabled === true);
  if (patch.mcpPublicRateLimit !== undefined) {
    await setSiteSetting(
      siteId,
      "mcp_public_rate_limit",
      patch.mcpPublicRateLimit && patch.mcpPublicRateLimit > 0 ? Math.min(Math.floor(patch.mcpPublicRateLimit), 100_000) : null,
    );
  }
  if (patch.assistantEnabled !== undefined) {
    await setSiteSetting(siteId, "ai_assistant_enabled", patch.assistantEnabled === true);
  }
  if (patch.allowPrivateEndpoints !== undefined) {
    if (patch.allowPrivateEndpoints === true && !isInstallationRootRequest()) {
      throw new AiSettingsError("Private provider addresses can only be allowed on the main site.");
    }
    await setSiteSetting(siteId, "ai_allow_private_endpoints", patch.allowPrivateEndpoints === true);
  }
  if (patch.userDailyLimit !== undefined) {
    await setSiteSetting(
      siteId,
      "ai_user_daily_limit",
      patch.userDailyLimit && patch.userDailyLimit > 0 ? Math.min(Math.floor(patch.userDailyLimit), 100_000) : null,
    );
  }
  if (patch.mcpRateLimit !== undefined) {
    await setSiteSetting(
      siteId,
      "mcp_rate_limit",
      patch.mcpRateLimit && patch.mcpRateLimit > 0 ? Math.min(Math.floor(patch.mcpRateLimit), 100_000) : null,
    );
  }
  return getAiSettings();
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]", "0.0.0.0"]);

/**
 * The public origin the MCP resource and OAuth issuer are advertised under.
 *
 * On a multisite request this is the site being served, so an agent for one
 * website is bound to that hostname and cannot be reused on another. A
 * single-site install keeps `APP_URL` when it names a real host; a loopback
 * `APP_URL` falls back to the request origin. The request origin relies on
 * `trust proxy` for the scheme.
 */
export function publicOrigin(req: Pick<Request, "protocol" | "get">): string {
  const siteHost = getTenantContext()?.hostname?.trim().toLowerCase();
  if (siteHost && !LOOPBACK_HOSTS.has(siteHost)) {
    return `${req.protocol}://${siteHost}`;
  }
  const configured = process.env.APP_URL?.trim();
  if (configured) {
    try {
      const url = new URL(configured);
      if ((url.protocol === "https:" || url.protocol === "http:") && !LOOPBACK_HOSTS.has(url.hostname)) {
        return url.origin;
      }
    } catch {
      // Fall through to the request origin.
    }
  }
  return `${req.protocol}://${req.get("host") ?? "localhost"}`;
}

/** The public read-only MCP endpoint (#177). No token is bound to it. */
export function mcpPublicUrl(req: Pick<Request, "protocol" | "get">): string {
  return `${publicOrigin(req)}/api/mcp/public`;
}

/** The MCP endpoint's canonical URL, which OAuth tokens are bound to. */
export function mcpResourceUrl(req: Pick<Request, "protocol" | "get">): string {
  return `${publicOrigin(req)}/api/mcp`;
}

/** Whether hosted connectors (claude.ai, ChatGPT) can reach this origin. */
export function isPublicHttpsOrigin(origin: string): boolean {
  try {
    const url = new URL(origin);
    if (url.protocol !== "https:") return false;
    const host = url.hostname.toLowerCase();
    if (LOOPBACK_HOSTS.has(host) || host.endsWith(".localhost") || host.endsWith(".local")) return false;
    if (/^(10|127)\./.test(host) || /^192\.168\./.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host)) return false;
    return true;
  } catch {
    return false;
  }
}
