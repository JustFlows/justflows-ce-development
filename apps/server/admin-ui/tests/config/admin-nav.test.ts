import { describe, expect, it } from "vitest";
import {
  ADMIN_NAV_DOMAINS,
  buildNavDomains,
  canAccessPath,
  contentEditorNav,
  contentEditorsFor,
  filterDomainsByRole,
  filterDomainsForMode,
  findDomainForPath,
  isDomainActive,
  localizedLabel,
  navLabel,
  navRuleFor,
  pluginCapabilities,
  pluginPageRoles,
  pluginSectionSlug,
  parsePluginSections,
  showsSectionTabs,
  shownEditors,
  filterDomainsByVisibility,
  visibilityUrlsOf,
} from "../../src/config/admin-nav";
import { isIconName } from "../../src/components/Icon";
import { developerModeDefault } from "../../src/components/DeveloperModeProvider";

describe("navRuleFor", () => {
  it("matches a nested route to its owning nav rule", () => {
    expect(navRuleFor("/admin/users")).toBe("/admin/users");
    expect(navRuleFor("/admin/users/some-id")).toBe("/admin/users");
    expect(navRuleFor("/admin/settings/security/headers")).toBe("/admin/settings/security/headers");
    expect(navRuleFor("/admin/settings/security")).toBe("/admin/settings/security");
  });

  it("returns null for a page with no core rule", () => {
    expect(navRuleFor("/admin/content")).toBeNull();
    expect(navRuleFor("/admin/settings")).toBeNull();
  });
});

