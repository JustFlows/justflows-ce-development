// SPDX-License-Identifier: MIT

/**
 * Every site feature switch in one place (#408). Each switch is a `flag`
 * quota meter (stored 0 is off, absent is on) and names what it covers:
 *
 * - `adminPaths`: admin screens the navigation hides and the admin server
 *   refuses while it is off, with the screens below them; a path ending in
 *   `$` is that screen only (`/admin/themes$` leaves `/admin/themes/customize`);
 * - `api`: admin API routes under `/api`, guarded by one middleware;
 * - `manage`: management API routes under `/api/manage/v1`, which MCP tools
 *   are generated from, so those tools are hidden while it is off;
 * - `settingsFields`: fields of the shared General settings save that stay
 *   unchanged while it is off, and `errorPageKeys`: error page settings it
 *   covers, for sections of a screen other switches share.
 *
 * The meter, the navigation, the admin API, the management API and MCP all
 * read this list, so a switch cannot cover one of them and miss another.
 * Data only: this module imports nothing, so every layer can load it.
 */

/** A route prefix a switch covers, optionally only for some methods. */
export interface FeatureRoute {
  /** A path prefix relative to the API's mount, such as `/comments`. */
  prefix: string;
  /** Only these methods; every method when absent. */
  methods?: readonly string[];
  /** Only the prefix itself, not the paths below it. */
  exact?: boolean;
  /** Paths below the prefix the switch leaves open. */
  except?: readonly string[];
}

export interface FeatureDefinition {
  key: string;
  label: string;
  adminPaths: readonly string[];
  api?: readonly FeatureRoute[];
  manage?: readonly FeatureRoute[];
  /** Fields of the General settings save (`/api/settings`, the management API, the importer) left unchanged while off. */
  settingsFields?: readonly string[];
  /** Error page settings (`maintenance`, `500`) that cannot be changed while off. */
  errorPageKeys?: readonly string[];
}

const WRITES = ["POST", "PUT", "PATCH", "DELETE"] as const;

