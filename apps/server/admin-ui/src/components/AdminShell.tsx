import { Suspense, useEffect, useMemo, useState } from "react";
import { Outlet, useLocation } from "react-router-dom";
import { Link, Navigate } from "../admin-router";
import { adminBasePath } from "../admin-path";
import { useT } from "../i18n/I18nProvider";
import {
  ADMIN_DASHBOARD,
  canAccessPath,
  filterDomainsByRole,
  filterDomainsByVisibility,
  visibilityUrlsOf,
  filterDomainsForMode,
  showsSectionTabs,
  findDomainForPath,
  navLabel,
  type NavDomain,
} from "../config/admin-nav";
import DomainSubnav from "./DomainSubnav";
import { useContentTypeMenu, usePluginMenu } from "./PluginMenuProvider";
import { useSession } from "./SessionProvider";
import { useNavAccess } from "./useNavAccess";
import { initialJson } from "../ssr-data";
import { AssistantProvider, useAssistant } from "./ai/AssistantProvider";
import { RouteFallback } from "./RouteFallback";
import AdminErrorBoundary from "./AdminErrorBoundary";
import { useDeveloperMode } from "./DeveloperModeProvider";
import { CommandPalette } from "./CommandPalette";
import { useFocusFieldFromHash } from "../lib/use-focus-from-hash";
import { MobileTabBar, type MobileTab } from "./MobileTabBar";
import { ShellSidebar } from "./shell/ShellSidebar";
import { ShellTopBar } from "./shell/ShellTopBar";
import { usePluginVisibility } from "./shell/usePluginVisibility";
import { SettingsFrame } from "./shell/SettingsFrame";
import { GlobalLoader } from "./ui/GlobalLoader";

/** Whether the shortcut is ⌘K (Apple keyboards) or Ctrl+K, for the hint in the search field. */
function usesCommandKey(): boolean {
  return typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
}

/** The ⌘K palette, inside the assistant provider so it can offer "Ask the assistant". */
function PaletteHost({ open, onClose, domains }: { open: boolean; onClose: () => void; domains: NavDomain[] }) {
  const { available, open: openAssistant } = useAssistant();
  const contentTypes = useContentTypeMenu();
  const { actions, settings } = usePluginMenu();
  const { canOpen } = useNavAccess();
  const pluginActions = useMemo(() => actions.filter((action) => canOpen(action.path)), [actions, canOpen]);
  const pluginSettings = useMemo(() => settings.filter((entry) => canOpen(`/admin/plugins/${entry.pluginId}/settings`)), [settings, canOpen]);
  return (
    <CommandPalette
      open={open}
      onClose={onClose}
      domains={domains}
      contentTypes={contentTypes}
      pluginActions={pluginActions}
      pluginSettings={pluginSettings}
      assistant={available ? () => openAssistant() : undefined}
    />
  );
}

/** The restriction notice links to the restricting plugin's screen, except on that screen itself. */
export function restrictionLinkShown(pathname: string, url: string): boolean {
  return !(pathname === url || pathname.startsWith(`${url}/`));
}

