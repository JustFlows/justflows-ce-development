// @vitest-environment node

import { beforeAll, describe, expect, it } from "vitest";
import { preloadPages, render } from "../src/entry-server";

const ROUTES = [
  "/install", "/login", "/register", "/forgot-password", "/reset-password",
  "/admin", "/admin/content",
  "/admin/content/new", "/admin/content/example", "/admin/content/example/builder",
  "/admin/content-types", "/admin/media", "/admin/plugins", "/admin/plugins/demo/settings",
  "/admin/plugins/acme.example", "/admin/themes", "/admin/themes/customize",
  "/admin/design", "/admin/menus", "/admin/users", "/admin/settings", "/admin/settings/api", "/admin/comments",
  "/admin/marketplace", "/admin/settings/tools", "/admin/settings/diagnostics", "/admin/settings/updates", "/admin/settings/languages",
  "/admin/settings/security", "/admin/settings/security/web-server", "/admin/settings/security/integrity", "/admin/settings/security/header-grade", "/admin/settings/security/headers", "/admin/settings/security/advanced",
  "/admin/settings/account", "/admin/settings/security/audit", "/admin/settings/security/audit/settings", "/admin/reports",
  "/admin/plugins/justflows.store", "/admin/plugins/justflows.store/products",
];

describe("admin SSR routes", () => {
  /** The server awaits this once before rendering; route pages are lazily split. */
  beforeAll(() => preloadPages());

  for (const url of ROUTES) {
    it(`renders ${url} without browser globals`, () => {
      const html = render(url, { url, locale: "en", responses: {} });
      expect(html.length).toBeGreaterThan(20);
      expect(html).not.toContain("jf-route-loading");
    });
  }

  it("renders prefetched content into the initial HTML", () => {
    const html = render("/admin/content", {
      url: "/admin/content",
      locale: "en",
      responses: {
        "/api/languages": {
          status: 200,
          statusText: "OK",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            languages: [{ code: "en-US", isDefault: true }],
          }),
        },
        "/api/content?page=1&pageSize=50&group=1": {
          status: 200,
          statusText: "OK",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ items: [{ id: "1", type: "post", title: "SSR post", slug: "ssr", locale: "en-US", status: "published", updatedAt: "2026-08-26" }], total: 1, page: 1, pageSize: 50 }),
        },
      },
    });
    expect(html).toContain("SSR post");
  });

  it("renders one limits panel on a workspace", () => {
    const id = "workspace-1";
    const html = render(`/admin/platform/workspaces/${id}`, {
      url: `/admin/platform/workspaces/${id}`,
      locale: "en",
      responses: {
        [`/api/platform/tenants/${id}`]: {
          status: 200,
          statusText: "OK",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            workspace: {
              id,
              name: "Example workspace",
              slug: "example",
              status: "active",
              userMode: "shared",
              databaseMode: "current",
              createdAt: "2026-10-29T09:00:00.000Z",
              updatedAt: "2026-10-29T09:00:00.000Z",
            },
            sites: [],
            database: null,
            quotas: {
              meters: [{ key: "sites", scope: "workspace", label: "Sites", unit: "count", limit: null, used: 3 }],
            },
          }),
        },
      },
    });
    expect(html.match(/>Limits<\/h2>/g)).toHaveLength(1);
  });

  it("renders the Security Center from prefetched checks without a site grade", () => {
    const html = render("/admin/settings/security", {
      url: "/admin/settings/security",
      locale: "en",
      responses: {
        "/api/security/center": {
          status: 200,
          statusText: "OK",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            checkedAt: "2026-10-29T09:00:00.000Z",
            installationRoot: true,
            auditAvailable: true,
            checks: [
              {
                id: "runtime.debug",
                status: "fail",
                severity: "critical",
                kind: "configuration",
                scope: "installation",
                summary: "productionOn",
                checkedAt: "2026-10-29T09:00:00.000Z",
                href: null,
                evidence: {},
              },
              {
                id: "extensions.integrity",
                status: "unknown",
                severity: "info",
                kind: "configuration",
                scope: "installation",
                summary: "unavailable",
                checkedAt: "2026-10-29T09:00:00.000Z",
                href: null,
                evidence: {},
              },
              {
                id: "recovery.backup",
                status: "unknown",
                severity: "info",
                kind: "configuration",
                scope: "site",
                summary: "notVerified",
                checkedAt: "2026-10-29T09:00:00.000Z",
                href: null,
                evidence: {},
              },
            ],
          }),
        },
      },
    });
    expect(html).toContain("Security Center");
    expect(html).toContain("Debug mode is on while this process is in production.");
    expect(html).toContain("File integrity");
    expect(html).toContain("No backup has been verified");
    expect(html).toContain("Review security events");
    expect(html).toContain('href="/admin/settings/security/audit?view=security"');
    expect(html).not.toContain("Grade");
    expect(html).not.toContain("out of 100");
    expect(html).toContain("Web server setup");
  });

  it("renders the focused security event category from the Security Center link", () => {
    const html = render("/admin/settings/security/audit?view=security", {
      url: "/admin/settings/security/audit?view=security",
      locale: "en",
      responses: {},
    });
    expect(html).toContain("Security events");
    expect(html).toContain("All audit events");
    expect(html).toContain("Settings");
    expect(html).not.toContain("Email notifications");
  });

  it("renders audit controls on the dedicated settings page", () => {
    const html = render("/admin/settings/security/audit/settings", {
      url: "/admin/settings/security/audit/settings",
      locale: "en",
      responses: {},
    });
    expect(html).toContain("Audit settings");
    expect(html).toContain("Email notifications");
    expect(html).toContain("Retention");
  });

  it("hides installation setup from a subsite Security Center", () => {
    const html = render("/admin/settings/security", {
      url: "/admin/settings/security",
      locale: "en",
      responses: {
        "/api/security/center": {
          status: 200,
          statusText: "OK",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            checkedAt: "2026-10-29T09:00:00.000Z",
            installationRoot: false,
            auditAvailable: false,
            checks: [],
          }),
        },
      },
    });
    expect(html).toContain("Security Center");
    expect(html).not.toContain("Web server setup");
    expect(html).not.toContain("Copy the file for nginx");
  });

  it("renders the web server file for the host the administrator copies", () => {
    const html = render("/admin/settings/security/web-server", {
      url: "/admin/settings/security/web-server",
      locale: "en",
      responses: {
        "/api/security/web-server": {
          status: 200,
          statusText: "OK",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            installationRoot: true,
            htaccess: "current",
            accelConfigured: false,
            environments: [
              { id: "nginx", automatic: false, config: "location /uploads/ {\n    proxy_pass http://127.0.0.1:3000;\n}\n" },
              { id: "application", automatic: true, config: null },
            ],
          }),
        },
      },
    });
    expect(html).toContain("Web server");
    expect(html).toContain("nginx");
    expect(html).toContain("proxy_pass http://127.0.0.1:3000;");
    expect(html).toContain("Copy");
    expect(html).toContain("Applied by Justflows");
  });

  it("renders the integrity scan and the rescan action", () => {
    const html = render("/admin/settings/security/integrity", {
      url: "/admin/settings/security/integrity",
      locale: "en",
      responses: {
        "/api/security/integrity": {
          status: 200,
          statusText: "OK",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            installationRoot: true,
            core: "absent",
            packages: [
              {
                packageId: "acme.demo",
                packageType: "plugin",
                version: "1.0.0",
                status: "modified",
                modified: ["index.js"],
                missing: [],
                unexpected: [],
              },
            ],
          }),
        },
      },
    });
    expect(html).toContain("File integrity");
    expect(html).toContain("acme.demo");
    expect(html).toContain("index.js");
    expect(html).toContain("Scan again");
    expect(html).toContain("This installation has no signed core file manifest");
  });
});
