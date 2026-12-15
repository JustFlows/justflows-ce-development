// SPDX-License-Identifier: MIT

import { describe, expect, it } from "vitest";
import { toInternalAdminPath } from "../../../src/lib/admin/admin-path.js";
import { MAX_PLUGIN_ROUTE_PREFETCHES, adminPrefetchPaths, applyAdminCollapseAttributes, internalAdminUrl, pluginRouteAnswerPaths, applyAdminNavAttribute, applyAdminThemeAttribute, serializeAdminSsrData, ssrPrefetchHost } from "../../../src/lib/admin/admin-ssr.js";

describe("admin SSR", () => {
  it("prefetches shared and route data for the content screen", () => {
    const paths = adminPrefetchPaths("/admin/content");
    expect(paths).toContain("/api/site/identity");
    expect(paths).toContain("/api/updates");
    expect(paths).toContain("/api/plugins/admin-menu");
    expect(paths).toContain("/api/preferences");
    expect(paths).toContain("/api/i18n/en");
    expect(paths).toContain("/api/languages");
    expect(paths).toContain("/api/settings");
    expect(paths).toContain("/api/content-types");
    expect(paths).not.toContain("/api/content");
  });

  it("embeds the admin's own language and English only, not every catalog", () => {
    const paths = adminPrefetchPaths("/admin/platform/workspaces", "nl");
    expect(paths.filter((path) => path.startsWith("/api/i18n/")).sort()).toEqual(["/api/i18n/en", "/api/i18n/nl"]);
    expect(adminPrefetchPaths("/admin", "en").filter((path) => path.startsWith("/api/i18n/"))).toEqual(["/api/i18n/en"]);
    /** An unknown language never becomes a request path. */
    expect(adminPrefetchPaths("/admin", "../x").filter((path) => path.startsWith("/api/i18n/"))).toEqual(["/api/i18n/en"]);
  });

  it("prefetches what every page's sidebar asks", () => {
    for (const page of ["/admin", "/admin/media", "/admin/settings"]) {
      const paths = adminPrefetchPaths(page);
      expect(paths).toContain("/api/content-types");
      expect(paths).toContain("/api/comments?status=pending&limit=1");
    }
  });

  it("prefetches everything Home's own cards ask", () => {
    const paths = adminPrefetchPaths("/admin");
    for (const path of [
      "/api/dashboard/setup",
      "/api/plugins/dashboard-panels",
      "/api/security/center",
      "/api/dashboard/news",
      "/api/content?status=draft&limit=5",
      "/api/content?status=scheduled&limit=5",
    ]) {
      expect(paths).toContain(path);
    }
    expect(adminPrefetchPaths("/admin/media")).not.toContain("/api/security/center");
  });

  it("derives plugin badge, visibility and setup routes with the admin language", () => {
    const bodies: Record<string, unknown> = {
      "/api/plugins/admin-menu": {
        items: [
          { badgeUrl: "/api/store/badge", visibilityUrl: "/ext/justflows.desk/visible" },
          { badgeUrl: "/api/store/badge" },
          { badgeUrl: "https://example.com/x" },
          { badgeUrl: "/api/auth/../logout" },
        ],
      },
      "/api/dashboard/setup": { pluginSteps: [{ statusUrl: "/api/store/setup-status" }, { statusUrl: 42 }] },
      "/api/plugins/dashboard-panels": { panels: [{ visibilityUrl: "/api/desk/home-card" }, {}] },
    };
    const read = <T,>(key: string) => bodies[key] as T | undefined;
    expect(pluginRouteAnswerPaths("/admin", read, "nl")).toEqual([
      "/api/store/badge?locale=nl",
      "/ext/justflows.desk/visible?locale=nl",
      "/api/store/setup-status?locale=nl",
      "/api/desk/home-card?locale=nl",
    ]);
    /** Off Home only the sidebar's routes are asked. */
    expect(pluginRouteAnswerPaths("/admin/media", read, "en")).toEqual([
      "/api/store/badge?locale=en",
      "/ext/justflows.desk/visible?locale=en",
    ]);
  });

  it("asks a bounded number of plugin routes and nothing without answers", () => {
    const items = Array.from({ length: MAX_PLUGIN_ROUTE_PREFETCHES + 10 }, (_, i) => ({ badgeUrl: `/api/p${i}/badge` }));
    const read = <T,>(key: string) => (key === "/api/plugins/admin-menu" ? ({ items } as T) : undefined);
    expect(pluginRouteAnswerPaths("/admin", read, "en")).toHaveLength(MAX_PLUGIN_ROUTE_PREFETCHES);
    expect(pluginRouteAnswerPaths("/admin", () => undefined, "en")).toEqual([]);
  });

  it("prefetches for the page under a custom admin path, query included", () => {
    expect(internalAdminUrl("/control-room", "/control-room", toInternalAdminPath)).toBe("/admin");
    expect(internalAdminUrl("/control-room/content/new?type=page", "/control-room", toInternalAdminPath)).toBe(
      "/admin/content/new?type=page",
    );
    expect(adminPrefetchPaths(internalAdminUrl("/control-room", "/control-room", toInternalAdminPath))).toContain(
      "/api/dashboard/setup",
    );
    expect(internalAdminUrl("/elsewhere", "/control-room", toInternalAdminPath)).toBe("/elsewhere");
  });

  it("prefetches dynamic editor and plugin settings paths", () => {
    expect(adminPrefetchPaths("/admin/content/abc")).toContain("/api/content/abc");
    expect(adminPrefetchPaths("/admin/plugins/demo/settings")).toContain("/api/plugins/demo/settings");
    expect(adminPrefetchPaths("/admin/platform/sites/site-a")).toContain("/api/platform/sites/site-a");
    expect(adminPrefetchPaths("/admin/platform/sites/site-a/users")).toContain("/api/platform/sites/site-a/users?page=1&pageSize=50");
    expect(adminPrefetchPaths("/admin/platform/sites")).toContain("/api/platform/sites?page=1&pageSize=50");
    expect(adminPrefetchPaths("/admin/users")).toEqual(expect.arrayContaining(["/api/users?page=1&pageSize=50"]));
    expect(adminPrefetchPaths("/admin/users")).not.toContain("/api/users");
    expect(adminPrefetchPaths("/admin/platform/sites")).not.toContain("/api/platform/overview");
    expect(adminPrefetchPaths("/admin/platform/workspaces")).toContain("/api/platform/overview");
    expect(adminPrefetchPaths("/admin/themes/customize?preview=1")).toContain("/api/site/identity?preview=1");
  });

  it("prefetches languages for the menus screen so content can be scoped later", () => {
    const paths = adminPrefetchPaths("/admin/menus");
    expect(paths).toContain("/api/menus");
    expect(paths).toContain("/api/languages");
    expect(paths).toContain("/api/content-types");
    expect(paths).not.toContain("/api/content?type=page&status=published&limit=100");
  });

  it("prefetches as the browser host, not the loopback address", () => {
    expect(ssrPrefetchHost("demo.localhost", "demo.localhost:3000")).toBe("demo.localhost:3000");
    expect(ssrPrefetchHost("example.com", "example.com")).toBe("example.com");
    expect(ssrPrefetchHost("", undefined)).toBe("127.0.0.1");
  });

  it("cannot break out of the embedded JSON script", () => {
    const serialized = serializeAdminSsrData({ value: "</script><script>alert(1)</script>\u2028" });
    expect(serialized).not.toContain("<");
    expect(serialized).not.toContain("\u2028");
    expect(JSON.parse(serialized)).toEqual({ value: "</script><script>alert(1)</script>\u2028" });
  });

  it("puts only a known admin theme on <html>", () => {
    const template = '<!DOCTYPE html>\n<html lang="en">\n<head></head></html>';
    expect(applyAdminThemeAttribute(template, "dark")).toContain('<html data-jf-theme="dark" lang="en">');
    expect(applyAdminThemeAttribute(template, "light")).toContain('<html data-jf-theme="light" lang="en">');
    expect(applyAdminThemeAttribute(template, "system")).toBe(template);
    expect(applyAdminThemeAttribute(template, '"><script>')).toBe(template);
    expect(applyAdminThemeAttribute(template, undefined)).toBe(template);
  });

  it("marks <html> only when the sidebar is collapsed", () => {
    const template = '<!DOCTYPE html>\n<html lang="en">\n<head></head></html>';
    expect(applyAdminNavAttribute(template, "collapsed")).toContain('<html data-jf-nav="collapsed" lang="en">');
    expect(applyAdminNavAttribute(applyAdminThemeAttribute(template, "dark"), "collapsed")).toContain('<html data-jf-nav="collapsed" data-jf-theme="dark" lang="en">');
    expect(applyAdminNavAttribute(template, '"><script>')).toBe(template);
    expect(applyAdminNavAttribute(template, undefined)).toBe(template);
  });

  it("marks each collapsed menu on <html> independently", () => {
    const template = '<!DOCTYPE html>\n<html lang="en">\n<head></head></html>';
    expect(applyAdminCollapseAttributes(template, { jf_admin_settings_nav: "collapsed" })).toContain('<html data-jf-settings-nav="collapsed" lang="en">');
    const both = applyAdminCollapseAttributes(template, { jf_admin_nav: "collapsed", jf_admin_settings_nav: "collapsed" });
    expect(both).toContain('data-jf-nav="collapsed"');
    expect(both).toContain('data-jf-settings-nav="collapsed"');
    expect(applyAdminCollapseAttributes(template, { jf_admin_settings_nav: "x" })).toBe(template);
    expect(applyAdminCollapseAttributes(template, undefined)).toBe(template);
  });
});