describe("canAccessPath", () => {
  it("opens design pages to a custom role with design:manage (justflows-ce#314)", () => {
    expect(canAccessPath("site-designer", "/admin/widgets")).toBe(false);
    expect(canAccessPath("site-designer", "/admin/widgets", { capabilities: ["design:manage"] })).toBe(true);
    expect(canAccessPath("site-designer", "/admin/themes", { capabilities: ["design:read"] })).toBe(false);
    expect(canAccessPath("author", "/admin/widgets", { capabilities: ["design:read"] })).toBe(false);
  });

  it("opens a plugin's pages to a custom role holding one of its capabilities", () => {
    const items = [
      { pluginId: "acme.shop", id: "home", label: "Shop", path: "/admin/plugins/acme.shop", icon: "🛍", domain: "extensions", capabilities: ["orders:read", "orders:update"] },
      { pluginId: "acme.desk", id: "home", label: "Desk", path: "/admin/plugins/acme.desk", icon: "💬", domain: "extensions", roles: ["administrator", "editor"], capabilities: ["tickets:read"] },
    ];
    const audience = { pluginPageRoles: pluginPageRoles(items), pluginCapabilities: pluginCapabilities(items) };
    expect(canAccessPath("viewer", "/admin/plugins/acme.shop/orders", { ...audience, capabilities: ["orders:read"] })).toBe(true);
    expect(canAccessPath("viewer", "/admin/plugins/acme.desk", { ...audience, capabilities: ["tickets:read"] })).toBe(true);
    /** Another plugin's capability, or none, keeps the role rule. */
    expect(canAccessPath("viewer", "/admin/plugins/acme.shop", { ...audience, capabilities: ["tickets:read"] })).toBe(false);
    expect(canAccessPath("viewer", "/admin/plugins/acme.shop", audience)).toBe(false);
    expect(canAccessPath("editor", "/admin/plugins/acme.shop", audience)).toBe(true);
  });

  it("opens Users to a custom role with users:read, not role-gated pages", () => {
    expect(canAccessPath("viewer", "/admin/users", { capabilities: ["users:read"] })).toBe(true);
    expect(canAccessPath("viewer", "/admin/media", { capabilities: ["media:read"] })).toBe(false);
    expect(canAccessPath("viewer", "/admin/plugins", { capabilities: ["plugins:read"] })).toBe(false);
  });

  it("denies everything without a role", () => {
    expect(canAccessPath(null, "/admin/content")).toBe(false);
    expect(canAccessPath(undefined, "/admin")).toBe(false);
  });

  it("allows any admin-eligible role onto a page with no core rule", () => {
    for (const role of ["administrator", "editor", "author", "contributor"]) {
      expect(canAccessPath(role, "/admin/content")).toBe(true);
      expect(canAccessPath(role, "/admin/settings")).toBe(true);
    }
  });

  it("gates Users to administrator and editor only", () => {
    expect(canAccessPath("administrator", "/admin/users")).toBe(true);
    expect(canAccessPath("editor", "/admin/users")).toBe(true);
    expect(canAccessPath("author", "/admin/users")).toBe(false);
    expect(canAccessPath("contributor", "/admin/users")).toBe(false);
  });

  it("gates Media to everyone but a contributor", () => {
    expect(canAccessPath("author", "/admin/media")).toBe(true);
    expect(canAccessPath("contributor", "/admin/media")).toBe(false);
  });

  it("gates the admin-only sections to administrator alone", () => {
    for (const path of ["/admin/marketplace", "/admin/settings/tools", "/admin/settings/diagnostics", "/admin/settings/updates", "/admin/settings/security", "/admin/settings/security/audit"]) {
      expect(canAccessPath("administrator", path)).toBe(true);
      expect(canAccessPath("editor", path)).toBe(false);
    }
  });

  it("hides an admin path when the website turned that feature off", () => {
    expect(canAccessPath("administrator", "/admin/comments", { disabledPaths: ["/admin/comments"] })).toBe(false);
    expect(canAccessPath("administrator", "/admin/settings/account", { disabledPaths: ["/admin/settings/security/headers"] })).toBe(true);
    expect(canAccessPath("administrator", "/admin/settings/security/headers", { disabledPaths: ["/admin/settings/security/headers"] })).toBe(false);
    /** `$` switches off that screen only: the theme list goes, the customizer under it stays (#408). */
    expect(canAccessPath("administrator", "/admin/themes", { disabledPaths: ["/admin/themes$"] })).toBe(false);
    expect(canAccessPath("administrator", "/admin/themes/customize", { disabledPaths: ["/admin/themes$"] })).toBe(true);
    expect(canAccessPath("administrator", "/admin/themes/customize", { disabledPaths: ["/admin/themes/customize"] })).toBe(false);
  });

  it("leaves Users > Your account open to every admin-eligible role, and the old address too", () => {
    for (const role of ["administrator", "editor", "author", "contributor"]) {
      expect(canAccessPath(role, "/admin/settings/account")).toBe(true);
      expect(canAccessPath(role, "/admin/settings/account")).toBe(true);
    }
    expect(canAccessPath("author", "/admin/users")).toBe(false);
    expect(canAccessPath("author", "/admin/users/some-other-user")).toBe(false);
  });

  it("puts Your account in the Users menu, alone for roles that cannot list users", () => {
    const users = (role: string) => filterDomainsByRole(ADMIN_NAV_DOMAINS, role).find((domain) => domain.slug === "users");
    expect(users("administrator")?.items.map((item) => item.to)).toEqual(["/admin/settings/account", "/admin/settings/data-requests"]);
    expect(users("author")?.items.map((item) => item.to)).toEqual(["/admin/settings/account"]);
  });

  it("opens the users list as its own page, outside Settings, and Your account inside it", () => {
    const people = (role: string) => filterDomainsByRole(ADMIN_NAV_DOMAINS, role).find((domain) => domain.slug === "people");
    expect(people("administrator")?.group).toBeUndefined();
    expect(people("administrator")?.items.map((item) => item.to)).toEqual(["/admin/users"]);
    expect(people("author")).toBeUndefined();
    expect(findDomainForPath("/admin/users")?.slug).toBe("people");
    expect(findDomainForPath("/admin/users/some-user")?.slug).toBe("people");
    expect(findDomainForPath("/admin/settings/account")?.slug).toBe("users");
  });

  it("hides installation pages from a site that is not the main site", () => {
    const site = { installationRoot: false, platformOperator: false };
    expect(canAccessPath("administrator", "/admin/settings/updates", site)).toBe(false);
    expect(canAccessPath("administrator", "/admin/settings/diagnostics", site)).toBe(false);
    expect(canAccessPath("administrator", "/admin/marketplace", site)).toBe(false);
    expect(canAccessPath("administrator", "/admin/marketplace", { installationRoot: true })).toBe(true);
    expect(canAccessPath("administrator", "/admin/platform", site)).toBe(false);
    expect(canAccessPath("administrator", "/admin/platform/sites/site-a", site)).toBe(false);
    expect(canAccessPath("administrator", "/admin/platform/sites/site-a", { installationRoot: true, platformOperator: true })).toBe(true);
    expect(canAccessPath("administrator", "/admin/settings", site)).toBe(true);
    expect(canAccessPath("administrator", "/admin/settings/tools", site)).toBe(true);
    expect(canAccessPath("administrator", "/admin/settings/account", site)).toBe(true);
    const filtered = filterDomainsByRole(ADMIN_NAV_DOMAINS, "administrator", site);
    const paths = filtered.flatMap((domain) => domain.items.map((item) => item.to));
    expect(paths).not.toContain("/admin/settings/updates");
    expect(paths).not.toContain("/admin/settings/diagnostics");
    expect(paths).not.toContain("/admin/settings/security/web-server");
    expect(paths).not.toContain("/admin/settings/security/integrity");
    expect(paths).not.toContain("/admin/marketplace");
    expect(paths).not.toContain("/admin/platform/workspaces");
    expect(paths).not.toContain("/admin/platform/sites");
    expect(paths).not.toContain("/admin/platform/defaults");
    expect(paths).toContain("/admin/settings/tools");
    expect(paths).toContain("/admin/settings");
  });
});

