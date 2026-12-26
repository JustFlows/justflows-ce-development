export type NavItem = {
  /** i18n catalog key, or a unique id when the item ships its own label. */
  key: string;
  /** Literal label used when `key` has no catalog entry (plugin-supplied items). */
  label?: string;
  /** Locale code → label a plugin shipped; wins over `key` and `label`. */
  labels?: Record<string, string>;
  to: string;
  icon: string;
  end?: boolean;
  /** Kept at the end of its domain — plugin pages are inserted above it. */
  trailing?: boolean;
  /**
   * A technical screen shown only in Developer mode. Display only: the page
   * stays reachable by URL and search, and the server still checks access.
   */
  developer?: boolean;
  /** A plugin route that answers this row's badge (`{ count, label? }`), from the menu item's `badge`. */
  badgeUrl?: string;
  /** A plugin route that answers whether to list this row (`{ visible: true }`), from the menu item's `visibility`. */
  visibilityUrl?: string;
};

import { internalAdminPath } from "../admin-path";

export type NavDomain = {
  key: string;
  /** Literal label used when `key` has no catalog entry (a plugin's own section). */
  label?: string;
  /** Locale code → label a plugin shipped for its own section. */
  labels?: Record<string, string>;
  /** Matches the `domain` a plugin names in its manifest. */
  slug: string;
  /** A line-icon name from `components/Icon.tsx`, a same-origin image path such as a plugin logo, or an emoji. */
  icon: string;
  items: NavItem[];
  /**
   * Sections in the same group share one sidebar entry. The settings group
   * (General, People, Security, Maintenance) appears as "Settings", and its
   * sections become the first row of tabs.
   */
  group?: "settings";
  /**
   * `false` when the sidebar already lists every page of this section, so no
   * row of tabs repeats them above the page (Content, Plugins).
   */
  tabs?: false;
};

/** One admin page contributed by an installed plugin. */
export type PluginMenuItem = {
  pluginId: string;
  id: string;
  label: string;
  labelKey?: string;
  /** Locale code → label, from the manifest or the plugin's own catalogs. */
  labels?: Record<string, string>;
  /** Roles that may open this page. Omitted: the `/admin/plugins` rule. */
  roles?: string[];
  path: string;
  icon: string;
  domain: string;
  end?: boolean;
  /** When set, the host setup wizard mounts only on this path. */
  setupPath?: string;
  /** `false` keeps the page routable without a nav entry. */
  listed?: boolean;
  /** When set, the plugin host lists CMS entries of this type. */
  contentType?: string;
  /**
   * When the plugin ships its own admin app for this path, the URL the admin
   * shell mounts in an `<iframe>` (`/ext/<pluginId>/admin/<entry>`). The plugin
   * owns the whole screen; the host only frames it.
   */
  adminAppUrl?: string;
  /** Locale code → catalog URL declared in the plugin manifest. */
  adminCatalogs?: Record<string, string>;
  /** The plugin's own sidebar section, on items with `domain: "plugin"`. */
  section?: { label: string; labels?: Record<string, string>; icon: string };
  /** The plugin route that answers this page's sidebar badge. Absent when it declares none. */
  badgeUrl?: string;
  /** The plugin route that says whether to list this page in the sidebar. Absent when it is always listed. */
  visibilityUrl?: string;
  /** `false` when the plugin's Settings page would be empty. Absent on older servers. */
  hasSettings?: boolean;
  /**
   * Capabilities the owning plugin declares. A role that holds any of them
   * sees the plugin's pages even when its role name is not in `roles`.
   * Absent on older servers.
   */
  capabilities?: string[];
};

/**
 * Admin app a plugin embeds in the content editor for a CMS type.
 * The host matches `contentType` plus `adminAppUrl` and does not know the plugin.
 */
export function contentEditorFor(
  items: PluginMenuItem[],
  contentType: string | undefined,
): PluginMenuItem | undefined {
  if (!contentType) return undefined;
  return items.find((item) => item.contentType === contentType && Boolean(item.adminAppUrl));
}

