// SPDX-License-Identifier: MIT
import express from "express";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { PluginHttpRequest } from "@justflows/sdk";
import { PluginHttpRouter } from "@justflows/plugin-api";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

process.env.APP_SECRET = "test-secret-that-is-at-least-32-characters-long";
delete process.env.APP_URL;

/** The public read-only MCP tools (#177): what a client without a key or sign-in can list and call. */

const env = vi.hoisted(() => ({
  enabled: true,
  limit: 1000,
  mode: "public" as "public" | "restricted" | "off",
  active: ["acme.catalog"] as string[],
  seen: [] as PluginHttpRequest[],
}));

vi.mock("../../../../src/lib/ai/ai-settings.js", async (orig) => ({
  ...(await orig<typeof import("../../../../src/lib/ai/ai-settings.js")>()),
  isPublicMcpEnabled: async () => env.enabled,
  getPublicMcpRateLimit: async () => env.limit,
}));
vi.mock("../../../../src/lib/http/public-api-access.js", async (orig) => ({
  ...(await orig<typeof import("../../../../src/lib/http/public-api-access.js")>()),
  getPublicApiPolicy: async () => ({ mode: env.mode, allowedIps: [], allowedOrigins: [], tokenRateLimitPerMin: 60 }),
}));
vi.mock("../../../../src/lib/i18n/languages-db.js", async (orig) => ({
  ...(await orig<typeof import("../../../../src/lib/i18n/languages-db.js")>()),
  getDefaultLocale: async () => "en",
}));

const router = new PluginHttpRouter();
vi.mock("../../../../src/lib/plugins/plugin-runtime.js", async (orig) => ({
  ...(await orig<typeof import("../../../../src/lib/plugins/plugin-runtime.js")>()),
  getPluginLoader: () => ({ httpRouter: router }),
}));

const { runWithTenant } = await import("../../../../src/lib/tenancy/context.js");
const { default: mcpRouter } = await import("../../../../src/routes/ai/mcp.js");
const { csrfProtection } = await import("../../../../src/middleware/csrf.js");

const answer = (req: PluginHttpRequest) => {
  env.seen.push(req);
  return { body: { id: req.params["id"] ?? null, q: req.query["q"] ?? null, signedIn: req.session !== null } };
};

router.register("acme.catalog", "GET", "catalog/search", async (req) => answer(req), {
  mcp: { name: "acme_catalog_search", description: "Search the catalog.", capability: "content:read", public: true, inputSchema: { type: "object", properties: { q: { type: "string" } } } },
});
router.register("acme.catalog", "GET", "v1/items/:id", async (req) => answer(req), {
  publicApi: true,
  mcp: { name: "acme_catalog_item", description: "One item.", capability: "content:read", public: true },
});
router.register("acme.catalog", "GET", "catalog/limited", async (req) => answer(req), {
  rateLimit: { limit: 1, windowMs: 60_000 },
  mcp: { name: "acme_catalog_limited", description: "Rate limited.", capability: "content:read", public: true },
});
router.register("acme.catalog", "GET", "orders", async (req) => answer(req), {
  mcp: { name: "acme_orders_list", description: "The signed-in shopper's orders.", capability: "content:read" },
});
router.register("acme.catalog", "PUT", "catalog/items/:id", async (req) => answer(req), {
  mcp: { name: "acme_catalog_save", description: "Save an item.", capability: "content:update" },
});
router.register("acme.other", "GET", "other/search", async (req) => answer(req), {
  mcp: { name: "acme_other_search", description: "Another plugin's search.", capability: "content:read", public: true },
});

