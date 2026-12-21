// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";
import { apiFeature, FEATURES, manageFeature, routeCovers } from "../../../src/lib/tenancy/feature-registry.js";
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
      for (const path of feature.adminPaths) expect(path).toMatch(/^\/admin\//);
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
});