describe("filterDomainsByRole", () => {
  it("drops items an author can't open, and empties domains left with none", () => {
    const filtered = filterDomainsByRole(ADMIN_NAV_DOMAINS, "author");
    const paths = filtered.flatMap((d) => d.items.map((i) => i.to));

    expect(paths).toContain("/admin/content");
    expect(paths).toContain("/admin/media");
    expect(paths).not.toContain("/admin/comments");
    expect(paths).not.toContain("/admin/users");
    // Extensions domain (plugins + marketplace) has nothing an author can open.
    expect(filtered.find((d) => d.slug === "extensions")).toBeUndefined();
  });

  it("keeps every populated domain for an administrator", () => {
    const filtered = filterDomainsByRole(ADMIN_NAV_DOMAINS, "administrator");
    expect(filtered.map((d) => d.slug)).toEqual(
      ADMIN_NAV_DOMAINS.filter((d) => d.items.length > 0).map((d) => d.slug),
    );
    expect(filtered.find((d) => d.slug === "commerce")).toBeUndefined();
  });
});

describe("content editor plugin sections", () => {
  it("lists each published section instead of one plugin screen", () => {
    const nav = contentEditorNav({
      contentLabel: "Content",
      discussionLabel: "Discussion",
      revisionsLabel: "Revisions",
      advancedLabel: "Advanced",
      pluginLabel: "Product data",
      pluginSections: [
        { id: "images", label: "Images" },
        { id: "pricing", label: "Pricing" },
      ],
      panels: [{ id: "panel:justflows.meta:seo", label: "SEO" }],
    });
    expect(nav.map((item) => item.label)).toEqual([
      "Content",
      "Images",
      "Pricing",
      "SEO",
      "Discussion",
      "Revisions",
      "Advanced",
    ]);
    expect(nav.map((item) => item.id)).toContain("plugin:pricing");
  });

  it("keeps the single plugin label when the frame has not published sections", () => {
    const nav = contentEditorNav({
      contentLabel: "Content",
      discussionLabel: "Discussion",
      revisionsLabel: "Revisions",
      advancedLabel: "Advanced",
      pluginLabel: "Product data",
    });
    expect(nav.map((item) => item.label)).toContain("Product data");
  });

  it("lists the sections of several plugins that extend one content type", () => {
    const nav = contentEditorNav({
      contentLabel: "Content",
      discussionLabel: "Discussion",
      revisionsLabel: "Revisions",
      advancedLabel: "Advanced",
      plugins: [
        { label: "Product data", sections: [{ id: "pricing", label: "Pricing" }, { id: "inventory", label: "Inventory" }] },
        { label: "Booking", sections: [] },
      ],
    });
    expect(nav.map((item) => [item.id, item.label])).toEqual([
      ["content", "Content"],
      ["plugin:0:pricing", "Pricing"],
      ["plugin:0:inventory", "Inventory"],
      ["plugin:1", "Booking"],
      ["discussion", "Discussion"],
      ["revisions", "Revisions"],
      ["advanced", "Advanced"],
    ]);
  });

  it("finds every plugin page embedded for a content type, in menu order", () => {
    const base = { label: "x", path: "p", icon: "", domain: "commerce" };
    const items = [
      { ...base, pluginId: "justflows.shop", id: "catalog", contentType: "product", adminAppUrl: "/a" },
      { ...base, pluginId: "justflows.shop", id: "products", contentType: "product" },
      { ...base, pluginId: "justflows.bookings", id: "service", contentType: "product", adminAppUrl: "/b" },
      { ...base, pluginId: "acme.other", id: "x", contentType: "post", adminAppUrl: "/c" },
    ];
    expect(contentEditorsFor(items, "product").map((item) => item.pluginId)).toEqual(["justflows.shop", "justflows.bookings"]);
    expect(contentEditorsFor(items, undefined)).toEqual([]);
  });

  it("shows an editor with a visibility route only once it answered visible", () => {
    const base = { label: "x", path: "p", icon: "", domain: "commerce" };
    const items = [
      { ...base, pluginId: "justflows.shop", id: "catalog", contentType: "product", adminAppUrl: "/a" },
      { ...base, pluginId: "acme.listing", id: "listing", contentType: "product", adminAppUrl: "/b", visibilityUrl: "/api/acme/listing/menu" },
    ];
    expect(shownEditors(items, {}).map((item) => item.id)).toEqual(["catalog"]);
    expect(shownEditors(items, { "/api/acme/listing/menu": true }).map((item) => item.id)).toEqual(["catalog", "listing"]);
  });

  it("hides menu pages, section tabs included, until their visibility route answers visible", () => {
    const page = (key: string, visibilityUrl?: string) => ({ key, to: `/plugins/acme/${key}`, icon: "box", ...(visibilityUrl ? { visibilityUrl } : {}) });
    const domains = [
      { key: "content", slug: "content", icon: "file", items: [page("posts")] },
      { key: "acme", slug: "plugin:acme", icon: "box", items: [page("merchants"), page("store", "/api/acme/store/menu")] },
      { key: "only", slug: "plugin:only", icon: "box", items: [page("store", "/api/only/menu")] },
    ];
    expect(visibilityUrlsOf([...domains, ...domains])).toEqual(["/api/acme/store/menu", "/api/only/menu"]);
    const hidden = filterDomainsByVisibility(domains, {});
    expect(hidden.map((domain) => [domain.slug, domain.items.map((item) => item.key)])).toEqual([["content", ["posts"]], ["plugin:acme", ["merchants"]]]);
    expect(hidden[0]).toBe(domains[0]);
    const shown = filterDomainsByVisibility(domains, { "/api/acme/store/menu": true, "/api/only/menu": true });
    expect(shown.map((domain) => domain.items.length)).toEqual([1, 2, 1]);
  });

  it("picks a panel label in the admin language", () => {
    const label = { en: "SEO", nl: "Zoekmachines" };
    expect(localizedLabel(label, "nl")).toBe("Zoekmachines");
    expect(localizedLabel(label, "nl-BE")).toBe("Zoekmachines");
    expect(localizedLabel(label, "de")).toBe("SEO");
    expect(localizedLabel("Plain", "de")).toBe("Plain");
  });

  it("drops unsafe section ids and labels", () => {
    expect(
      parsePluginSections([
        { id: "images", label: "Images" },
        { id: "../x", label: "Bad" },
        { id: "pricing", label: "   " },
        { id: "images", label: "Again" },
      ]),
    ).toEqual([{ id: "images", label: "Images" }]);
  });
});

