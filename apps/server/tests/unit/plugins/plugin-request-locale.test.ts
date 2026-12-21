// SPDX-License-Identifier: MIT

import { describe, expect, it } from "vitest";
import { pluginRequestLocale } from "../../../src/lib/plugins/plugin-http.js";

const ACTIVE = ["en-US", "nl-NL"];

function request(path: string, headers: Record<string, string>, cookies: Record<string, unknown> = {}) {
  const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return { path, cookies, get: (name: string) => lower[name.toLowerCase()] } as never;
}

describe("pluginRequestLocale", () => {
  it("uses the locale prefix of the storefront page that called", () => {
    const req = request("/ext/acme.shop/cart", { host: "a.test", referer: "https://a.test/nl-NL/shop" });
    expect(pluginRequestLocale(req, ACTIVE, "en-US")).toBe("nl-NL");
  });

  it("answers a plugin admin screen in the admin user's language", () => {
    const req = request(
      "/ext/acme.kyc/owner/submit",
      { host: "a.test", referer: "https://a.test/ext/acme.kyc/admin/index.html" },
      { jf_locale: "nl" },
    );
    expect(pluginRequestLocale(req, ACTIVE, "en-US")).toBe("nl-NL");
  });

  it("keeps the admin language when the site has no locale for it", () => {
    const req = request(
      "/ext/acme.kyc/owner/submit",
      { host: "a.test", referer: "https://a.test/ext/acme.kyc/admin/index.html" },
      { jf_locale: "de" },
    );
    expect(pluginRequestLocale(req, ACTIVE, "en-US")).toBe("de");
  });

  it("falls back to the browser language on an admin screen without the cookie", () => {
    const req = request("/ext/acme.kyc/owner", {
      host: "a.test",
      referer: "https://a.test/ext/acme.kyc/admin/index.html",
      "accept-language": "nl-BE,nl;q=0.9,en;q=0.8",
    });
    expect(pluginRequestLocale(req, ACTIVE, "en-US")).toBe("nl-NL");
  });

  it("ignores the admin cookie for storefront calls and other hosts", () => {
    const storefront = request("/ext/acme.shop/cart", { host: "a.test", referer: "https://a.test/shop" }, { jf_locale: "nl" });
    expect(pluginRequestLocale(storefront, ACTIVE, "en-US")).toBe("en-US");
    const foreign = request(
      "/ext/acme.kyc/owner",
      { host: "a.test", referer: "https://b.test/ext/acme.kyc/admin/index.html" },
      { jf_locale: "nl" },
    );
    expect(pluginRequestLocale(foreign, ACTIVE, "en-US")).toBe("en-US");
  });

  it("ignores a malformed admin language", () => {
    const req = request(
      "/ext/acme.kyc/owner",
      { host: "a.test", referer: "https://a.test/ext/acme.kyc/admin/index.html" },
      { jf_locale: "<script>" },
    );
    expect(pluginRequestLocale(req, ACTIVE, "en-US")).toBe("en-US");
  });
});
