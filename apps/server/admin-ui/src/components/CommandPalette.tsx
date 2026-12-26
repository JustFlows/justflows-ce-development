// SPDX-License-Identifier: MIT
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { useNavigate } from "../admin-router";
import { useT } from "../i18n/I18nProvider";
import { pluginSettingHit, SETTING_ENTRIES, SETTINGS_GROUPS, settingsGroupOf, settingsPageLabel } from "../config/settings-registry";
import { ADMIN_DASHBOARD, localizedLabel, navLabel, type NavDomain } from "../config/admin-nav";
import type { PluginAdminAction, PluginSettingEntry } from "./PluginMenuProvider";
import type { ContentTypeMenu } from "../lib/content-type-navigation";
import { NavGlyph } from "./Icon";
import { matchesWords } from "../lib/match-words";
import { useDisabledFeatures } from "./SessionProvider";

/** Whether every query word starts a word of the row's label, hint or keywords. */
export function matchesQuery(query: string, item: Pick<PaletteItem, "label" | "hint" | "keywords">): boolean {
  return matchesWords(query, [item.label, item.hint ?? "", ...(item.keywords ?? [])]);
}

/** One row in the palette. `run` does what the row says. */
export type PaletteItem = {
  id: string;
  group: "actions" | "pages" | "content" | "assistant";
  label: string;
  hint?: string;
  /** Extra words that find this row but are not shown. */
  keywords?: string[];
  icon: string;
  run: () => void;
};

/**
 * Every page the viewer may open, Developer-mode pages included: search
 * reaches everything. Settings pages show their Settings group, and each
 * setting in the registry is a row of its own that opens it at its field.
 */
export function pageItems(
  domains: NavDomain[],
  t: (key: string, vars?: Record<string, string | number>) => string,
  locale: string,
  go: (to: string) => void,
  disabledFeatures: readonly string[] = [],
): PaletteItem[] {
  const items: PaletteItem[] = [
    { id: "page:home", group: "pages", label: t(ADMIN_DASHBOARD.key), icon: ADMIN_DASHBOARD.icon, run: () => go(ADMIN_DASHBOARD.to) },
  ];
  const seen = new Set<string>([ADMIN_DASHBOARD.to]);
  const settingsPages = new Map<string, { label: string; where: string }>();
  for (const domain of domains) {
    for (const item of domain.items) {
      if (seen.has(item.to)) continue;
      seen.add(item.to);
      const group = domain.group === "settings" ? SETTINGS_GROUPS.find((entry) => entry.id === settingsGroupOf(item, domain)) : undefined;
      const label = group ? settingsPageLabel(t, item, locale) : navLabel(t, item, locale);
      const section = group ? `${t("nav.groups.settings")} › ${t(group.labelKey)}` : navLabel(t, domain, locale);
      if (group) settingsPages.set(item.to, { label, where: section });
      items.push({
        id: `page:${item.to}`,
        group: "pages",
        label,
        hint: item.developer ? `${section} · ${t("shell.developerMode.label")}` : section === label ? undefined : section,
        icon: item.icon,
        run: () => go(item.to),
      });
    }
  }
  for (const entry of SETTING_ENTRIES) {
    const page = settingsPages.get(entry.path);
    if (!page || (entry.feature && disabledFeatures.includes(entry.feature))) continue;
    const label = t(entry.titleKey);
    if (label === page.label) continue;
    items.push({
      id: `setting:${entry.id}`,
      group: "pages",
      label,
      hint: `${page.where} › ${page.label}`,
      keywords: t(`settings.find.${entry.id}`).split(",").map((word) => word.trim()).filter(Boolean),
      icon: "settings",
      run: () => go(entry.field ? `${entry.path}#${entry.field}` : entry.path),
    });
  }
  return items;
}

type SearchHit = { id: string; title: string; type: string; status: string };

const MAX_PAGES = 8;
const MAX_CONTENT = 6;