export const FEATURES: readonly FeatureDefinition[] = [
  {
    key: "feature.comments",
    label: "Comments",
    adminPaths: ["/admin/comments"],
    api: [{ prefix: "/comments" }, { prefix: "/comment-rules" }, { prefix: "/comment-spam-terms" }, { prefix: "/settings/comments" }],
    manage: [{ prefix: "/comments" }, { prefix: "/comment-rules" }, { prefix: "/comment-spam-terms" }, { prefix: "/comment-spam-policy" }],
  },
  { key: "feature.themeUpload", label: "Theme upload", adminPaths: [] },
  {
    key: "feature.design",
    label: "Design",
    adminPaths: ["/admin/design"],
    api: [{ prefix: "/css-providers" }, { prefix: "/menus", methods: WRITES }],
    /** Reading menus stays open: the page builder's navigation block lists them. */
    manage: [{ prefix: "/menus", methods: WRITES }],
  },
  {
    key: "feature.roles",
    label: "Create user roles",
    adminPaths: [],
    /** Like the admin, the switch covers creating roles; existing roles stay editable. */
    api: [{ prefix: "/roles", methods: ["POST"], exact: true }],
    manage: [{ prefix: "/roles", methods: ["POST"] }],
  },
  { key: "feature.responsiveImages", label: "Responsive images", adminPaths: [], api: [{ prefix: "/media/regenerate", methods: ["POST"] }] },
  { key: "feature.securityAdvanced", label: "Advanced security", adminPaths: ["/admin/settings/security/advanced"] },
  {
    key: "feature.securityHeaders",
    label: "Security headers",
    adminPaths: ["/admin/settings/security/headers", "/admin/settings/security/header-grade"],
    api: [{ prefix: "/security/headers" }],
  },
  { key: "feature.securityAdminPath", label: "Admin address", adminPaths: ["/admin/settings/security/admin-path"], api: [{ prefix: "/security/admin-path" }] },
  { key: "feature.securityAudit", label: "Audit log", adminPaths: ["/admin/settings/security/audit"] },
  { key: "feature.customCode", label: "Custom code", adminPaths: ["/admin/settings/security/custom-code"], api: [{ prefix: "/custom-code" }] },
  { key: "feature.pwa", label: "PWA", adminPaths: ["/admin/settings/pwa"], api: [{ prefix: "/settings/pwa" }] },
  { key: "feature.redirects", label: "Redirects", adminPaths: ["/admin/settings/redirects"], api: [{ prefix: "/redirects" }], manage: [{ prefix: "/redirects" }] },
  { key: "feature.permalinks", label: "Permalinks", adminPaths: ["/admin/settings/permalinks"], api: [{ prefix: "/settings/permalinks" }], manage: [{ prefix: "/permalinks" }] },
  { key: "feature.placeholders", label: "Placeholders", adminPaths: ["/admin/settings/placeholders"], api: [{ prefix: "/settings/placeholders" }] },
  { key: "feature.emails", label: "Emails", adminPaths: ["/admin/settings/emails"], api: [{ prefix: "/emails" }], manage: [{ prefix: "/email-templates" }] },
  { key: "feature.languages", label: "Languages", adminPaths: ["/admin/settings/languages"], api: [{ prefix: "/languages" }], manage: [{ prefix: "/languages" }] },
  { key: "feature.webhooks", label: "Webhooks", adminPaths: ["/admin/settings/webhooks"], api: [{ prefix: "/webhooks" }], manage: [{ prefix: "/webhooks" }] },
  { key: "feature.api", label: "API keys", adminPaths: ["/admin/settings/api"], api: [{ prefix: "/api-keys" }] },
  /** Its settings stay reachable, so Settings → API can manage MCP while the agent is off. */
  { key: "feature.ai", label: "AI agent", adminPaths: ["/admin/settings/ai"], api: [{ prefix: "/ai", except: ["/ai/settings"] }] },
  { key: "feature.mcp", label: "MCP", adminPaths: [] },
  { key: "feature.cdn", label: "CDN", adminPaths: ["/admin/settings/cdn"], api: [{ prefix: "/cdn" }] },
  { key: "feature.trash", label: "Trash", adminPaths: ["/admin/trash"], api: [{ prefix: "/trash" }], manage: [{ prefix: "/trash" }] },
  {
    key: "feature.tools",
    label: "Tools",
    adminPaths: ["/admin/settings/tools", "/admin/settings/backups"],
    /** Importing and static export live on Settings → Tools. */
    api: [{ prefix: "/import" }, { prefix: "/static-export" }],
    manage: [{ prefix: "/static-export" }],
  },
  { key: "feature.plugins", label: "Plugins", adminPaths: ["/admin/plugins"], api: [{ prefix: "/plugins" }], manage: [{ prefix: "/plugins" }] },
  /** `/api/domains/tls-allowed` has no site, so the check lets it through. */
  { key: "feature.customDomains", label: "Custom domains", adminPaths: ["/admin/settings/domains"], api: [{ prefix: "/domains" }] },
  { key: "feature.managedDns", label: "DNS hosting", adminPaths: [] },
  /**
   * The website builder (#408). Where other parts of the admin read the same
   * data (the page builder lists menus, headers and patterns; the editor lists
   * categories), the switch covers changes only and reading stays open.
   */
  { key: "feature.pages", label: "Pages", adminPaths: [] },
  { key: "feature.posts", label: "Posts", adminPaths: [] },
  /**
   * The built-in Account and Sign-in types every website has. Off hides their layouts from the
   * admin and blocks changes; the public account and sign-in pages keep working.
   */
  { key: "feature.contentType.account", label: "Account pages", adminPaths: [] },
  { key: "feature.contentType.auth", label: "Sign-in pages", adminPaths: [] },
  {
    key: "feature.contentTypes",
    label: "Content type builder",
    adminPaths: ["/admin/content-types"],
    api: [{ prefix: "/content-types", methods: WRITES }],
    manage: [{ prefix: "/content-types", methods: WRITES }],
  },
  {
    key: "feature.taxonomies",
    label: "Categories and tags",
    adminPaths: ["/admin/taxonomies"],
    api: [{ prefix: "/taxonomies", methods: WRITES }],
    manage: [{ prefix: "/taxonomies", methods: WRITES }],
  },
  {
    key: "feature.themes",
    label: "Themes",
    /** The theme list only: the customizer under it has its own switch. */
    adminPaths: ["/admin/themes$"],
    api: [{ prefix: "/themes", except: ["/themes/customize", "/themes/patterns", "/themes/style-tokens"] }],
  },
  {
    key: "feature.customizer",
    label: "Customizer and templates",
    adminPaths: ["/admin/themes/customize"],
    api: [
      { prefix: "/themes/customize" },
      { prefix: "/templates", methods: WRITES },
      { prefix: "/template-parts", methods: WRITES },
      { prefix: "/headers", methods: WRITES },
      /** Settings reads the error pages too. */
      { prefix: "/error-pages", methods: WRITES },
      { prefix: "/document-history", methods: WRITES },
    ],
    manage: [
      { prefix: "/themes/customize" },
      { prefix: "/templates", methods: WRITES },
      { prefix: "/template-parts", methods: WRITES },
      { prefix: "/headers", methods: WRITES },
      { prefix: "/error-pages", methods: WRITES },
    ],
  },
  {
    key: "feature.widgets",
    label: "Widgets",
    adminPaths: ["/admin/widgets"],
    api: [{ prefix: "/widgets", methods: WRITES }],
    manage: [{ prefix: "/widgets", methods: WRITES }],
  },
  {
    key: "feature.menus",
    label: "Menus",
    adminPaths: ["/admin/menus"],
    api: [{ prefix: "/menus", methods: WRITES }],
    manage: [{ prefix: "/menus", methods: WRITES }],
  },
  {
    key: "feature.patterns",
    label: "Patterns and reusable blocks",
    adminPaths: ["/admin/reusable"],
    api: [{ prefix: "/patterns", methods: WRITES }, { prefix: "/reusable-blocks", methods: WRITES }],
    manage: [{ prefix: "/patterns", methods: WRITES }, { prefix: "/reusable-blocks", methods: WRITES }],
  },
  /** The themed public website; plugin routes stay open (see `public-theme.ts`). */
  { key: "feature.publicTheme", label: "Public website", adminPaths: [] },
  { key: "feature.cookies", label: "Cookie banner", adminPaths: [], api: [{ prefix: "/cookies" }], manage: [{ prefix: "/cookies" }] },
  /**
   * Members' data removal requests: the Data requests screen and its API. Off, members can no
   * longer file a removal request from their account page, so none waits unseen. The personal
   * data export and removal on a user's page stay.
   */
  {
    key: "feature.dataRequests",
    label: "Data requests",
    adminPaths: ["/admin/settings/data-requests"],
    api: [{ prefix: "/privacy-requests/requests" }, { prefix: "/privacy-requests/settings" }],
  },
  /**
   * Sections of the General settings screen. Off, the section is hidden and its fields keep the
   * value they have, so a website's mail, membership, visibility and reading stay as configured.
   */
  {
    key: "feature.mail",
    label: "Outgoing mail",
    adminPaths: [],
    api: [{ prefix: "/settings/test-mail" }],
    settingsFields: [
      "mail_transport", "mail_from_name", "mail_from_address", "mail_reply_to", "mail_envelope_sender",
      "smtp_host", "smtp_port", "smtp_secure", "smtp_user", "smtp_pass",
      "imap_enabled", "imap_host", "imap_port", "imap_secure", "imap_user", "imap_pass", "imap_mailbox",
      "mail_rate_limit", "mail_concurrency",
    ],
  },
  { key: "feature.mailLog", label: "Email delivery log", adminPaths: [], api: [{ prefix: "/settings/email" }] },
  { key: "feature.membership", label: "Membership", adminPaths: [], settingsFields: ["users_can_register", "default_role"] },
  { key: "feature.siteVisibility", label: "Site visibility", adminPaths: [], settingsFields: ["site_public"], errorPageKeys: ["maintenance", "500"] },
  { key: "feature.searchEngines", label: "Search engines", adminPaths: [], settingsFields: ["discourage_search_engines"] },
  { key: "feature.reading", label: "Reading", adminPaths: [], settingsFields: ["posts_per_page"] },
  { key: "feature.deleteWebsite", label: "Delete website", adminPaths: [], api: [{ prefix: "/settings/delete-website" }] },
];