/**
 * Every plugin page embedded in the editor for a content type, in menu order.
 * Several plugins may extend one type, such as a store's product data and an
 * add-on's own section on the same products.
 */
export function contentEditorsFor(
  items: PluginMenuItem[],
  contentType: string | undefined,
): PluginMenuItem[] {
  if (!contentType) return [];
  return items.filter((item) => item.contentType === contentType && Boolean(item.adminAppUrl));
}

/**
 * Menu pages without a `visibility` route, and those whose route answered
 * `{ visible: true }`. A plugin section left without pages is dropped, so its
 * sidebar row, section tabs and palette entries all follow the same answer.
 */
export function filterDomainsByVisibility(domains: NavDomain[], visible: Readonly<Record<string, true>>): NavDomain[] {
  return domains
    .map((domain) => {
      const items = domain.items.filter((item) => !item.visibilityUrl || visible[item.visibilityUrl] === true);
      return items.length === domain.items.length ? domain : { ...domain, items };
    })
    .filter((domain) => domain.items.length > 0 || !domain.slug.startsWith("plugin:"));
}

/** The `visibility` routes a menu asks, each once. */
export function visibilityUrlsOf(domains: NavDomain[]): string[] {
  return [...new Set(domains.flatMap((domain) => domain.items.flatMap((item) => item.visibilityUrl ?? [])))];
}

/** Editors without a `visibility` route, and those whose route answered `{ visible: true }`. */
export function shownEditors(editors: PluginMenuItem[], visible: Readonly<Record<string, true>>): PluginMenuItem[] {
  return editors.filter((item) => !item.visibilityUrl || visible[item.visibilityUrl] === true);
}

const PLUGIN_SECTION_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export type PluginEditorSection = { id: string; label: string };

/** Keep plugin-published editor menu entries the host can render safely. */
export function parsePluginSections(value: unknown): PluginEditorSection[] {
  if (!Array.isArray(value)) return [];
  const sections: PluginEditorSection[] = [];
  const seen = new Set<string>();
  for (const raw of value) {
    if (!raw || typeof raw !== "object") continue;
    const id = (raw as { id?: unknown }).id;
    const label = (raw as { label?: unknown }).label;
    if (typeof id !== "string" || typeof label !== "string") continue;
    const cleanId = id.trim();
    const cleanLabel = label.trim();
    if (!PLUGIN_SECTION_ID.test(cleanId) || cleanId.length > 40 || !cleanLabel || cleanLabel.length > 60) {
      continue;
    }
    if (seen.has(cleanId)) continue;
    seen.add(cleanId);
    sections.push({ id: cleanId, label: cleanLabel });
    if (sections.length >= 12) break;
  }
  return sections;
}

export type EditorNavEntry = { id: string; label: string };

/** Admin text a plugin declared as one string or a `{ locale: text }` map. */
export type LocalizedLabel = string | Record<string, string>;

/** Pick the text for the admin language: exact, base language, `en`, then any entry. */
export function localizedLabel(value: LocalizedLabel | undefined, locale: string): string {
  if (!value) return "";
  if (typeof value === "string") return value;
  return value[locale] ?? value[locale.split("-")[0]!] ?? value["en"] ?? Object.values(value)[0] ?? "";
}

/**
 * Content-editor menu. Plugin sections replace the single plugin screen label;
 * `panels` are the editor panels active plugins declare, as `panel:<plugin>:<id>`.
 */
