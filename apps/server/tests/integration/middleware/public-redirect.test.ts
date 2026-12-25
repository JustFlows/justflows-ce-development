// SPDX-License-Identifier: MIT
import express from "express";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/** What the plugin filter answers, and the contexts it was asked with. */
let answer: unknown = null;
let listening = true;
let staff = false;
let site: { siteId: string; tenantId: string; rootSite?: boolean } | undefined = { siteId: "site-b", tenantId: "ws-b" };
const asked: unknown[] = [];

vi.mock("../../../src/lib/plugins/plugin-runtime.js", () => ({
  getRuntimeHooks: () => ({
    has: (name: string) => listening && name === "site.publicRedirect",
    applyFilter: async (_name: string, value: unknown, context: unknown) => {
      asked.push(context);
      return answer ?? value;
    },
  }),
}));
vi.mock("../../../src/lib/tenancy/context.js", () => ({ getTenantContext: () => site }));
vi.mock("../../../src/lib/admin/admin-path.js", () => ({ getAdminPathConfig: async () => ({ path: "/control-room" }) }));
vi.mock("../../../src/lib/settings/site-visibility.js", () => ({ canViewUnpublishedSite: async () => staff }));

const { publicRedirect, publicRedirectTarget } = await import("../../../src/middleware/public-redirect.js");

let server: Server, endpoint: string;
beforeAll(async () => {
  const app = express();
  app.use(publicRedirect);
  app.use((_req, res) => res.send("page"));
  server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));
beforeEach(() => {
  answer = null;
  listening = true;
  staff = false;
  site = { siteId: "site-b", tenantId: "ws-b" };
  asked.length = 0;
});

const get = (path: string, init: RequestInit = {}) => fetch(endpoint + path, { redirect: "manual", ...init });

describe("site.publicRedirect (#419)", () => {
  it("sends a public page's visitors to the address a plugin returns, with the host's site", async () => {
    answer = "https://store.example.test/m/bee";
    const result = await get("/shop/phone?utm=1");
    expect(result.status).toBe(301);
    expect(result.headers.get("location")).toBe("https://store.example.test/m/bee");
    expect(result.headers.get("cache-control")).toBe("public, max-age=300");
    expect(asked).toEqual([{ siteId: "site-b", tenantId: "ws-b", rootSite: false, path: "/shop/phone" }]);
    expect((await get("/", { method: "HEAD" })).status).toBe(301);
  });

  it("never touches the APIs, the admin, assets, previews, POST or signed-in staff", async () => {
    answer = "https://store.example.test/";
    for (const path of ["/api/v1/x", "/ext/justflows.shop/a.js", "/admin", "/admin/login", "/control-room", "/control-room/plugins", "/.well-known/acme-challenge/t", "/jf-plugins.abcdef.js", "/theme.css", "/theme-assets/x.css", "/p?preview=1"]) {
      expect((await get(path)).status, path).toBe(200);
    }
    expect((await get("/page", { method: "POST" })).status).toBe(200);
    staff = true;
    expect((await get("/page")).status).toBe(200);
  });

  it("serves the page when nothing listens, without a site, or for an address it does not accept", async () => {
    answer = "https://store.example.test/";
    listening = false;
    expect((await get("/page")).status).toBe(200);
    listening = true;
    site = undefined;
    expect((await get("/page")).status).toBe(200);
    site = { siteId: "site-b", tenantId: "ws-b" };
    for (const bad of ["/relative", "//evil.test/x", "javascript:alert(1)", "https://user:pw@evil.test/", 42]) {
      answer = bad;
      expect((await get("/page")).status, String(bad)).toBe(200);
    }
  });

  it("accepts only absolute http(s) addresses without credentials", () => {
    expect(publicRedirectTarget("https://a.test/x?y=1")).toBe("https://a.test/x?y=1");
    expect(publicRedirectTarget("http://a.test")).toBe("http://a.test/");
    expect(publicRedirectTarget("ftp://a.test")).toBeNull();
    expect(publicRedirectTarget(null)).toBeNull();
    expect(publicRedirectTarget(`https://a.test/${"x".repeat(2000)}`)).toBeNull();
  });
});