describe("buildNavDomains", () => {
  it("gives each commerce plugin one section, named after its first page", () => {
    const domains = buildNavDomains([
      {
        pluginId: "justflows.store",
        id: "store",
        label: "Store",
        path: "/admin/plugins/justflows.store",
        icon: "🛍",
        domain: "commerce",
        end: true,
      },
      {
        pluginId: "justflows.store",
        id: "products",
        label: "Products",
        path: "/admin/plugins/justflows.store/products",
        icon: "📦",
        domain: "commerce",
      },
    ]);
    const commerce = domains.find((d) => d.slug === "plugin:justflows.store");
    expect(commerce?.label).toBe("Store");
    expect(commerce?.icon).toBe("🛍");
    expect(commerce?.items.map((item) => item.to)).toEqual(["/admin/plugins/justflows.store", "/admin/plugins/justflows.store/products"]);
    expect(commerce?.items[0]?.end).toBe(true);
    expect(filterDomainsByRole(domains, "administrator").map((d) => d.slug)).toContain("plugin:justflows.store");
    const storePath = "/admin/plugins/justflows.store";
    expect(isDomainActive(commerce!, storePath)).toBe(true);
    expect(isDomainActive(domains.find((d) => d.slug === "extensions")!, storePath)).toBe(false);
    expect(domains.find((d) => d.slug === "commerce")?.items).toEqual([]);
  });

  it("lets a plugin page name the roles that may open it", () => {
    const items = [
      {
        pluginId: "justflows.desk",
        id: "inbox",
        label: "Desk",
        path: "/admin/plugins/justflows.desk",
        icon: "💬",
        domain: "extensions",
        roles: ["administrator", "editor", "desk-agent"],
      },
    ];
    const audience = { pluginPageRoles: pluginPageRoles(items) };
    expect(canAccessPath("desk-agent", "/admin/plugins/justflows.desk/tickets/7", audience)).toBe(true);
    expect(canAccessPath("author", "/admin/plugins/justflows.desk", audience)).toBe(false);
    /** Without declared roles the page keeps the plugin-page rule. */
    expect(canAccessPath("desk-agent", "/admin/plugins/justflows.desk")).toBe(false);
    expect(canAccessPath("editor", "/admin/plugins/justflows.contact", audience)).toBe(true);
  });

  it("gives a plugin in the plugin domain its own section above Extensions", () => {
    const section = { label: "Acme", labels: { nl: "Acme NL" }, icon: "/ext/justflows.acme/admin/logo.png" };
    const domains = buildNavDomains([
      {
        pluginId: "justflows.acme",
        id: "overview",
        label: "Acme",
        path: "/admin/plugins/justflows.acme",
        icon: "⚡",
        domain: "plugin",
        end: true,
        section,
      },
      {
        pluginId: "justflows.acme",
        id: "connect",
        label: "Connection",
        path: "/admin/plugins/justflows.acme/connect",
        icon: "🔗",
        domain: "plugin",
        section,
      },
      {
        pluginId: "justflows.contact",
        id: "forms",
        label: "Forms",
        path: "/admin/plugins/justflows.contact",
        icon: "forms",
        domain: "extensions",
      },
    ]);
    const slugs = domains.map((d) => d.slug);
    expect(slugs.indexOf(pluginSectionSlug("justflows.acme"))).toBe(slugs.indexOf("extensions") - 1);
    const acme = domains.find((d) => d.slug === pluginSectionSlug("justflows.acme"));
    expect(acme?.icon).toBe("/ext/justflows.acme/admin/logo.png");
    expect(acme ? navLabel((key) => key, acme, "nl") : "").toBe("Acme NL");
    expect(acme ? navLabel((key) => key, acme, "en") : "").toBe("Acme");
    expect(acme?.items.map((item) => item.to)).toEqual([
      "/admin/plugins/justflows.acme",
      "/admin/plugins/justflows.acme/connect",
    ]);
    const extensions = domains.find((d) => d.slug === "extensions")?.items.map((item) => item.to) ?? [];
    expect(extensions.some((path) => path.includes("justflows.acme"))).toBe(false);
    expect(extensions).toContain("/admin/plugins/justflows.contact");
  });

  it("puts a plugin domain page without a section under Extensions", () => {
    const domains = buildNavDomains([
      { pluginId: "justflows.acme", id: "overview", label: "Acme", path: "/admin/plugins/justflows.acme", icon: "⚡", domain: "plugin" },
    ]);
    expect(domains.find((d) => d.slug === "extensions")?.items.map((item) => item.to)).toContain("/admin/plugins/justflows.acme");
    expect(domains.some((d) => d.slug.startsWith("plugin:"))).toBe(false);
  });

  it("keeps an unknown plugin domain out of a new sidebar group", () => {
    const domains = buildNavDomains([
      {
        pluginId: "acme.seo",
        id: "reports",
        label: "Reports",
        path: "/admin/reports",
        icon: "📊",
        domain: "made-up",
      },
    ]);
    expect(domains.find((d) => d.slug === "made-up")).toBeUndefined();
    expect(
      domains.find((d) => d.slug === "extensions")?.items.map((item) => item.to),
    ).toContain("/admin/reports");
  });
});


