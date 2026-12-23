// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";
import { adminPathDisabled, apiFeature, apiFeatures, contentTypeFeature, FEATURES, manageFeature, manageFeatures, routeCovers } from "../../../src/lib/tenancy/feature-registry.js";
import { listMeterDefinitions } from "../../../src/lib/tenancy/quotas.js";
import { MANAGE_API_FEATURES } from "../../../src/routes/manage-api/index.js";
import { SITE_FEATURES } from "../../../src/lib/tenancy/site-features.js";

describe("the feature registry (#408)", () => {
  it("defines every switch once, as a site flag meter with its label", () => {
    const keys = FEATURES.map((feature) => feature.key);
    expect(new Set(keys).size).toBe(keys.length);
    const meters = new Map(listMeterDefinitions("site").map((meter) => [meter.key, meter]));
    for (const feature of FEATURES) {
      expect(feature.key).toMatch(/^feature\.[a-zA-Z.-]+$/);
      expect(meters.get(feature.key), feature.key).toMatchObject({ unit: "flag", scope: "site", label: feature.label, owner: "core" });
      for (const path of feature.adminPaths) expect(path).toMatch(/^\/admin\/[a-z/-]+\$?$/);
      for (const route of [...(feature.api ?? []), ...(feature.manage ?? [])]) expect(route.prefix).toMatch(/^\/[a-z]/);
    }
  });

  it("is what the navigation and the management API read", () => {
    expect(SITE_FEATURES.map((feature) => feature.key)).toEqual(FEATURES.map((feature) => feature.key));
    expect(MANAGE_API_FEATURES).toContainEqual({ prefix: "/menus", feature: "feature.design", methods: ["POST", "PUT", "PATCH", "DELETE"] });
    expect(MANAGE_API_FEATURES).toContainEqual({ prefix: "/trash", feature: "feature.trash" });
  });

  it("matches a prefix and the paths below it, by method, exactly, or with open paths", () => {
    expect(routeCovers({ prefix: "/comments" }, "GET", "/comments")).toBe(true);
    expect(routeCovers({ prefix: "/comments" }, "GET", "/comments/1")).toBe(true);
    expect(routeCovers({ prefix: "/comments" }, "GET", "/commentsx")).toBe(false);
    expect(routeCovers({ prefix: "/menus", methods: ["PUT"] }, "put", "/menus/main")).toBe(true);
    expect(routeCovers({ prefix: "/menus", methods: ["PUT"] }, "GET", "/menus/main")).toBe(false);
    expect(routeCovers({ prefix: "/roles", exact: true }, "POST", "/roles/editor")).toBe(false);
    expect(routeCovers({ prefix: "/ai", except: ["/ai/settings"] }, "GET", "/ai/settings")).toBe(false);
    expect(routeCovers({ prefix: "/ai", except: ["/ai/settings"] }, "GET", "/ai/providers/site")).toBe(true);
  });

  it("gives each admin API route the switch the old per-route checks used", () => {
    const cases: Array<[string, string, string | null]> = [
      ["GET", "/trash", "feature.trash"],
      ["POST", "/comment-rules", "feature.comments"],
      ["PUT", "/settings/comments", "feature.comments"],
      ["GET", "/settings/general", null],
      ["PUT", "/settings/permalinks", "feature.permalinks"],
      ["PUT", "/settings/placeholders", "feature.placeholders"],
      ["PUT", "/settings/pwa", "feature.pwa"],
      ["GET", "/emails/templates", "feature.emails"],
      ["GET", "/css-providers", "feature.design"],
      ["GET", "/menus", null],
      ["DELETE", "/menus/footer", "feature.design"],
      ["POST", "/roles", "feature.roles"],
      ["PATCH", "/roles/editor", null],
      ["POST", "/media/regenerate", "feature.responsiveImages"],
      ["POST", "/media", null],
      ["PUT", "/security/headers", "feature.securityHeaders"],
      ["PUT", "/security/admin-path", "feature.securityAdminPath"],
      ["GET", "/security/overview", null],
      ["POST", "/import/wordpress", "feature.tools"],
      ["POST", "/static-export/run", "feature.tools"],
      ["GET", "/languages", "feature.languages"],
      ["GET", "/redirects", "feature.redirects"],
      ["GET", "/webhooks", "feature.webhooks"],
      ["PUT", "/custom-code", "feature.customCode"],
      ["GET", "/cdn", "feature.cdn"],
      ["GET", "/domains", "feature.customDomains"],
      ["GET", "/api-keys", "feature.api"],
      ["GET", "/plugins", "feature.plugins"],
      ["PUT", "/ai/settings", null],
      ["POST", "/ai/assistant/chat", "feature.ai"],
      ["GET", "/content", null],
    ];
    for (const [method, path, feature] of cases) expect(apiFeature(method, path), `${method} ${path}`).toBe(feature);
  });

  it("gives each management API route its switch", () => {
    expect(manageFeature("GET", "/comment-spam-policy")).toBe("feature.comments");
    expect(manageFeature("POST", "/roles")).toBe("feature.roles");
    expect(manageFeature("GET", "/email-templates")).toBe("feature.emails");
    expect(manageFeature("GET", "/content")).toBeNull();
  });

  it("lists every switch a request needs, so a menu change needs Design and Menus", () => {
    expect(apiFeatures("PUT", "/menus/main")).toEqual(["feature.design", "feature.menus"]);
    expect(apiFeatures("GET", "/menus")).toEqual([]);
    expect(apiFeatures("GET", "/privacy-requests/requests")).toEqual(["feature.dataRequests"]);
    expect(apiFeatures("PUT", "/privacy-requests/settings")).toEqual(["feature.dataRequests"]);
    expect(apiFeatures("GET", "/privacy-requests/export")).toEqual([]);
    expect(apiFeatures("POST", "/privacy-requests/erase")).toEqual([]);
    expect(apiFeatures("POST", "/settings/test-mail")).toEqual(["feature.mail"]);
    expect(apiFeatures("GET", "/settings/email/logs")).toEqual(["feature.mailLog"]);
    expect(apiFeatures("DELETE", "/settings/email/suppressions/x")).toEqual(["feature.mailLog"]);
    expect(apiFeatures("POST", "/settings/delete-website")).toEqual(["feature.deleteWebsite"]);
    expect(apiFeatures("POST", "/settings")).toEqual([]);
    expect(manageFeatures("DELETE", "/menus/footer")).toEqual(["feature.design", "feature.menus"]);
    expect(apiFeatures("GET", "/content")).toEqual([]);
  });

  it("covers the website builder: changes where other screens read the data, everything where only its own screen does", () => {
    const cases: Array<[string, string, string[]]> = [
      ["POST", "/content-types", ["feature.contentTypes"]],
      ["GET", "/content-types", []],
      ["PUT", "/taxonomies/category", ["feature.taxonomies"]],
      ["GET", "/taxonomies/category/terms", []],
      ["GET", "/themes", ["feature.themes"]],
      ["POST", "/themes/zine/activate", ["feature.themes"]],
      ["GET", "/themes/patterns", []],
      ["GET", "/themes/style-tokens", []],
      ["GET", "/themes/customize", ["feature.customizer"]],
      ["PATCH", "/themes/customize", ["feature.customizer"]],
      ["GET", "/templates", []],
      ["PUT", "/templates/single", ["feature.customizer"]],
      ["PUT", "/template-parts/footer", ["feature.customizer"]],
      ["PUT", "/headers", ["feature.customizer"]],
      ["GET", "/error-pages", []],
      ["PUT", "/error-pages", ["feature.customizer"]],
      ["POST", "/document-history/abc/restore", ["feature.customizer"]],
      ["PUT", "/widgets/sidebar", ["feature.widgets"]],
      ["GET", "/widgets", []],
      ["POST", "/patterns", ["feature.patterns"]],
      ["DELETE", "/reusable-blocks/1", ["feature.patterns"]],
      ["GET", "/reusable-blocks", []],
      ["GET", "/cookies", ["feature.cookies"]],
      ["PUT", "/cookies/overrides", ["feature.cookies"]],
    ];
    for (const [method, path, features] of cases) expect(apiFeatures(method, path), `${method} ${path}`).toEqual(features);
    expect(manageFeatures("PATCH", "/themes/customize")).toEqual(["feature.customizer"]);
    expect(manageFeatures("PUT", "/cookies")).toEqual(["feature.cookies"]);
    expect(manageFeatures("GET", "/themes")).toEqual([]);
  });

  it("offers the website builder's switches with labels, so ctx.quotas.meters() lists them for plugin settings", () => {
    const labels = new Map(listMeterDefinitions("site").map((meter) => [meter.key, meter.label]));
    for (const key of ["feature.pages", "feature.posts", "feature.contentTypes", "feature.taxonomies", "feature.themes", "feature.customizer", "feature.widgets", "feature.menus", "feature.patterns", "feature.cookies", "feature.publicTheme", "feature.contentType.account", "feature.contentType.auth", "feature.dataRequests", "feature.mail", "feature.mailLog", "feature.membership", "feature.siteVisibility", "feature.searchEngines", "feature.reading", "feature.deleteWebsite"]) {
      expect(labels.get(key), key).toMatch(/^[A-Z]/);
    }
    expect(labels.get("feature.publicTheme")).toBe("Public website");
  });

  it("names the switch of each content type's entries", () => {
    expect(contentTypeFeature("page")).toBe("feature.pages");
    expect(contentTypeFeature("post")).toBe("feature.posts");
    expect(contentTypeFeature("product")).toBe("feature.contentType.product");
    expect(contentTypeFeature("account")).toBe("feature.contentType.account");
    expect(contentTypeFeature("auth")).toBe("feature.contentType.auth");
  });

  it("hides a screen with those below it, or with `$` that screen only", () => {
    expect(adminPathDisabled("/admin/themes", ["/admin/themes$"])).toBe(true);
    expect(adminPathDisabled("/admin/themes/customize", ["/admin/themes$"])).toBe(false);
    expect(adminPathDisabled("/admin/themes/customize", ["/admin/themes"])).toBe(true);
    expect(adminPathDisabled("/admin/themesx", ["/admin/themes"])).toBe(false);
  });
});