let server: Server;
let base: string;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use((_req, _res, next) =>
    runWithTenant({ siteId: "s1", tenantId: "t1", hostname: "site.test", userMode: "isolated", databaseMode: "current", activePluginIds: new Set(env.active) }, next));
  app.use("/api", csrfProtection);
  app.use("/api/mcp", mcpRouter);
  server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/mcp/public`;
});

afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

beforeEach(() => {
  env.enabled = true;
  env.limit = 1000;
  env.mode = "public";
  env.active = ["acme.catalog"];
  env.seen = [];
});

let nextId = 1;
async function rpc(method: string, params: unknown = {}, headers: Record<string, string> = {}) {
  const res = await fetch(base, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18", ...headers },
    body: JSON.stringify({ jsonrpc: "2.0", id: nextId++, method, params }),
  });
  const text = await res.text();
  return { res, body: text ? (JSON.parse(text) as { result?: Record<string, unknown>; error?: unknown }) : null };
}

async function names(): Promise<string[]> {
  return ((await rpc("tools/list")).body?.result?.["tools"] as Array<{ name: string }>).map((tool) => tool.name).sort();
}

async function call(name: string, args: Record<string, unknown> = {}, headers: Record<string, string> = {}) {
  const result = (await rpc("tools/call", { name, arguments: args }, headers)).body?.result as { content: Array<{ text: string }>; isError: boolean };
  return { isError: result.isError, text: result.content[0]!.text };
}

describe("/api/mcp/public", () => {
  it("answers 404 while public tools or MCP are off", async () => {
    env.enabled = false;
    expect((await rpc("tools/list")).res.status).toBe(404);
  });

  it("lists only the public read-only tools of active plugins, without sign-in or CSRF token", async () => {
    const { res, body } = await rpc("tools/list");
    expect(res.status).toBe(200);
    expect(await names()).toEqual(["acme_catalog_item", "acme_catalog_limited", "acme_catalog_search"]);
    const tools = body?.result?.["tools"] as Array<{ name: string; annotations: Record<string, unknown> }>;
    for (const tool of tools) expect(tool.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
  });

  it("leaves a public API route's tool out while the site's public API is not public", async () => {
    env.mode = "restricted";
    expect(await names()).not.toContain("acme_catalog_item");
    expect((await call("acme_catalog_item", { id: "i1" })).isError).toBe(true);
  });

  it("runs a public tool as a guest, ignoring any credential sent", async () => {
    const found = await call("acme_catalog_search", { q: "phone" }, { authorization: "Bearer jfk_anything" });
    expect(found.isError).toBe(false);
    expect(JSON.parse(found.text)).toEqual({ id: null, q: "phone", signedIn: false });
    expect(env.seen[0]!.session).toBeNull();
    expect(JSON.parse((await call("acme_catalog_item", { id: "i1" })).text)).toMatchObject({ id: "i1" });
  });

  it("answers every other tool as unknown: authenticated, writing, or of an inactive plugin", async () => {
    for (const name of ["acme_orders_list", "acme_catalog_save", "acme_other_search", "content_list"]) {
      const result = await call(name);
      expect(result.isError).toBe(true);
      expect(result.text).toMatch(/^Unknown tool/);
    }
    expect(env.seen).toEqual([]);
  });

  it("needs the path parameters", async () => {
    expect((await call("acme_catalog_item")).text).toMatch(/"id" is required/);
  });

  it("applies the route's own rate limit per client address", async () => {
    expect((await call("acme_catalog_limited")).isError).toBe(false);
    const again = await call("acme_catalog_limited");
    expect(again.isError).toBe(true);
    expect(again.text).toMatch(/Rate limited/);
  });

  it("limits calls per client address", async () => {
    env.limit = 2;
    const headers = { "x-forwarded-for": "203.0.113.9" };
    const statuses: number[] = [];
    for (let i = 0; i < 4; i++) statuses.push((await rpc("tools/list", {}, headers)).res.status);
    expect(statuses).toContain(429);
  });

  it("refuses GET and DELETE with 405", async () => {
    expect((await fetch(base)).status).toBe(405);
    expect((await fetch(base, { method: "DELETE" })).status).toBe(405);
  });
});
