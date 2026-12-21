// SPDX-License-Identifier: MIT

import { describe, expect, it } from "vitest";
import { localizedPluginRoutePath, pluginActiveForRequest, pluginRouteRateBucket, requiresPluginCsrf, safePluginBlocksPage, safePluginExternalRedirect, safePluginPageSlug, safePluginRedirect } from "../../../src/lib/plugins/plugin-http.js";
import { runWithTenant } from "../../../src/lib/tenancy/context.js";

describe("requiresPluginCsrf", () => {
  it("keeps CSRF protection on plugin mutations", () => {
    expect(requiresPluginCsrf("POST")).toBe(true);
    expect(requiresPluginCsrf("PUT")).toBe(true);
    expect(requiresPluginCsrf("DELETE")).toBe(true);
  });

  it("does not require CSRF for read-only plugin routes", () => {
    expect(requiresPluginCsrf("GET")).toBe(false);
  });

  it("skips CSRF only when the registered route opts out", () => {
    expect(requiresPluginCsrf("POST", { csrf: false })).toBe(false);
    expect(requiresPluginCsrf("POST", {})).toBe(true);
  });
});

describe("safePluginRedirect", () => {
  it("allows a same-site path and refuses an address that leaves the site", () => {
    expect(safePluginRedirect("/request-sent?number=SUP-1")).toBe("/request-sent?number=SUP-1");
    expect(safePluginRedirect("https://evil.test/request-sent")).toBeNull();
    expect(safePluginRedirect("//evil.test/request-sent")).toBeNull();
    expect(safePluginRedirect("/request-sent\nSet-Cookie: a=b")).toBeNull();
  });
});

describe("safePluginExternalRedirect", () => {
  it("allows an https address on another website", () => {
    expect(safePluginExternalRedirect("https://shop.example/p/1?ref=mk")).toBe("https://shop.example/p/1?ref=mk");
    expect(safePluginExternalRedirect("  https://shop.example/  ")).toBe("https://shop.example/");
  });

  it("allows plain http only for this machine", () => {
    expect(safePluginExternalRedirect("http://localhost:3000/p/1")).toBe("http://localhost:3000/p/1");
    expect(safePluginExternalRedirect("http://shop.localhost/p/1")).toBe("http://shop.localhost/p/1");
    expect(safePluginExternalRedirect("http://127.0.0.1:8080/")).toBe("http://127.0.0.1:8080/");
    expect(safePluginExternalRedirect("http://shop.example/p/1")).toBeNull();
  });

  it("refuses paths, other schemes, credentials and anything that could break the header", () => {
    expect(safePluginExternalRedirect("/p/1")).toBeNull();
    expect(safePluginExternalRedirect("//shop.example/p/1")).toBeNull();
    expect(safePluginExternalRedirect("javascript:alert(1)")).toBeNull();
    expect(safePluginExternalRedirect("data:text/html,hi")).toBeNull();
    expect(safePluginExternalRedirect("https://user:pass@shop.example/")).toBeNull();
    expect(safePluginExternalRedirect("https://shop.example/\r\nSet-Cookie: a=b")).toBeNull();
    expect(safePluginExternalRedirect("https://shop.example/a b")).toBeNull();
    expect(safePluginExternalRedirect(`https://shop.example/${"a".repeat(2050)}`)).toBeNull();
    expect(safePluginExternalRedirect(42)).toBeNull();
  });
});

describe("safePluginPageSlug", () => {
  it("allows a page slug and refuses a path", () => {
    expect(safePluginPageSlug("support-ticket")).toBe("support-ticket");
    expect(safePluginPageSlug("/support/tickets")).toBeNull();
    expect(safePluginPageSlug("../ticket")).toBeNull();
    expect(safePluginPageSlug("Ticket")).toBeNull();
  });
});

describe("safePluginBlocksPage", () => {
  const block = { id: "b1", type: "core.html", version: 1, props: { html: '<p class="x">Hi</p><script>alert(1)</script>' } };

  it("keeps a valid page and fills the defaults", () => {
    const page = safePluginBlocksPage({ title: "  Phone  ", blocks: [block] });
    expect(page).toMatchObject({ title: "Phone", description: "", status: 200, template: null, noindex: false, canonicalPath: null });
    expect(page?.blocks).toHaveLength(1);
  });

  it("sanitizes block html as stored content is", () => {
    const html = String(safePluginBlocksPage({ title: "Phone", blocks: [block] })?.blocks[0]?.props["html"]);
    expect(html).toContain("Hi");
    expect(html).not.toContain("<script");
  });

  it("refuses a page without a title or blocks", () => {
    expect(safePluginBlocksPage({ blocks: [block] })).toBeNull();
    expect(safePluginBlocksPage({ title: "Phone" })).toBeNull();
    expect(safePluginBlocksPage("page")).toBeNull();
    expect(safePluginBlocksPage([block])).toBeNull();
  });

  it("allows only 200, 404 and 410", () => {
    expect(safePluginBlocksPage({ title: "x", blocks: [], status: 404 })?.status).toBe(404);
    expect(safePluginBlocksPage({ title: "x", blocks: [], status: 410 })?.status).toBe(410);
    expect(safePluginBlocksPage({ title: "x", blocks: [], status: 500 })?.status).toBe(200);
  });

  it("keeps only a slug template and a same-site canonical path", () => {
    const good = safePluginBlocksPage({ title: "x", blocks: [], template: "marketplace-product", canonicalPath: "/p/phone/1", noindex: true });
    expect(good).toMatchObject({ template: "marketplace-product", canonicalPath: "/p/phone/1", noindex: true });
    const bad = safePluginBlocksPage({ title: "x", blocks: [], template: "../x", canonicalPath: "//evil.example/p", noindex: "yes" });
    expect(bad).toMatchObject({ template: null, canonicalPath: null, noindex: false });
    expect(safePluginBlocksPage({ title: "x", blocks: [], canonicalPath: "https://evil.example/" })?.canonicalPath).toBeNull();
  });

  it("caps the title and description", () => {
    const page = safePluginBlocksPage({ title: "t".repeat(300), description: "d".repeat(900), blocks: [] });
    expect(page?.title).toHaveLength(200);
    expect(page?.description).toHaveLength(500);
  });
});