export function contentEditorNav(input: {
  contentLabel: string;
  discussionLabel: string;
  revisionsLabel: string;
  advancedLabel: string;
  pluginLabel?: string;
  pluginSections?: PluginEditorSection[];
  /**
   * Several embedded plugin pages. Entry ids are `plugin:<index>:<section>`,
   * or `plugin:<index>` for a page that published no sections. Takes the
   * place of `pluginLabel` / `pluginSections` when given.
   */
  plugins?: Array<{ label: string; sections: PluginEditorSection[] }>;
  panels?: EditorNavEntry[];
}): EditorNavEntry[] {
  const plugin = input.plugins
    ? input.plugins.flatMap((entry, index) =>
        entry.sections.length > 0
          ? entry.sections.map((section) => ({ id: `plugin:${index}:${section.id}`, label: section.label }))
          : [{ id: `plugin:${index}`, label: entry.label }],
      )
    : input.pluginSections && input.pluginSections.length > 0
      ? input.pluginSections.map((section) => ({ id: `plugin:${section.id}`, label: section.label }))
      : input.pluginLabel
        ? [{ id: "plugin", label: input.pluginLabel }]
        : [];
  return [
    { id: "content", label: input.contentLabel },
    ...plugin,
    ...(input.panels ?? []),
    { id: "discussion", label: input.discussionLabel },
    { id: "revisions", label: input.revisionsLabel },
    { id: "advanced", label: input.advancedLabel },
  ];
}

/** List page for a CMS type a plugin owns (the menu item without its own admin app). */
export function contentListPath(
  items: PluginMenuItem[],
  contentType: string | undefined,
): string | undefined {
  if (!contentType) return undefined;
  return items.find((item) => item.contentType === contentType && !item.adminAppUrl)?.path;
}

export const ADMIN_DASHBOARD: NavItem = {
  key: "nav.dashboard",
  to: "/admin",
  icon: "home",
  end: true,
};

/**
 * Pages the core always ships, in sidebar order: Content, Design, plugin
 * sections, Plugins, then one Settings entry for the settings group. Plugin pages are not
 * listed here — they come from `/api/plugins/admin-menu` and only exist while
 * the plugin that owns them is installed.
 */