describe("security feature navigation", () => {
  it("hides header pages while keeping the Security Center and account security", () => {
    const audience = { installationRoot: false, disabledPaths: [
      "/admin/settings/security/headers", "/admin/settings/security/header-grade", "/admin/settings/security/advanced",
      "/admin/settings/security/admin-path", "/admin/settings/security/audit",
    ] };
    expect(canAccessPath("administrator", "/admin/settings/security", audience)).toBe(true);
    expect(canAccessPath("administrator", "/admin/settings/security/header-grade", audience)).toBe(false);
    expect(canAccessPath("administrator", "/admin/settings/account", audience)).toBe(true);
    const security = filterDomainsByRole(ADMIN_NAV_DOMAINS, "administrator", audience)
      .find((domain) => domain.slug === "security");
    expect(security?.items.map((item) => item.to)).toEqual(["/admin/settings/security", "/admin/settings/security/passkeys", "/admin/settings/security/custom-code", "/admin/settings/security/sign-in"]);
  });

  it("keeps overview when headers are allowed", () => {
    expect(canAccessPath("administrator", "/admin/settings/security", { disabledPaths: [] })).toBe(true);
    expect(filterDomainsByRole(ADMIN_NAV_DOMAINS, "administrator", { disabledPaths: [] })
      .find((domain) => domain.slug === "security")?.items[0]?.to).toBe("/admin/settings/security");
  });
});