describe("pluginRouteRateBucket", () => {
  it("uses the plugin id and the key the route registered", () => {
    expect(
      pluginRouteRateBucket({
        pluginId: "acme.shop",
        path: "/ext/acme.shop/cart/items",
        rateLimit: { limit: 30, windowMs: 60_000, key: "cart" },
      }),
    ).toEqual({
      bucket: "plugin:acme.shop:cart",
      limit: 30,
      windowMs: 60_000,
    });
  });

  it("falls back to the route path and skips routes that did not ask", () => {
    expect(
      pluginRouteRateBucket({
        pluginId: "acme.shop",
        path: "/ext/acme.shop/storefront",
        rateLimit: { limit: 60, windowMs: 60_000 },
      })?.bucket,
    ).toBe("plugin:acme.shop:/ext/acme.shop/storefront");
    expect(pluginRouteRateBucket({ pluginId: "acme.shop", path: "/ext/acme.shop/cart" })).toBeNull();
  });
});

describe("pluginActiveForRequest", () => {
  const site = {
    tenantId: "tenant-b",
    siteId: "site-b",
    hostname: "b.example.com",
    userMode: "isolated" as const,
    databaseMode: "current" as const,
    rootSite: false,
  };

  it("only exposes routes of plugins active on the request's site", () => {
    runWithTenant({ ...site, activePluginIds: new Set(["acme.other"]) }, () => {
      expect(pluginActiveForRequest("acme.shop")).toBe(false);
      expect(pluginActiveForRequest("acme.other")).toBe(true);
    });
  });

  it("fails closed when the site's allowlist is unknown", () => {
    runWithTenant({ ...site, activePluginIds: null }, () => {
      expect(pluginActiveForRequest("acme.shop")).toBe(false);
    });
  });

  it("allows single-site requests, which have no allowlist", () => {
    expect(pluginActiveForRequest("acme.shop")).toBe(true);
  });
});

// Structured guard envelopes are additive; legacy clients retain their string errors.
describe("structured API errors", () => {
  it("uses stable guard codes without changing legacy output", async () => {
    const { pluginHttpErrorBody } = await import("../../../src/lib/plugins/plugin-http.js");
    expect(pluginHttpErrorBody(true, 429, "Too many requests")).toEqual({ error: { code: "rate_limited", message: "Too many requests" } });
    expect(pluginHttpErrorBody(true, 403, "Invalid CSRF token")).toEqual({ error: { code: "forbidden", message: "Invalid CSRF token" } });
    expect(pluginHttpErrorBody(false, 403, "Invalid CSRF token")).toEqual({ error: "Invalid CSRF token" });
  });
});

describe("localizedPluginRoutePath", () => {
  const locales = ["en-US", "nl-NL", "de-DE"];

  it("strips an active language prefix from a page path", () => {
    expect(localizedPluginRoutePath("GET", "/nl-NL/products", locales)).toBe("/products");
    expect(localizedPluginRoutePath("GET", "/de-DE/p/phone-12/0b0e3b52-0000-4000-8000-000000000001", locales)).toBe("/p/phone-12/0b0e3b52-0000-4000-8000-000000000001");
  });

  it("leaves paths without an active prefix alone", () => {
    expect(localizedPluginRoutePath("GET", "/products", locales)).toBeNull();
    expect(localizedPluginRoutePath("GET", "/fr-FR/products", locales)).toBeNull();
    expect(localizedPluginRoutePath("GET", "/nl-NL", locales)).toBeNull();
    expect(localizedPluginRoutePath("GET", "/nl-NL/", locales)).toBeNull();
  });

  it("never applies to API routes, writes, or a site with one language", () => {
    expect(localizedPluginRoutePath("GET", "/nl-NL/api/multivendor/out/x", locales)).toBeNull();
    expect(localizedPluginRoutePath("GET", "/nl-NL/ext/justflows.marketplace/x", locales)).toBeNull();
    expect(localizedPluginRoutePath("POST", "/nl-NL/products", locales)).toBeNull();
    expect(localizedPluginRoutePath("GET", "/en-US/products", ["en-US"])).toBeNull();
  });
});