export const ADMIN_NAV_DOMAINS: NavDomain[] = [
  {
    key: "nav.domains.content",
    slug: "content",
    icon: "file",
    tabs: false,
    items: [
      { key: "nav.content", to: "/admin/content", icon: "file" },
      { key: "nav.contentTypes", to: "/admin/content-types", icon: "box", developer: true },
      { key: "nav.taxonomies", to: "/admin/taxonomies", icon: "tag" },
      { key: "nav.media", to: "/admin/media", icon: "image" },
      { key: "nav.comments", to: "/admin/comments", icon: "chat" },
      { key: "nav.trash",  to: "/admin/trash", icon: "trash" },
    ],
  },
  {
    key: "nav.domains.appearance",
    slug: "appearance",
    icon: "brush",
    items: [
      { key: "nav.themes", to: "/admin/themes", icon: "brush" },
      { key: "nav.design", to: "/admin/design", icon: "sliders" },
      { key: "nav.widgets", to: "/admin/widgets", icon: "layout" },
      // Menus moved into Themes → Customize → Menus, alongside Header/Footer/
      // Templates — it's a theme-builder concern, not a separate top-level
      // page. The /admin/menus route still works for old links/bookmarks.
    ],
  },
  {
    key: "nav.domains.commerce",
    slug: "commerce",
    icon: "bag",
    items: [],
  },
  {
    key: "nav.domains.extensions",
    slug: "extensions",
    icon: "plug",
    tabs: false,
    items: [
      // `end` so the Plugins tab is active only on the list itself — every
      // plugin page now lives under `/admin/plugins/<pluginId>` and lights up
      // its own entry instead.
      { key: "nav.plugins", to: "/admin/plugins", icon: "plug", end: true },
      { key: "nav.marketplace", to: "/admin/marketplace", icon: "grid", trailing: true },
    ],
  },
  {
    // Formerly "System" — now only the pages that are genuinely site-wide
    // configuration. Users and Tools/Diagnostics/Updates have moved out to
    // their own sidebar groups. Slug stays `system` so plugin pages that
    // target `domain: "system"` keep landing here.
    key: "nav.domains.system",
    slug: "system",
    group: "settings",
    icon: "settings",
    items: [
      { key: "nav.settings", to: "/admin/settings", icon: "settings" },
      { key: "nav.permalinks", to: "/admin/settings/permalinks", icon: "link", developer: true },
      { key: "nav.pwa", to: "/admin/settings/pwa", icon: "phone", developer: true },
      { key: "nav.placeholders", to: "/admin/settings/placeholders", icon: "image", developer: true },
      { key: "nav.redirects", to: "/admin/settings/redirects", icon: "redirect" },
      { key: "nav.emails", to: "/admin/settings/emails", icon: "mail" },
      { key: "nav.languages", to: "/admin/settings/languages", icon: "globe" },
      { key: "nav.webhooks", to: "/admin/settings/webhooks", icon: "webhook", developer: true },
      { key: "nav.apiKeys", to: "/admin/settings/api", icon: "key", developer: true },
      { key: "nav.ai", to: "/admin/settings/ai", icon: "sparkles" },
      { key: "nav.cdn", to: "/admin/settings/cdn", icon: "cloud", developer: true },
      { key: "nav.storage", to: "/admin/settings/storage", icon: "database", developer: true },
      { key: "nav.siteDomains", to: "/admin/settings/domains", icon: "link" },
    ],
  },
  {
    // People-management is its own concern, not a System setting — WordPress
    // gives it a top-level menu too. Data requests sit beside it: everything
    // the site and its plugins keep about one person, by account or email.
    key: "nav.domains.users",
    slug: "users",
    group: "settings",
    icon: "users",
    items: [
      { key: "nav.usersAccount", to: "/admin/settings/account", icon: "user" },
      { key: "nav.dataRequests", to: "/admin/settings/data-requests", icon: "lock" },
    ],
  },
  /**
   * The users list is a page of its own, listed under Site in the sidebar and
   * opened without the Settings column.
   */
  {
    key: "nav.users",
    slug: "people",
    icon: "users",
    items: [{ key: "nav.users", to: "/admin/users", icon: "users" }],
  },
  {
    key: "nav.domains.security",
    slug: "security",
    group: "settings",
    icon: "shield",
    items: [
      { key: "nav.securityCenter", to: "/admin/settings/security", icon: "shield", end: true },
      { key: "nav.securityWebServer", to: "/admin/settings/security/web-server", icon: "server", developer: true },
      { key: "nav.securityIntegrity", to: "/admin/settings/security/integrity", icon: "search", developer: true },
      { key: "nav.securityOverview", to: "/admin/settings/security/header-grade", icon: "gauge", developer: true },
      { key: "nav.securityHeaders", to: "/admin/settings/security/headers", icon: "list", developer: true },
      { key: "nav.securityAdvanced", to: "/admin/settings/security/advanced", icon: "puzzle", developer: true },
      { key: "nav.securityAdminPath", to: "/admin/settings/security/admin-path", icon: "route" },
      { key: "nav.securityPasskeys", to: "/admin/settings/security/passkeys", icon: "fingerprint" },
      { key: "nav.securityCustomCode", to: "/admin/settings/security/custom-code", icon: "code", developer: true },
      { key: "nav.securitySignIn", to: "/admin/settings/security/sign-in", icon: "login" },
      { key: "nav.securityAudit", to: "/admin/settings/security/audit", icon: "history" },
    ],
  },
  {
    // Maintenance / operations pages pulled out of System — these are things
    // you *do* to the site, not settings you configure.
    key: "nav.domains.tools",
    slug: "tools",
    group: "settings",
    icon: "wrench",
    items: [
      { key: "nav.tools", to: "/admin/settings/tools", icon: "wrench" },
      { key: "nav.backups", to: "/admin/settings/backups", icon: "download" },
      { key: "nav.diagnostics", to: "/admin/settings/diagnostics", icon: "pulse", developer: true },
      { key: "nav.updates", to: "/admin/settings/updates", icon: "refresh" },
    ],
  },
  {
    key: "nav.domains.platform",
    slug: "platform",
    icon: "building",
    items: [
      { key: "nav.workspaces", to: "/admin/platform/workspaces", icon: "building" },
      { key: "nav.sites", to: "/admin/platform/sites", icon: "globe" },
      { key: "nav.defaults", to: "/admin/platform/defaults", icon: "scale" },
      { key: "nav.customDomains", to: "/admin/platform/domains", icon: "link" },
    ],
  },
];

