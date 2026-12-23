// SPDX-License-Identifier: MIT

import { beforeEach, describe, expect, it, vi } from "vitest";

const limits = new Map<string, number>();
let rootId: string | null = "root-site";

vi.mock("../../../src/lib/tenancy/quotas.js", () => ({
  quotaLimitMap: async () => limits,
  flagsTurnedOff: async (_siteId: string, keys: readonly string[]) => new Set(keys.filter((key) => limits.get(key) === 0)),
  enforceQuota: async (key: string) => (limits.get(key) === 0 ? { status: 403, error: "off", code: "feature_disabled", meter: key } : null),
  listMeterDefinitions: () => [],
}));
vi.mock("../../../src/lib/tenancy/registry.js", () => ({
  installationRootSiteId: async () => rootId,
}));
const held = new Map<string, { pluginId: string; reason: null; actionPath: null }>();
vi.mock("../../../src/lib/tenancy/plugin-holds.js", () => ({
  heldPluginsForSite: async () => held,
}));
vi.mock("../../../src/lib/content/content-types-db.js", () => ({
  listContentTypes: async () => [{ slug: "page" }, { slug: "post" }, { slug: "product" }, { slug: "event" }],
}));
vi.mock("../../../src/lib/domains/domain-settings.js", () => ({
  cachedDomainSettings: async () => ({ enabled: true }),
}));

import { allowPluginHook, contentTypesTurnedOff, disabledAdminPaths, disabledFeatureKeys, errorPageChangeBlock, pluginIdsTurnedOff, pluginsTurnedOff, settingsFieldsTurnedOff } from "../../../src/lib/tenancy/site-features.js";

describe("Settings → Storage and the own-storage switch", () => {
  beforeEach(() => {
    limits.clear();
    rootId = "root-site";
  });

  it("is removed from a website whose plan turns own storage off", async () => {
    limits.set("feature.ownStorage", 0);
    expect(await disabledAdminPaths("customer-site")).toContain("/admin/settings/storage");
  });

  it("stays when the switch is on or not set", async () => {
    expect(await disabledAdminPaths("customer-site")).not.toContain("/admin/settings/storage");
    limits.set("feature.ownStorage", 1);
    expect(await disabledAdminPaths("customer-site")).not.toContain("/admin/settings/storage");
  });

  it("always stays on the root site, which sets the platform's storage", async () => {
    limits.set("feature.ownStorage", 0);
    expect(await disabledAdminPaths("root-site")).not.toContain("/admin/settings/storage");
  });

  it("hides a plugin's pages on a website whose plugin switch is turned off", async () => {
    expect(await disabledAdminPaths("customer-site")).not.toContain("/admin/plugins/justflows.example");
    limits.set("justflows.example.enabled", 1);
    expect(await disabledAdminPaths("customer-site")).not.toContain("/admin/plugins/justflows.example");
    limits.set("justflows.example.enabled", 0);
    expect(await disabledAdminPaths("customer-site")).toContain("/admin/plugins/justflows.example");
  });

  it("ignores an off switch whose key is not a plugin id", async () => {
    limits.set("../evil.enabled", 0);
    limits.set("feature.enabled", 0);
    expect((await disabledAdminPaths("customer-site")).some((path) => path.startsWith("/admin/plugins/"))).toBe(false);
  });
});

describe("a plugin switch stored off", () => {
  const meters = [
    { key: "justflows.bookings.enabled", unit: "flag" as const },
    { key: "justflows.partners.enabled", unit: "flag" as const, whenUnset: "off" as const },
    { key: "justflows.bookings.services", unit: "count" as const },
  ];

  it("names only plugins whose flag is stored off", () => {
    const stored = new Map<string, number>([
      ["justflows.bookings.enabled", 0],
      ["justflows.partners.enabled", 1],
      ["justflows.bookings.services", 0],
      ["../evil.enabled", 0],
    ]);
    expect(pluginIdsTurnedOff(stored, meters)).toEqual(new Set(["justflows.bookings"]));
  });

  it("leaves a missing flag on, including one declared off until set", () => {
    expect(pluginIdsTurnedOff(new Map(), meters).size).toBe(0);
    expect(pluginIdsTurnedOff(new Map([["justflows.partners.enabled", 0]]), meters)).toEqual(new Set(["justflows.partners"]));
  });

  it("skips that plugin's site hooks and still allows a network handler", () => {
    const current = {
      siteId: "customer-site",
      activePluginIds: new Set(["justflows.bookings", "justflows.shop"]),
      networkPluginIds: new Set(["justflows.shop"]),
      disabledPluginIds: new Set(["justflows.bookings"]),
    };
    expect(allowPluginHook("justflows.bookings", "customer-site", "site", current)).toBe(false);
    expect(allowPluginHook("justflows.shop", "customer-site", "site", current)).toBe(true);
    expect(allowPluginHook("justflows.shop", "customer-site", "network", current)).toBe(true);
    expect(allowPluginHook("justflows.bookings", "other-site", "site", current)).toBe(true);
  });
});