/** A switch for one content type's entries: Pages and Posts have their own names. */
export const CONTENT_TYPE_FEATURE_PREFIX = "feature.contentType.";

/** The switch for a content type's entries, such as `feature.pages` or `feature.contentType.product`. */
export function contentTypeFeature(slug: string): string {
  return slug === "page" ? "feature.pages" : slug === "post" ? "feature.posts" : `${CONTENT_TYPE_FEATURE_PREFIX}${slug}`;
}

/** True when the route covers this request. */
export function routeCovers(route: FeatureRoute, method: string, path: string): boolean {
  if (route.methods && !route.methods.includes(method.toUpperCase())) return false;
  const under = path === route.prefix || (!route.exact && path.startsWith(`${route.prefix}/`));
  if (!under) return false;
  return !route.except?.some((open) => path === open || path.startsWith(`${open}/`));
}

/** Every switch an admin API request (path relative to `/api`) needs; all must be on. */
export function apiFeatures(method: string, path: string): string[] {
  return FEATURES.filter((feature) => feature.api?.some((route) => routeCovers(route, method, path))).map((feature) => feature.key);
}

/** Every switch a management API request (path relative to `/api/manage/v1`) needs; all must be on. */
export function manageFeatures(method: string, path: string): string[] {
  return FEATURES.filter((feature) => feature.manage?.some((route) => routeCovers(route, method, path))).map((feature) => feature.key);
}

/** The first switch an admin API request needs, if any. */
export function apiFeature(method: string, path: string): string | null {
  return apiFeatures(method, path)[0] ?? null;
}

/** The first switch a management API request needs, if any. */
export function manageFeature(method: string, path: string): string | null {
  return manageFeatures(method, path)[0] ?? null;
}

/** True when a switched-off admin path covers this screen: a prefix, or `$` for that screen only. */
export function adminPathDisabled(pathname: string, disabled: readonly string[]): boolean {
  return disabled.some((path) => (path.endsWith("$") ? pathname === path.slice(0, -1) : pathname === path || pathname.startsWith(`${path}/`)));
}