function toNavItem(item: PluginMenuItem): NavItem {
  return {
    key: item.labelKey ?? `plugin.${item.pluginId}.${item.id}`,
    label: item.label,
    labels: item.labels,
    // Canonical `/admin/…` (the SDK manifest schema requires it), matching the
    // core nav items. `installAdminPathNavigation()` maps it to the configured
    // admin URL on navigation, and the path-comparison helpers below normalise
    // the live pathname back with `internalAdminPath()`.
    to: item.path,
    icon: item.icon,
    end: item.end,
    ...(item.badgeUrl && PLUGIN_BADGE_URL.test(item.badgeUrl) ? { badgeUrl: item.badgeUrl } : {}),
    ...(item.visibilityUrl && PLUGIN_BADGE_URL.test(item.visibilityUrl) ? { visibilityUrl: item.visibilityUrl } : {}),
  };
}

/** A badge URL the server built: the plugin's own API namespace or `/ext/<id>/…`, plain segments only. */
const PLUGIN_BADGE_URL = /^\/(?:api\/[a-z][a-z0-9-]{0,39}|ext\/[a-z0-9.-]+)(?:\/[a-z0-9]+(?:-[a-z0-9]+)*)+$/;

/** Sidebar slug of a plugin's own section. */
export function pluginSectionSlug(pluginId: string): string {
  return `plugin:${pluginId}`;
}

/**
 * Merge plugin-contributed pages into the core domains. Unknown domains fall
 * back to Extensions so a plugin can never register an unreachable page.
 * Pages in the `plugin` domain get a section per plugin, above Extensions.
 */
export function buildNavDomains(pluginItems: PluginMenuItem[]): NavDomain[] {
  if (pluginItems.length === 0) return ADMIN_NAV_DOMAINS;

  const slugs = new Set(ADMIN_NAV_DOMAINS.map((domain) => domain.slug));
  const listed = pluginItems.filter((item) => item.listed !== false);
  /**
   * Pages a plugin files under Commerce (Shop, Quotes…) become that plugin's
   * own section, named after its first page, so the sidebar shows one row per
   * plugin and the plugin's pages appear as tabs once it is open.
   */
  const own = listed.filter((item) => (item.domain === "plugin" && item.section) || item.domain === "commerce");

  const merged = ADMIN_NAV_DOMAINS.map((domain) => {
    const owned = listed.filter(
      (item) =>
        !own.includes(item) &&
        (slugs.has(item.domain) ? item.domain : "extensions") === domain.slug,
    );
    if (owned.length === 0) return domain;

    const core = domain.items.filter((item) => !item.trailing);
    const trailing = domain.items.filter((item) => item.trailing);
    return { ...domain, items: [...core, ...owned.map(toNavItem), ...trailing] };
  });

  const sections = new Map<string, NavDomain>();
  for (const item of own) {
    const existing = sections.get(item.pluginId);
    if (existing) {
      existing.items.push(toNavItem(item));
      continue;
    }
    const page = toNavItem(item);
    sections.set(item.pluginId, {
      key: item.section ? `plugin.${item.pluginId}.section` : page.key,
      label: item.section?.label ?? item.label,
      labels: item.section ? item.section.labels : item.labels,
      slug: pluginSectionSlug(item.pluginId),
      icon: item.section?.icon ?? item.icon,
      items: [page],
    });
  }
  if (sections.size === 0) return merged;
  const at = merged.findIndex((domain) => domain.slug === "extensions");
  return [...merged.slice(0, at), ...sections.values(), ...merged.slice(at)];
}

/**
 * Whether a row of tabs lists this section's pages above the page: only when
 * it has more than one page, is not a Settings section (those list in the
 * Settings page), and the sidebar does not already list them all.
 */