describe("navLabel", () => {
  const t = (key: string) => (key === "nav.forms" ? "Formulieren (core)" : key);
  const item = {
    key: "nav.forms",
    label: "Forms",
    labels: { nl: "Formulieren", "pt-BR": "Formulários" },
    to: "/admin/plugins/justflows.contact",
    icon: "✉",
  };

  it("prefers the plugin's own label for the admin locale", () => {
    expect(navLabel(t, item, "nl")).toBe("Formulieren");
    expect(navLabel(t, item, "nl-BE")).toBe("Formulieren");
  });

  it("falls back to the core catalog, then the English label", () => {
    expect(navLabel(t, item, "de")).toBe("Formulieren (core)");
    expect(navLabel((key) => key, { ...item, key: "plugin.justflows.contact.forms" }, "de")).toBe("Forms");
  });
});

describe("admin redesign navigation", () => {
  const paths = (domains: typeof ADMIN_NAV_DOMAINS) => domains.flatMap((domain) => domain.items.map((item) => item.to));

  it("names a line icon for every core section and page", () => {
    for (const domain of ADMIN_NAV_DOMAINS) {
      expect(isIconName(domain.icon), domain.key).toBe(true);
      for (const item of domain.items) expect(isIconName(item.icon), item.key).toBe(true);
    }
  });

  it("hides technical screens outside Developer mode, but keeps the page the user is on", () => {
    const simple = paths(filterDomainsForMode(ADMIN_NAV_DOMAINS, false, "/admin"));
    expect(simple).toContain("/admin/content");
    expect(simple).toContain("/admin/settings/security");
    expect(simple).not.toContain("/admin/content-types");
    expect(simple).not.toContain("/admin/settings/api");
    expect(simple).not.toContain("/admin/settings/security/headers");

    expect(paths(filterDomainsForMode(ADMIN_NAV_DOMAINS, false, "/admin/settings/api"))).toContain("/admin/settings/api");
    expect(paths(filterDomainsForMode(ADMIN_NAV_DOMAINS, true, "/admin"))).toEqual(paths(ADMIN_NAV_DOMAINS));
  });

  it("keeps every core page reachable in Developer mode", () => {
    const all = paths(ADMIN_NAV_DOMAINS);
    expect(paths(filterDomainsForMode(ADMIN_NAV_DOMAINS, true, "/admin")).sort()).toEqual([...all].sort());
  });

  it("keeps Settings, Users, Security and Tools in the settings group, in that order", () => {
    expect(ADMIN_NAV_DOMAINS.filter((domain) => domain.group === "settings").map((domain) => domain.slug)).toEqual([
      "system",
      "users",
      "security",
      "tools",
    ]);
  });

  it("puts plugin sections between Design and Plugins", () => {
    const domains = buildNavDomains([
      {
        pluginId: "justflows.acme",
        id: "home",
        label: "Acme",
        path: "/admin/plugins/justflows.acme",
        icon: "calendar",
        domain: "plugin",
        section: { label: "Acme", icon: "calendar" },
      },
    ]);
    const slugs = domains.map((domain) => domain.slug);
    const at = slugs.indexOf(pluginSectionSlug("justflows.acme"));
    expect(at).toBeGreaterThan(slugs.indexOf("appearance"));
    expect(at).toBeLessThan(slugs.indexOf("extensions"));
  });

  it("turns Developer mode on by default only for administrators", () => {
    expect(developerModeDefault("administrator")).toBe(true);
    expect(developerModeDefault("editor")).toBe(false);
    expect(developerModeDefault(null)).toBe(false);
  });
});

