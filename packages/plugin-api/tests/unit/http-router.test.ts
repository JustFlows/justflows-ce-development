import { describe, expect, it } from "vitest";
import { PluginHttpRouter } from "../../src/http-router.js";

describe("PluginHttpRouter", () => {
  it("rejects well-known path conflicts", () => {
    const router = new PluginHttpRouter();
    router.register("justflows.meta", "GET", "/sitemap.xml", async () => ({ body: "a" }));
    expect(() =>
      router.register("justflows.other", "GET", "/sitemap.xml", async () => ({ body: "b" })),
    ).toThrow(/already claimed/);
  });

  it("matches path parameters and prefers the more specific pattern", () => {
    const router = new PluginHttpRouter();
    router.register("acme.shop", "GET", "/api/v1/shop/products/:id", async () => ({ body: "one" }));
    router.register("acme.shop", "PATCH", "products/:id", async () => ({ body: "patch" }));

    const named = router.match("GET", "/api/v1/shop/products/sku-1");
    expect(named?.params).toEqual({ id: "sku-1" });

    const prefixed = router.match("PATCH", "/ext/acme.shop/products/sku-1");
    expect(prefixed?.route.pluginId).toBe("acme.shop");
    expect(prefixed?.params).toEqual({ id: "sku-1" });
  });

  it("stores the policy the plugin registered and drops it with the plugin", () => {
    const router = new PluginHttpRouter();
    router.register("acme.shop", "POST", "payments/hooks/:gateway/:token", async () => ({ body: "ok" }), {
      csrf: false,
      rawBody: true,
      rateLimit: { limit: 60, windowMs: 60_000, key: "payment-hook" },
    });

    const matched = router.match("POST", "/ext/acme.shop/payments/hooks/provider/token");
    expect(matched?.route.csrf).toBe(false);
    expect(matched?.route.rawBody).toBe(true);
    expect(matched?.route.rateLimit).toEqual({ limit: 60, windowMs: 60_000, key: "payment-hook" });

    router.removePlugin("acme.shop");
    expect(router.match("POST", "/ext/acme.shop/payments/hooks/provider/token")).toBeUndefined();
  });

  it("keeps a binary body limit for uploads and refuses one out of range", () => {
    const router = new PluginHttpRouter();
    router.register("acme.shop", "POST", "files/:id", async () => ({ body: "ok" }), { binaryBody: { maxBytes: 50_000_000 } });
    expect(router.match("POST", "/ext/acme.shop/files/1")?.route.binaryBody).toEqual({ maxBytes: 50_000_000 });
    expect(() =>
      router.register("acme.shop", "POST", "big", async () => ({ body: "x" }), { binaryBody: { maxBytes: 2 * 1024 ** 3 } }),
    ).toThrow(/maxBytes/);
    expect(() =>
      router.register("acme.shop", "POST", "both", async () => ({ body: "x" }), { rawBody: true, binaryBody: { maxBytes: 10 } }),
    ).toThrow(/cannot combine/);
  });

  it("rejects a rate limit that would not hold", () => {
    const router = new PluginHttpRouter();
    expect(() =>
      router.register("acme.shop", "POST", "cart/items", async () => ({ body: "ok" }), {
        rateLimit: { limit: 0, windowMs: 60_000 },
      }),
    ).toThrow(/rate limit/);
    expect(() =>
      router.register("acme.shop", "POST", "cart/items", async () => ({ body: "ok" }), {
        rateLimit: { limit: 30, windowMs: 60_000, key: "../cart" },
      }),
    ).toThrow(/rate-limit key/);
  });
});