export function showsSectionTabs(domain: NavDomain | null | undefined): domain is NavDomain {
  return !!domain && domain.group !== "settings" && domain.tabs !== false && domain.items.length > 1;
}

/**
 * Drop Developer-mode items unless Developer mode is on. The page the user is
 * on stays listed, so a bookmark or search result still shows its own tab.
 * Sections left with no items are dropped.
 */
export function filterDomainsForMode(domains: NavDomain[], developerMode: boolean, pathname: string): NavDomain[] {
  if (developerMode) return domains;
  const current = internalAdminPath(pathname);
  return domains
    .map((domain) => ({
      ...domain,
      items: domain.items.filter((item) => !item.developer || matchesNavItem(current, item)),
    }))
    .filter((domain) => domain.items.length > 0);
}

function matchesNavItem(pathname: string, item: NavItem): boolean {
  if (item.end) return pathname === item.to;
  return pathname === item.to || pathname.startsWith(`${item.to}/`);
}

export function findDomainForPath(
  pathname: string,
  domains: NavDomain[] = ADMIN_NAV_DOMAINS,
): NavDomain | null {
  pathname = internalAdminPath(pathname);
  /**
   * The section whose page matches most closely: every Settings page sits
   * under `/admin/settings`, so the General page's prefix must not claim
   * `/admin/settings/account` from People & roles.
   */
  let best: { domain: NavDomain; length: number } | null = null;
  for (const domain of domains) {
    for (const item of domain.items) {
      if (matchesNavItem(pathname, item) && (!best || item.to.length > best.length)) {
        best = { domain, length: item.to.length };
      }
    }
  }
  return best?.domain ?? null;
}

/** The page a URL belongs to: the dashboard, else the longest matching nav item. */
export function findNavItemForPath(
  pathname: string,
  domains: NavDomain[] = ADMIN_NAV_DOMAINS,
): NavItem | null {
  pathname = internalAdminPath(pathname);
  if (matchesNavItem(pathname, ADMIN_DASHBOARD)) return ADMIN_DASHBOARD;
  let best: NavItem | null = null;
  for (const domain of domains) {
    for (const item of domain.items) {
      if (matchesNavItem(pathname, item) && (!best || item.to.length > best.to.length)) best = item;
    }
  }
  return best;
}

export function isDomainActive(domain: NavDomain, pathname: string): boolean {
  pathname = internalAdminPath(pathname);
  return domain.items.some((item) => matchesNavItem(pathname, item));
}

/**
 * Prefer the plugin's own label for `locale` (exact, then the base language),
 * then the core catalog translation, then the English label the plugin shipped.
 */
export function navLabel(
  t: (key: string) => string,
  item: Pick<NavItem, "key" | "label" | "labels">,
  locale?: string,
): string {
  if (locale && item.labels) {
    const own = item.labels[locale] ?? item.labels[locale.split("-")[0]!];
    if (own) return own;
  }
  const translated = t(item.key);
  if (translated !== item.key) return translated;
  return item.label ?? item.key;
}

const ALL_ADMIN_ROLES = ["administrator", "editor", "author", "contributor"];

/**
 * Which roles can open each admin page without hitting a 403 on its very
 * first request — mirrors the `requireRole` on that page's primary GET route
 * (see the matching route file for the source of truth). Missing here means
 * "no core rule" — the item stays visible; that's true for pages the server
 * only gates behind `requireSession` (Settings, Languages, Design, Menus),
 * and for plugin pages, which police themselves.
 *
 * This is a UX convenience only. Every path here is still enforced
 * server-side regardless of what the client shows or hides.
 */