describe("showsSectionTabs", () => {
  const section = (slug: string) => ADMIN_NAV_DOMAINS.find((domain) => domain.slug === slug);
  it("leaves out tabs the sidebar already lists, and Settings sections", () => {
    expect(showsSectionTabs(section("content"))).toBe(false);
    expect(showsSectionTabs(section("extensions"))).toBe(false);
    expect(showsSectionTabs(section("security"))).toBe(false);
    expect(showsSectionTabs(undefined)).toBe(false);
  });

  it("shows tabs for sections the sidebar lists as one row", () => {
    /** Design is one sidebar row; Themes, Design and Widgets are its tabs. */
    expect(showsSectionTabs(section("appearance"))).toBe(true);
    const shop = buildNavDomains([
      { pluginId: "justflows.shop", id: "shop", label: "Shop", path: "/admin/plugins/justflows.shop", icon: "bag", domain: "commerce" },
      { pluginId: "justflows.shop", id: "orders", label: "Orders", path: "/admin/plugins/justflows.shop/orders", icon: "receipt", domain: "commerce" },
    ]).find((domain) => domain.slug === "plugin:justflows.shop");
    expect(showsSectionTabs(shop)).toBe(true);
  });
});

describe("plugin badge URLs", () => {
  const page = (badgeUrl: string) => ({ pluginId: "justflows.shop", id: "orders", label: "Orders", path: "/admin/plugins/justflows.shop/orders", icon: "bag", domain: "commerce", badgeUrl });

  it("keeps a badge URL the server built and drops anything else", () => {
    const urlOf = (badgeUrl: string) => buildNavDomains([page(badgeUrl)]).find((domain) => domain.slug === "plugin:justflows.shop")?.items[0]?.badgeUrl;
    expect(urlOf("/api/shop/orders/new-count")).toBe("/api/shop/orders/new-count");
    expect(urlOf("/ext/acme.forms/inbox/count")).toBe("/ext/acme.forms/inbox/count");
    expect(urlOf("https://evil.test/count")).toBeUndefined();
    expect(urlOf("/api/shop/../users")).toBeUndefined();
  });
});

describe("plugin visibility URLs", () => {
  const page = (visibilityUrl: string) => ({ pluginId: "justflows.kyc", id: "verify", label: "Verification", path: "/admin/plugins/justflows.kyc/verify", icon: "🛡", domain: "extensions", visibilityUrl });

  it("keeps a visibility URL the server built and drops anything else", () => {
    const urlOf = (visibilityUrl: string) => buildNavDomains([page(visibilityUrl)]).find((domain) => domain.slug === "extensions")?.items.find((item) => item.label === "Verification")?.visibilityUrl;
    expect(urlOf("/api/kyc/owner/menu")).toBe("/api/kyc/owner/menu");
    expect(urlOf("https://evil.test/menu")).toBeUndefined();
    expect(urlOf("/api/kyc/../users")).toBeUndefined();
  });
});

describe("plugin pages in the Platform group", () => {
  it("open only for platform operators", async () => {
    const { canAccessPath, operatorPluginPages } = await import("../../src/config/admin-nav");
    const pages = operatorPluginPages([
      { pluginId: "justflows.kyc", id: "queue", label: "KYC", path: "/admin/plugins/justflows.kyc/queue", icon: "🪪", domain: "platform" },
      { pluginId: "justflows.kyc", id: "verify", label: "Verify", path: "/admin/plugins/justflows.kyc/verify", icon: "🪪", domain: "extensions" },
    ]);
    expect(pages).toEqual(["/admin/plugins/justflows.kyc/queue"]);
    expect(canAccessPath("administrator", "/admin/plugins/justflows.kyc/queue", { platformOperator: false, operatorPages: pages })).toBe(false);
    expect(canAccessPath("administrator", "/admin/plugins/justflows.kyc/queue", { platformOperator: true, operatorPages: pages })).toBe(true);
    expect(canAccessPath("administrator", "/admin/plugins/justflows.kyc/verify", { platformOperator: false, operatorPages: pages })).toBe(true);
  });
});
