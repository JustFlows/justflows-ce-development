// SPDX-License-Identifier: MIT

import type { PluginOutboundApi, PluginOutboundRequest, PluginOutboundResponse } from "@justflows/sdk";
import { guardedFetch, OutboundUrlError, readLimited } from "../ai/safe-fetch.js";

const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_BYTES = 1_048_576;
/**
 * The most a plugin may ask for (SDK 1.12.0; 10 MiB before). Large enough for a product feed of
 * tens of thousands of items; the default stays 1 MiB, so only a plugin that asks reads this much.
 */
export const OUTBOUND_MAX_BYTES = 40 * 1_048_576;
const METHODS = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]);

function bounded(value: number | undefined, fallback: number, max: number): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.min(Math.floor(value), max) : fallback;
}

/**
 * Private endpoints the installation's operator lets one plugin reach, such as a search server on
 * the same machine or private network: `PLUGIN_PRIVATE_ENDPOINTS="pluginId=http://127.0.0.1:8108,
 * other.plugin=https://10.0.0.5:9200"`. Each entry is one plugin and one exact origin (scheme, host
 * and port); only that plugin reaches only that origin, on any path. Set in the environment, so no
 * plugin and no site administrator can widen it. Malformed entries are ignored.
 */
export function privateEndpointOrigins(pluginId: string, value = process.env.PLUGIN_PRIVATE_ENDPOINTS ?? ""): Set<string> {
  const origins = new Set<string>();
  for (const entry of value.split(/[\s,]+/)) {
    const at = entry.indexOf("=");
    if (at < 1 || entry.slice(0, at) !== pluginId) continue;
    try {
      const url = new URL(entry.slice(at + 1));
      if ((url.protocol === "http:" || url.protocol === "https:") && !url.username && !url.password) origins.add(url.origin);
    } catch {
      /** Not a URL: ignored, like any other malformed entry. */
    }
  }
  return origins;
}

/** Whether `url` is on one of the plugin's allowed private origins. */
function onPrivateEndpoint(pluginId: string, url: string): boolean {
  try {
    const parsed = new URL(url);
    return !parsed.username && !parsed.password && privateEndpointOrigins(pluginId).has(parsed.origin);
  } catch {
    return false;
  }
}

/**
 * `ctx.outbound` for a plugin holding `network:outbound`: the same SSRF guard
 * and DNS pinning the host uses for agent fetches, applied to every redirect
 * hop, never to private or loopback addresses unless the operator allowed that
 * origin for this plugin (`PLUGIN_PRIVATE_ENDPOINTS`). Failures come back as values
 * so a plugin can record them without parsing error messages.
 */
export function createPluginOutboundApi(pluginId: string): PluginOutboundApi {
  return {
    async fetch(url: string, request: PluginOutboundRequest = {}): Promise<PluginOutboundResponse> {
      const method = (request.method ?? "GET").toUpperCase();
      if (!METHODS.has(method)) return { ok: false, code: "failed", error: `Method ${method} is not allowed` };
      const timeoutMs = bounded(request.timeoutMs, DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS);
      const maxBytes = bounded(request.maxBytes, DEFAULT_MAX_BYTES, OUTBOUND_MAX_BYTES);
      const headers: Record<string, string> = { "user-agent": `Justflows plugin ${pluginId}`, ...(request.headers ?? {}) };
      const body = request.body !== undefined && method !== "GET" && method !== "HEAD" ? { body: request.body } : {};
      try {
        /**
         * An operator-allowed private endpoint is fetched as is, without the SSRF guard, and its
         * redirects are not followed: a redirect could only lead somewhere the operator did not allow.
         */
        const response = onPrivateEndpoint(pluginId, url)
          ? await fetch(url, { method, headers, redirect: "manual", signal: AbortSignal.timeout(timeoutMs), ...body })
          : await guardedFetch(url, { method, headers, timeoutMs, ...body });
        const read = method === "HEAD" ? Buffer.alloc(0) : await readLimited(response, maxBytes);
        const out: Record<string, string> = {};
        response.headers.forEach((value, key) => {
          if (key !== "set-cookie") out[key] = value;
        });
        return { ok: true, status: response.status, headers: out, body: read.toString("utf8"), url: response.url || url };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (err instanceof OutboundUrlError) {
          return { ok: false, code: /larger than/.test(message) ? "too_large" : "blocked", error: message };
        }
        if (err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError")) {
          return { ok: false, code: "timeout", error: `No answer within ${timeoutMs} ms` };
        }
        return { ok: false, code: "failed", error: message.slice(0, 300) };
      }
    },
  };
}