const NAV_ACCESS: Record<string, string[]> = {
  "/admin/media": ["administrator", "editor", "author"],
  "/admin/comments": ["administrator", "editor"],
  "/admin/trash": ["administrator", "editor"],
  "/admin/themes": ["administrator", "editor"],
  "/admin/widgets": ["administrator", "editor"],
  "/admin/plugins": ["administrator", "editor"],
  "/admin/marketplace": ["administrator"],
  "/admin/settings/security": ["administrator"],
  "/admin/settings/security/headers": ["administrator"],
  "/admin/settings/security/advanced": ["administrator"],
  "/admin/settings/security/admin-path": ["administrator"],
  "/admin/settings/security/passkeys": ["administrator"],
  "/admin/settings/security/custom-code": ["administrator"],
  "/admin/settings/security/sign-in": ["administrator"],
  "/admin/settings/security/audit": ["administrator"],
  "/admin/users": ["administrator", "editor"],
  /** Everyone's own account and 2FA: requireSession only server-side, not admin-only. */
  "/admin/settings/account": ALL_ADMIN_ROLES,
  "/admin/settings/data-requests": ["administrator"],
  "/admin/settings/tools": ["administrator"],
  "/admin/settings/backups": ["administrator"],
  "/admin/settings/diagnostics": ["administrator"],
  "/admin/settings/updates": ["administrator"],
  "/admin/settings/webhooks": ["administrator"],
  "/admin/settings/api": ["administrator"],
  "/admin/settings/ai": ["administrator"],
  "/admin/settings/cdn": ["administrator"],
  "/admin/settings/storage": ["administrator"],
  "/admin/settings/domains": ["administrator"],
  "/admin/platform": ["administrator"],
  "/admin/settings/permalinks": ["administrator"],
  "/admin/settings/pwa": ["administrator"],
  "/admin/settings/placeholders": ["administrator"],
  "/admin/settings/redirects": ["administrator"],
};

/** Every rule path, longest first, so a nested route matches its owning page. */
const NAV_ACCESS_PATHS = Object.keys(NAV_ACCESS).sort((a, b) => b.length - a.length);

/** The nav rule that governs a URL — a builder page under /admin/content/:id
 *  is governed by the /admin/content rule, for instance. Null when no rule
 *  applies (nothing to hide, nothing to guard). */
export function navRuleFor(pathname: string): string | null {
  pathname = internalAdminPath(pathname);
  for (const path of NAV_ACCESS_PATHS) {
    if (pathname === path || pathname.startsWith(`${path}/`)) return path;
  }
  return null;
}

/** Who is looking. Omitted fields keep the older role-only check. */
export interface NavAudience {
  /** False on a site created under this installation. Updates and health stay on the first site. */
  installationRoot?: boolean;
  /** False for a site administrator who cannot manage workspaces. */
  platformOperator?: boolean;
  /** Admin paths this website is not allowed to open. */
  disabledPaths?: readonly string[];
  /** Plugin page path → roles that may open it, from each page's `roles`. */
  pluginPageRoles?: Readonly<Record<string, readonly string[]>>;
  /** The session's capabilities, so a custom role with a page's capability sees it. */
  capabilities?: readonly string[];
  /** Plugin id → capabilities that plugin declares, from `pluginCapabilities`. */
  pluginCapabilities?: Readonly<Record<string, readonly string[]>>;
  /** Plugin pages filed under Platform, from `operatorPluginPages`: operators only. */
  operatorPages?: readonly string[];
}

/** Paths of plugin pages in the Platform group, which only platform operators open. */
export function operatorPluginPages(items: readonly PluginMenuItem[]): string[] {
  return items.filter((item) => item.domain === "platform").map((item) => item.path);
}

/**
 * Pages a capability also opens, for custom roles that are not in the role
 * list above (justflows-ce#314). Only pages whose server route checks that
 * capability belong here; a page behind `requireRole` would answer 403.
 */
const NAV_CAPABILITY: Record<string, string> = {
  "/admin/themes": "design:manage",
  "/admin/widgets": "design:manage",
  "/admin/users": "users:read",
  "/admin/settings/security/custom-code": "code:manage",
};

/** Roles each plugin page declares, for `NavAudience.pluginPageRoles`. */
export function pluginPageRoles(items: readonly PluginMenuItem[]): Record<string, readonly string[]> {
  const out: Record<string, readonly string[]> = {};
  for (const item of items) if (item.roles?.length) out[item.path] = item.roles;
  return out;
}