describe("a plugin switch stored off", () => {
  const meters = [
    { key: "justflows.bookings.enabled", unit: "flag" as const },
    { key: "justflows.partners.enabled", unit: "flag" as const, whenUnset: "off" as const },
    { key: "justflows.bookings.services", unit: "count" as const },
  ];

  it("names only plugins whose flag is stored off", () => {
    const stored = new Map<string, number>([
      ["justflows.bookings.enabled", 0],
      ["justflows.partners.enabled", 1],
      ["justflows.bookings.services", 0],
      ["../evil.enabled", 0],
    ]);
    expect(pluginIdsTurnedOff(stored, meters)).toEqual(new Set(["justflows.bookings"]));
  });

  it("leaves a missing flag on, including one declared off until set", () => {
    expect(pluginIdsTurnedOff(new Map(), meters).size).toBe(0);
    expect(pluginIdsTurnedOff(new Map([["justflows.partners.enabled", 0]]), meters)).toEqual(new Set(["justflows.partners"]));
  });

  it("skips that plugin's site hooks and still allows a network handler", () => {
    const current = {
      siteId: "customer-site",
      activePluginIds: new Set(["justflows.bookings", "justflows.shop"]),
      networkPluginIds: new Set(["justflows.shop"]),
      disabledPluginIds: new Set(["justflows.bookings"]),
    };
    expect(allowPluginHook("justflows.bookings", "customer-site", "site", current)).toBe(false);
    expect(allowPluginHook("justflows.shop", "customer-site", "site", current)).toBe(true);
    expect(allowPluginHook("justflows.shop", "customer-site", "network", current)).toBe(true);
    expect(allowPluginHook("justflows.bookings", "other-site", "site", current)).toBe(true);
  });
});

describe("workspace plugin holds", () => {
  beforeEach(() => {
    limits.clear();
    held.clear();
  });

  it("turn a held plugin off on the site, so its hooks, jobs, and agent tools stop", async () => {
    expect([...(await pluginsTurnedOff("customer-site"))]).toEqual([]);
    held.set("justflows.store", { pluginId: "justflows.store", reason: null, actionPath: null });
    expect([...(await pluginsTurnedOff("customer-site"))]).toEqual(["justflows.store"]);
  });
});

describe("content type switches (#408)", () => {
  beforeEach(() => limits.clear());

  it("names the switched-off types, Pages and Posts by their own switch", async () => {
    limits.set("feature.pages", 0);
    limits.set("feature.contentType.product", 0);
    expect([...(await contentTypesTurnedOff("site-a"))].sort()).toEqual(["page", "product"]);
  });

  it("tells the admin each switched-off key once, so pickers can drop the type", async () => {
    limits.set("feature.posts", 0);
    limits.set("feature.contentType.event", 0);
    expect((await disabledFeatureKeys("site-a")).sort()).toEqual(["feature.contentType.event", "feature.posts"]);
  });

  it("hides the theme list but keeps the customizer under it", async () => {
    limits.set("feature.themes", 0);
    const paths = await disabledAdminPaths("site-a");
    expect(paths).toContain("/admin/themes$");
    expect(paths).not.toContain("/admin/themes/customize");
  });
});

describe("General settings sections (#408)", () => {
  beforeEach(() => limits.clear());

  it("names the fields of each switched-off section, and none while all are on", async () => {
    expect([...(await settingsFieldsTurnedOff("site-a"))]).toEqual([]);
    limits.set("feature.membership", 0);
    limits.set("feature.reading", 0);
    expect([...(await settingsFieldsTurnedOff("site-a"))].sort()).toEqual(["default_role", "posts_per_page", "users_can_register"]);
    limits.set("feature.mail", 0);
    const fields = await settingsFieldsTurnedOff("site-a");
    expect(fields.has("smtp_pass")).toBe(true);
    expect(fields.has("site_name")).toBe(false);
  });

  it("refuses maintenance mode and the 500 page while Site visibility is off, and leaves the other error pages", async () => {
    expect(await errorPageChangeBlock("site-a", { maintenance: { enabled: true } })).toBeNull();
    limits.set("feature.siteVisibility", 0);
    expect(await errorPageChangeBlock("site-a", { maintenance: { enabled: true } })).toMatchObject({ status: 403, code: "feature_disabled", meter: "feature.siteVisibility" });
    expect(await errorPageChangeBlock("site-a", { "500": {} })).toMatchObject({ status: 403 });
    expect(await errorPageChangeBlock("site-a", { "404": { source: "theme" } })).toBeNull();
  });
});