export function CommandPalette({
  open,
  onClose,
  domains,
  contentTypes,
  pluginActions = [],
  pluginSettings = [],
  assistant,
}: {
  open: boolean;
  onClose: () => void;
  domains: NavDomain[];
  contentTypes: ContentTypeMenu[];
  /** Actions active plugins declare, already limited to pages this user may open. */
  pluginActions?: PluginAdminAction[];
  /** Active plugins' settings this viewer may open, found like core settings. */
  pluginSettings?: PluginSettingEntry[];
  /** Opens the assistant panel; omitted when the viewer cannot use it. */
  assistant?: () => void;
}) {
  const { t, locale } = useT();
  const navigate = useNavigate();
  const listId = useId();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [searching, setSearching] = useState(false);

  useEffect(() => {
    if (!open) return;
    returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setQuery("");
    setActive(0);
    setHits([]);
    requestAnimationFrame(() => inputRef.current?.focus());
    return () => returnFocus.current?.focus();
  }, [open]);

  /** Content entries by title and text, through the same permission-scoped search as the content list. */
  useEffect(() => {
    const q = query.trim();
    if (!open || q.length < 2) {
      setHits([]);
      setSearching(false);
      return;
    }
    const controller = new AbortController();
    setSearching(true);
    const timer = setTimeout(() => {
      const params = new URLSearchParams({ q, limit: String(MAX_CONTENT), page: "1" });
      fetch(`/api/search?${params}`, { signal: controller.signal, headers: { Accept: "application/json" } })
        .then((res) => (res.ok ? (res.json() as Promise<{ items?: SearchHit[] }>) : { items: [] }))
        .then((data) => {
          if (!controller.signal.aborted) setHits((data.items ?? []).slice(0, MAX_CONTENT));
        })
        .catch(() => {
          if (!controller.signal.aborted) setHits([]);
        })
        .finally(() => {
          if (!controller.signal.aborted) setSearching(false);
        });
    }, 200);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [open, query]);

  const disabledFeatures = useDisabledFeatures();
  const items = useMemo(() => {
    const go = (to: string) => {
      onClose();
      navigate(to);
    };
    const typeLabel = new Map(contentTypes.map((type) => [type.slug, type.label]));
    const actions: PaletteItem[] = [
      ...contentTypes.map((type) => ({
        id: `new:${type.slug}`,
        group: "actions" as const,
        label: t("contentTypes.newEntry", { label: type.label }),
        icon: "plus",
        run: () => go(`/admin/content/new?type=${encodeURIComponent(type.slug)}`),
      })),
      ...pluginActions.map((action) => ({
        id: `plugin:${action.pluginId}:${action.id}`,
        group: "actions" as const,
        label: localizedLabel(action.label, locale),
        keywords: action.keywords,
        icon: action.icon ?? "plug",
        run: () => go(action.path),
      })),
      {
        id: "view-site",
        group: "actions",
        label: t("palette.viewSite"),
        icon: "external",
        run: () => {
          onClose();
          window.open("/", "_blank", "noopener");
        },
      },
    ];
    const pages = [
      ...pageItems(domains, t, locale, go, disabledFeatures),
      ...pluginSettings.map((entry): PaletteItem => {
        const hit = pluginSettingHit(entry, t("shell.groups.plugins"));
        return {
          id: hit.key,
          group: "pages",
          label: hit.title,
          hint: hit.where,
          ...(entry.description ? { keywords: [entry.description] } : {}),
          icon: "settings",
          run: () => go(hit.to),
        };
      }),
    ];
    const content: PaletteItem[] = hits.map((hit) => ({
      id: `content:${hit.id}`,
      group: "content",
      label: hit.title || t("palette.untitled"),
      hint: `${typeLabel.get(hit.type) ?? hit.type} · ${hit.status}`,
      icon: "file",
      run: () => go(`/admin/content/${encodeURIComponent(hit.id)}`),
    }));
    const ask: PaletteItem[] = assistant
      ? [
          {
            id: "assistant",
            group: "assistant",
            label: t("palette.askAssistant"),
            icon: "sparkles",
            run: () => {
              onClose();
              assistant();
            },
          },
        ]
      : [];
    const q = query.trim();
    const matchedActions = actions.filter((item) => matchesQuery(q, item));
    const matchedPages = pages.filter((item) => matchesQuery(q, item)).slice(0, q ? MAX_PAGES : 6);
    return [...(q ? matchedActions : matchedActions.slice(0, 3)), ...matchedPages, ...content, ...ask];
  }, [assistant, contentTypes, disabledFeatures, domains, hits, locale, navigate, onClose, pluginActions, pluginSettings, query, t]);

  useEffect(() => {
    setActive((index) => Math.min(index, Math.max(items.length - 1, 0)));
  }, [items.length]);

  if (!open) return null;

  function onKeyDown(event: ReactKeyboardEvent) {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActive((index) => (items.length ? (index + 1) % items.length : 0));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive((index) => (items.length ? (index - 1 + items.length) % items.length : 0));
    } else if (event.key === "Enter") {
      event.preventDefault();
      items[active]?.run();
    } else if (event.key === "Escape") {
      event.preventDefault();
      onClose();
    } else if (event.key === "Tab") {
      /** The input is the only focus stop; keep focus inside the dialog. */
      event.preventDefault();
    }
  }

  const optionId = (index: number) => `${listId}-option-${index}`;
  let lastGroup: PaletteItem["group"] | null = null;

  return (
    <div className="jf-palette" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div className="jf-palette__dialog" role="dialog" aria-modal="true" aria-label={t("palette.title")} onKeyDown={onKeyDown}>
        <div className="jf-palette__search">
          <NavGlyph icon="search" className="jf-palette__glyph" />
          <input
            ref={inputRef}
            id="jf-palette-input"
            className="jf-palette__input"
            type="text"
            role="combobox"
            aria-expanded="true"
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={items.length ? optionId(active) : undefined}
            autoComplete="off"
            spellCheck={false}
            placeholder={t("palette.placeholder")}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setActive(0);
            }}
          />
          <kbd className="jf-palette__kbd">{t("palette.escapeKey")}</kbd>
        </div>
        <ul className="jf-palette__list" id={listId} role="listbox" aria-label={t("palette.title")}>
          {items.map((item, index) => {
            const heading = item.group !== lastGroup ? t(`palette.groups.${item.group}`) : null;
            lastGroup = item.group;
            return (
              <li key={item.id} role="presentation">
                {heading ? (
                  <div className="jf-palette__group" aria-hidden="true">
                    {heading}
                  </div>
                ) : null}
                <div
                  id={optionId(index)}
                  role="option"
                  aria-selected={index === active}
                  className="jf-palette__option"
                  onMouseMove={() => setActive(index)}
                  onClick={() => item.run()}
                >
                  <NavGlyph icon={item.icon} className="jf-palette__glyph" />
                  <span className="jf-palette__label">{item.label}</span>
                  {item.hint ? <span className="jf-palette__hint">{item.hint}</span> : null}
                </div>
              </li>
            );
          })}
        </ul>
        {items.length === 0 && !searching ? (
          <p className="jf-palette__empty" role="status">
            {t("palette.empty", { query: query.trim() })}
          </p>
        ) : null}
        <div className="jf-palette__foot" aria-live="polite">
          {searching ? <span>{t("palette.searching")}</span> : null}
          <span>
            <kbd className="jf-palette__kbd">↑↓</kbd> {t("palette.move")}
          </span>
          <span>
            <kbd className="jf-palette__kbd">↵</kbd> {t("palette.choose")}
          </span>
        </div>
      </div>
    </div>
  );
}