describe("neutral plugin API namespaces", () => {
  it("shares handlers, parameters and policies with legacy aliases", () => {
    const router = new PluginHttpRouter(); router.setApiNamespace("justflows.store", "shop");
    const handler = async () => ({ body: "ok" });
    router.register("justflows.store", "POST", "checkout/:id", handler, { csrf: false, rawBody: true, rateLimit: { limit: 20, windowMs: 60000 } });
    const alias = router.match("POST", "/api/shop/checkout/123");
    const legacy = router.match("POST", "/ext/justflows.store/checkout/123");
    expect(alias).toEqual(legacy); expect(alias?.route.handler).toBe(handler);
    expect(router.url("justflows.store", "checkout")).toBe("/api/shop/checkout");
    expect(alias?.route.rawBody).toBe(true); expect(alias?.route.csrf).toBe(false);
    router.removePlugin("justflows.store"); expect(router.match("POST", "/api/shop/checkout/123")).toBeUndefined();
    router.setApiNamespace("justflows.other", "shop");
  });
  it("rejects reserved namespaces, duplicate owners and overlapping explicit routes", () => {
    const router = new PluginHttpRouter();
    expect(() => router.setApiNamespace("justflows.store", "users")).toThrow(/reserved/);
    router.setApiNamespace("justflows.store", "shop");
    expect(() => router.setApiNamespace("justflows.other", "shop")).toThrow(/claimed/);
    expect(() => router.register("justflows.other", "GET", "/api/shop/checkout", async () => ({}))).toThrow(/claimed/);
    router.register("justflows.store", "GET", "checkout", async () => ({}));
    expect(() => router.register("justflows.store", "GET", "/api/shop/checkout", async () => ({}))).toThrow(/claimed/);
  });
  it("preserves legacy defaults for plugins without a namespace", () => {
    const router = new PluginHttpRouter();
    expect(router.url("justflows.example", "read")).toBe("/ext/justflows.example/read");
    expect(router.isPublicApiPath("/api/users")).toBe(false);
  });

  it("puts a GET route behind the public API when it asks (justflows-ce#406)", () => {
    const router = new PluginHttpRouter();
    router.register("justflows.shop", "GET", "v1/catalog", async () => ({ body: {} }), { publicApi: true, structuredErrors: true });
    expect(router.match("GET", "/ext/justflows.shop/v1/catalog")?.route.publicApi).toBe(true);
    router.register("justflows.shop", "GET", "v1/other", async () => ({ body: {} }));
    expect(router.match("GET", "/ext/justflows.shop/v1/other")?.route.publicApi).toBeUndefined();
  });

  it("refuses publicApi on a write route, with network or mcp, or as anything but true", () => {
    const router = new PluginHttpRouter();
    const handler = async () => ({ body: {} });
    expect(() => router.register("justflows.shop", "POST", "v1/write", handler, { publicApi: true })).toThrow(/only put GET routes/);
    expect(() => router.register("justflows.shop", "GET", "v1/net", handler, { publicApi: true, network: true })).toThrow(/publicApi and network/);
    expect(() =>
      router.register("justflows.shop", "GET", "v1/tool", handler, {
        publicApi: true,
        mcp: { name: "shop_catalog", description: "Catalog", capability: "content:read" },
      }),
    ).toThrow(/public API route to agents unless the tool is public/);
    expect(() => router.register("justflows.shop", "GET", "v1/bad", handler, { publicApi: false as unknown as true })).toThrow(/only set publicApi to true/);
  });

  it("offers a GET route as a public read-only MCP tool, also behind the public API (#177)", () => {
    const router = new PluginHttpRouter();
    const handler = async () => ({ body: {} });
    router.register("justflows.shop", "GET", "v1/catalog", handler, {
      publicApi: true,
      mcp: { name: "shop_catalog_search", description: "Search the catalog", capability: "content:read", public: true, annotations: { idempotentHint: true } },
    });
    const tool = router.match("GET", "/ext/justflows.shop/v1/catalog")?.route.mcp;
    expect(tool?.public).toBe(true);
    /** A public tool is always read-only, whatever the annotations say. */
    expect(tool?.annotations).toEqual({ readOnlyHint: true, destructiveHint: false, idempotentHint: true });
    router.register("justflows.shop", "GET", "v1/private", handler, { mcp: { name: "shop_private", description: "Private", capability: "content:read" } });
    expect(router.match("GET", "/ext/justflows.shop/v1/private")?.route.mcp?.public).toBeUndefined();
  });

  it("refuses a public tool on a write route, marked not read-only, or as anything but true", () => {
    const router = new PluginHttpRouter();
    const handler = async () => ({ body: {} });
    const tool = (extra: Record<string, unknown>) => ({ name: "shop_tool", description: "Tool", capability: "content:read", ...extra });
    expect(() => router.register("justflows.shop", "POST", "v1/write", handler, { mcp: tool({ public: true }) })).toThrow(/only offer a GET route as a public MCP tool/);
    expect(() => router.register("justflows.shop", "GET", "v1/write", handler, { mcp: tool({ public: true, annotations: { readOnlyHint: false } }) })).toThrow(/cannot be public and not read-only/);
    expect(() => router.register("justflows.shop", "GET", "v1/odd", handler, { mcp: tool({ public: "yes" }) as never })).toThrow(/only set public to true/);
  });
});