export default function AdminShell() {
  const { pathname } = useLocation();
  /** A link to `page#field` (from settings search) opens with that field in view and focused. */
  useFocusFieldFromHash();
  const { enabled: developerMode } = useDeveloperMode();
  const { t, locale } = useT();
  const [navOpen, setNavOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [commandKey, setCommandKey] = useState(false);
  const [version, setVersion] = useState(
    () => initialJson<{ version?: string }>("/api/updates")?.version ?? "",
  );
  const { session } = useSession();
  // Domains carry the pages of whichever plugins are installed right now, cut
  // down to the ones this role won't hit a 403 opening.
  const { domains: allDomains } = usePluginMenu();
  const { role, audience } = useNavAccess();
  const roleDomains = useMemo(() => filterDomainsByRole(allDomains, role, audience), [allDomains, role, audience]);
  /** Plugin pages with a `visibility` route show only once it answers `{ visible: true }`: sidebar, section tabs and palette alike. */
  const visibilityUrls = useMemo(() => visibilityUrlsOf(roleDomains), [roleDomains]);
  const visible = usePluginVisibility(visibilityUrls);
  const domains = useMemo(() => filterDomainsByVisibility(roleDomains, visible), [roleDomains, visible]);
  /** A restricted workspace prepares everything but publishes nothing until the step on `url` is done. */
  const restriction = session?.workspaceRestriction ?? null;
  /** What the menu shows: technical screens only in Developer mode, plus the page the user is on. */
  const visibleDomains = useMemo(
    () => filterDomainsForMode(domains, developerMode, pathname),
    [domains, developerMode, pathname],
  );
  const activeDomain = findDomainForPath(pathname, visibleDomains);
  /** Settings, people, security and maintenance pages open inside the one Settings page. */
  const settingsSections = useMemo(() => visibleDomains.filter((domain) => domain.group === "settings"), [visibleDomains]);
  const inSettings = activeDomain?.group === "settings";
  /** Phone tabs: Home, Content, Create (search with its create actions), Plugins, and the full menu. */
  const mobileTabs = useMemo<MobileTab[]>(() => {
    const section = (slug: string) => visibleDomains.find((domain) => domain.slug === slug);
    const tabs: MobileTab[] = [
      { key: "home", label: t(ADMIN_DASHBOARD.key), icon: ADMIN_DASHBOARD.icon, to: ADMIN_DASHBOARD.to, active: !activeDomain },
    ];
    const content = section("content");
    if (content) tabs.push({ key: "content", label: navLabel(t, content, locale), icon: content.icon, to: content.items[0]!.to, active: activeDomain === content });
    tabs.push({ key: "create", label: t("shell.create"), icon: "plus", onSelect: () => setPaletteOpen(true) });
    const plugins = section("extensions");
    if (plugins) tabs.push({ key: "plugins", label: navLabel(t, plugins, locale), icon: plugins.icon, to: plugins.items[0]!.to, active: activeDomain === plugins });
    tabs.push({ key: "more", label: t("shell.more"), icon: "menu", onSelect: () => setNavOpen(true), expanded: navOpen });
    return tabs;
  }, [activeDomain, locale, navOpen, t, visibleDomains]);
  // A role's own capabilities can only be known once /api/auth/me resolves —
  // usually already true from SSR. Never bounce on that first, unresolved
  // render; only once we actually know the role lacks access.
  const canOpenCurrentPage = role === null || canAccessPath(role, pathname, audience);

  /** ⌘K / Ctrl+K opens search from anywhere in the admin. */
  useEffect(() => {
    setCommandKey(usesCommandKey());
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setPaletteOpen((open) => !open);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Close the mobile drawer whenever the route changes.
  useEffect(() => setNavOpen(false), [pathname]);

  useEffect(() => {
    fetch("/api/updates")
      .then((r) => r.json())
      .then((data: { version?: string }) => {
        if (data.version) setVersion(data.version);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!navOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setNavOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [navOpen]);

  async function logout() {
    await fetch("/api/auth/logout", { method: "POST" });
    // A full load of the hidden staff sign-in page; the public /login is for
    // members only once the admin path has been moved.
    window.location.assign(`${adminBasePath()}/login`);
  }

  // Reached by a direct URL, a bookmark, or a link this role's own nav no
  // longer shows — bounce to the dashboard rather than mount a page that
  // would just fail its first fetch. Server-side authorization is what
  // actually protects the data either way.
  if (!canOpenCurrentPage) {
    const currentDomain = findDomainForPath(pathname, allDomains);
    const securityLanding = currentDomain?.slug === "security"
      ? domains.find((domain) => domain.slug === "security")?.items[0]?.to
      : undefined;
    return <Navigate to={securityLanding ?? "/admin"} replace />;
  }

  return (
    <AssistantProvider>
    <div className="jf-app">
      <GlobalLoader />
      <button
        type="button"
        className="jf-scrim"
        data-open={navOpen}
        aria-label={t("shell.closeNavigation")}
        onClick={() => setNavOpen(false)}
      />

      <ShellSidebar domains={visibleDomains} open={navOpen} onLogout={() => void logout()} version={version} />

      <main className="jf-main">
        <ShellTopBar
          onSearch={() => setPaletteOpen(true)}
          onOpenNav={() => setNavOpen(true)}
          navOpen={navOpen}
          shortcut={commandKey ? t("palette.shortcutMac") : t("palette.shortcut")}
        />

        {restriction ? (
          <div className="jf-banner jf-banner--warn" role="status">
            <span className="jf-banner__icon" aria-hidden="true">!</span>
            <div>
              <div className="jf-banner__title">{t("shell.workspaceRestrictedTitle")}</div>
              <div className="jf-banner__sub">
                {t("shell.workspaceRestricted")}
                {restrictionLinkShown(pathname, restriction.url) ? (
                  <>
                    {" "}
                    <Link to={restriction.url}>{t("shell.workspaceRestrictedAction")}</Link>
                  </>
                ) : null}
              </div>
            </div>
          </div>
        ) : null}
        {session?.passkeyEnrollmentRequired && !pathname.endsWith("/settings/account") ? (
          <div className="jf-banner jf-banner--warn" role="status">
            <span className="jf-banner__icon" aria-hidden="true">!</span>
            <div>
              <div className="jf-banner__title">{t("security.account.passkeys.requiredTitle")}</div>
              <div className="jf-banner__sub">
                {t("security.account.passkeys.required")}{" "}
                <Link to="/admin/settings/account?enrol=passkey">{t("security.account.passkeys.add")}</Link>
              </div>
            </div>
          </div>
        ) : null}
        {session?.mfaEnrollmentRequired && !session.passkeyEnrollmentRequired && !pathname.endsWith("/settings/account") ? (
          <div className="jf-banner jf-banner--warn" role="status">
            <span className="jf-banner__icon" aria-hidden="true">!</span>
            <div>
              <div className="jf-banner__title">{t("security.account.mfaRequired.title")}</div>
              <div className="jf-banner__sub">
                {t("security.account.mfaRequired.body")}{" "}
                <Link to="/admin/settings/account">{t("security.account.mfaRequired.action")}</Link>
              </div>
            </div>
          </div>
        ) : null}
        {/* One page is already the sidebar item — don't repeat it as a top bar. */}
        {showsSectionTabs(activeDomain) && <DomainSubnav domain={activeDomain} />}
        {/* The shell stays on screen while the next page's chunk loads. */}
        {inSettings ? (
          <SettingsFrame sections={settingsSections}>
            <AdminErrorBoundary variant="inline" resetKey={pathname}>
              <Suspense fallback={<RouteFallback />}>
                <Outlet />
              </Suspense>
            </AdminErrorBoundary>
          </SettingsFrame>
        ) : (
          <AdminErrorBoundary variant="inline" resetKey={pathname}>
            <Suspense fallback={<RouteFallback />}>
              <Outlet />
            </Suspense>
          </AdminErrorBoundary>
        )}
      </main>
      <MobileTabBar tabs={mobileTabs} />
      <PaletteHost open={paletteOpen} onClose={() => setPaletteOpen(false)} domains={domains} />
    </div>
    </AssistantProvider>
  );
}