/** Capabilities each plugin declares, for `NavAudience.pluginCapabilities`. */
export function pluginCapabilities(items: readonly PluginMenuItem[]): Record<string, readonly string[]> {
  const out: Record<string, readonly string[]> = {};
  for (const item of items) if (item.capabilities?.length && !out[item.pluginId]) out[item.pluginId] = item.capabilities;
  return out;
}

const PLUGIN_PAGE_RE = /^\/admin\/plugins\/([^/]+)/;

/**
 * Whether the viewer holds a capability that opens this page without its role:
 * one the owning plugin declares for a plugin page, or the page's entry in
 * `NAV_CAPABILITY`. The plugin's own routes still check each request.
 */
function capabilityOpens(pathname: string, rule: string | null, audience: NavAudience | undefined): boolean {
  const held = audience?.capabilities;
  if (!held?.length) return false;
  const pluginId = PLUGIN_PAGE_RE.exec(pathname)?.[1];
  const declared = pluginId ? audience?.pluginCapabilities?.[pluginId] : undefined;
  if (declared?.some((capability) => held.includes(capability))) return true;
  const capability = rule ? NAV_CAPABILITY[rule] : undefined;
  return Boolean(capability && held.includes(capability));
}

/** The roles declared by the plugin page a path belongs to (longest match), if any. */
function pluginRolesFor(pathname: string, pages: Readonly<Record<string, readonly string[]>>): readonly string[] | null {
  let best: string | null = null;
  for (const path of Object.keys(pages)) {
    if ((pathname === path || pathname.startsWith(`${path}/`)) && (!best || path.length > best.length)) best = path;
  }
  return best ? pages[best] ?? null : null;
}

const INSTALLATION_ROOT_PREFIXES = ["/admin/settings/diagnostics", "/admin/settings/updates", "/admin/marketplace", "/admin/settings/security/web-server", "/admin/settings/security/integrity"];
const OPERATOR_PREFIXES = ["/admin/platform"];

function matchesPrefix(pathname: string, prefixes: readonly string[]): boolean {
  return prefixes.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
}

/** A switched-off screen and those below it; a path ending in `$` is that screen only (#408). */
function matchesDisabled(pathname: string, disabled: readonly string[]): boolean {
  return disabled.some((path) => (path.endsWith("$") ? pathname === path.slice(0, -1) : pathname === path || pathname.startsWith(`${path}/`)));
}

/** Can this role open the page a URL belongs to, per the table above? */
export function canAccessPath(
  role: string | null | undefined,
  pathname: string,
  audience?: NavAudience,
): boolean {
  if (!role) return false;
  pathname = internalAdminPath(pathname);
  if (audience?.installationRoot === false && matchesPrefix(pathname, INSTALLATION_ROOT_PREFIXES)) return false;
  if (audience?.platformOperator === false && matchesPrefix(pathname, OPERATOR_PREFIXES)) return false;
  if (audience?.platformOperator !== true && audience?.operatorPages && matchesPrefix(pathname, audience.operatorPages)) return false;
  if (audience?.disabledPaths && matchesDisabled(pathname, audience.disabledPaths)) return false;
  const declared = audience?.pluginPageRoles ? pluginRolesFor(pathname, audience.pluginPageRoles) : null;
  const rule = navRuleFor(pathname);
  if (declared) return declared.includes(role) || capabilityOpens(pathname, rule, audience);
  if (!rule) return true;
  return (NAV_ACCESS[rule] ?? ALL_ADMIN_ROLES).includes(role) || capabilityOpens(pathname, rule, audience);
}

/** Drop nav items — and domains left with none — the role can't open. */
export function filterDomainsByRole(
  domains: NavDomain[],
  role: string | null | undefined,
  audience?: NavAudience,
): NavDomain[] {
  return domains
    .map((domain) => ({
      ...domain,
      items: domain.items.filter((item) => canAccessPath(role, item.to, audience)),
    }))
    .filter((domain) => domain.items.length > 0);
}
