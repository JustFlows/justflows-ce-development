import { useSearchParams } from "react-router-dom";
import ContentAgenda from "../../../components/ContentAgenda";
import { useT } from "../../../i18n/I18nProvider";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "../../../admin-router";
import { initialJson } from "../../../ssr-data";
import { useOptionalSession } from "../../../components/SessionProvider";
import { NavGlyph } from "../../../components/Icon";
import { Badge, type BadgeTone } from "../../../components/ui/Badge";
import { FilterSelect } from "../../../components/ui/FilterSelect";
import { Tabs } from "../../../components/ui/Tabs";
import { Pagination } from "../../../components/ui/Pagination";
import { relativeTime } from "../../../lib/relative-time";
import {
  CONTENT_STATUS_FILTERS,
  DEFAULT_CONTENT_FILTERS,
  contentFiltersToParams,
  readContentFilters,
  type ContentFilters,
  type ContentStatusFilter,
} from "../../../lib/content-list-filters";
import { BulkNotice, ContentBulkActions, BULK_LIMIT, type BulkOutcome } from "./ContentBulkActions";
import { SavedViews } from "./SavedViews";
import { taxonomiesFor, useContentTaxonomies } from "./content-taxonomies";

interface ContentItem {
  id: string;
  type: string;
  title: string;
  slug: string;
  locale: string;
  translationGroupId?: string | null;
  status: string;
  authorId?: string | null;
  /** Sent by the list (one join, no per-row lookups). */
  authorName?: string | null;
  publishOn?: string | null;
  unpublishOn?: string | null;
  updatedAt: string;
  hasWorkingRevision?: boolean;
  /** Every entry of the row's translation group the caller can see, this one included. */
  translations?: Array<{ id: string; locale: string }>;
}

/** One numbered page of `GET /api/content?page=`. */
interface ContentListPageResult {
  items: ContentItem[];
  total: number;
  page: number;
  pageSize: number;
  statusCounts: Record<ContentStatusFilter, number>;
}

interface ContentTypeSummary {
  slug: string;
  label: string;
  settings?: { pluralLabel?: string };
}

const STATUS_FILTER_LABEL_KEYS: Record<(typeof CONTENT_STATUS_FILTERS)[number], string> = {
  all: "content.list.statusAll",
  draft: "content.list.statusDraft",
  published: "content.list.statusPublished",
  scheduled: "content.list.statusScheduled",
};

const LIST_PANEL_ID = "jf-content-list";
/** Rows per page of the list. */
export const CONTENT_LIST_PAGE_SIZE = 50;
/** Matches per page of a search; `/api/search` serves at most 100 pages. */
const SEARCH_PAGE_SIZE = 20;
const SEARCH_MAX_PAGES = 100;
const NO_COUNTS: Record<ContentStatusFilter, number> = { all: 0, published: 0, draft: 0, scheduled: 0 };

/** A list answer with every field the screen reads, whatever the server left out. */
function listPageFrom(data: Partial<ContentListPageResult> & { items: ContentItem[] }, page: number): ContentListPageResult {
  return {
    items: data.items,
    total: Number(data.total) || 0,
    page: Number(data.page) || page,
    pageSize: Number(data.pageSize) || CONTENT_LIST_PAGE_SIZE,
    statusCounts: { ...NO_COUNTS, ...data.statusCounts },
  };
}

/**
 * The list request for the filters and page. "All languages" asks for one row
 * per translation group (`group=1`); the server prefers the site's default
 * language. With no filters, page 1 is `/api/content?page=1&pageSize=50&group=1`,
 * which the admin server prefetches (admin-ssr.ts).
 */
export function contentListUrl(filters: ContentFilters, term: string, page: number): string {
  const params = new URLSearchParams({ page: String(page), pageSize: String(CONTENT_LIST_PAGE_SIZE) });
  if (filters.locale === "all") params.set("group", "1");
  else params.set("locale", filters.locale);
  if (filters.type !== "all") params.set("type", filters.type);
  if (filters.status !== "all") params.set("status", filters.status);
  if (filters.author === "me") params.set("author", "me");
  if (filters.updated !== "any") params.set("updated", filters.updated);
  if (term) params.set("term", term);
  return `/api/content?${params}`;
}

/**
 * Content: one list for every content type. Types sit side by side in the
 * collection list; status tabs, filters and saved views narrow the table, and
 * selected rows can be published, unpublished or trashed together. Filters
 * live in the address bar, so a view can be bookmarked, shared or saved.
 */
export default function ContentPage() {
  const { t, locale: uiLocale } = useT();
  const session = useOptionalSession();
  // Admin content list always spans every language, regardless of the
  // site's default published language — that setting governs public
  // rendering, not what admins can see and manage here.
  const prefetchedLanguages = initialJson<{ languages?: Array<{ code: string; isDefault?: boolean }> }>(
    "/api/languages",
  );
  const prefetchedTypes = initialJson<{ types?: ContentTypeSummary[] }>("/api/content-types");
  const prefetchedSettings = initialJson<{
    home_page_id?: string | null;
    blog_page_id?: string | null;
  }>("/api/settings");
  const [languages, setLanguages] = useState<Array<{ code: string; isDefault?: boolean }>>(
    prefetchedLanguages?.languages ?? [],
  );
  const [types, setTypes] = useState<ContentTypeSummary[]>(prefetchedTypes?.types ?? []);
  const [homePageId, setHomePageId] = useState<string | null>(
    prefetchedSettings?.home_page_id ?? null,
  );
  const [blogPageId, setBlogPageId] = useState<string | null>(
    prefetchedSettings?.blog_page_id ?? null,
  );
  const [catalogError, setCatalogError] = useState(false);
  const [catalogBusy, setCatalogBusy] = useState(true);
  const [agenda, setAgenda] = useState(false);
  const [searchParams, setSearchParams] = useSearchParams();
  const filters = useMemo(() => readContentFilters(searchParams), [searchParams]);
  const setFilters = useCallback(
    (patch: Partial<ContentFilters>) => setSearchParams(contentFiltersToParams({ ...filters, ...patch }), { replace: true }),
    [filters, setSearchParams],
  );
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const { taxonomies, reload: reloadTaxonomies } = useContentTaxonomies();
  const listTaxonomies = taxonomiesFor(taxonomies, filters.type);
  /** The chosen term applies only while its taxonomy has a filter on screen, so no hidden filter narrows the list. */
  const activeTerm = listTaxonomies.some((taxonomy) => taxonomy.terms.some((term) => term.id === filters.term)) ? filters.term : "";
  const [bulkOutcome, setBulkOutcome] = useState<BulkOutcome | null>(null);

  /**
   * The list's page belongs to the filters it was chosen under: other filters
   * start at page 1 without a second request. A bulk action reloads the page
   * the user is on (`listRound`).
   */
  const filterKey = searchParams.toString();
  const [pageState, setPageState] = useState({ key: filterKey, page: 1 });
  const listPage = pageState.key === filterKey ? pageState.page : 1;
  const [listRound, setListRound] = useState(0);
  const listUrl = contentListUrl(filters, activeTerm, listPage);
  const [list, setList] = useState<ContentListPageResult | null>(() => {
    const prefetched = initialJson<ContentListPageResult>(listUrl);
    return prefetched && Array.isArray(prefetched.items) ? listPageFrom(prefetched, listPage) : null;
  });
  const items = list?.items ?? [];
  const firstLoad = useRef(Boolean(list));

  useEffect(() => {
    if (firstLoad.current) {
      /** The admin server already answered this page in the HTML. */
      firstLoad.current = false;
      setCatalogBusy(false);
      return;
    }
    const controller = new AbortController();
    setCatalogBusy(true);
    void fetch(listUrl, { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error("Content list unavailable");
        const data = (await response.json()) as ContentListPageResult;
        if (!Array.isArray(data.items)) throw new Error("Invalid content list");
        if (controller.signal.aborted) return;
        setList(listPageFrom(data, listPage));
        setCatalogError(false);
        /** A page past the end (after trashing its last rows) comes back as the last page. */
        if (typeof data.page === "number" && data.page !== listPage) setPageState({ key: filterKey, page: data.page });
      })
      .catch(() => { if (!controller.signal.aborted) setCatalogError(true); })
      .finally(() => { if (!controller.signal.aborted) setCatalogBusy(false); });
    return () => controller.abort();
  }, [listUrl, listRound]);

  const goToPage = (page: number) => {
    setPageState({ key: filterKey, page });
    setSelected(new Set());
    document.getElementById(LIST_PANEL_ID)?.scrollIntoView?.({ block: "start", behavior: "smooth" });
  };

  useEffect(() => {
    fetch("/api/languages")
      .then((r) => r.json())
      .then((data: { languages?: Array<{ code: string; isDefault?: boolean }> }) => {
        if (Array.isArray(data.languages)) setLanguages(data.languages);
      })
      .catch(() => {});
    fetch("/api/settings")
      .then((r) => r.json())
      .then((data: { home_page_id?: string | null; blog_page_id?: string | null }) => {
        setHomePageId(typeof data.home_page_id === "string" ? data.home_page_id : null);
        setBlogPageId(typeof data.blog_page_id === "string" ? data.blog_page_id : null);
      })
      .catch(() => {});
    fetch("/api/content-types")
      .then((r) => r.json())
      .then((data: { types?: ContentTypeSummary[] }) => {
        if (Array.isArray(data.types)) setTypes(data.types);
      })
      .catch(() => {});
  }, []);

  const [query, setQuery] = useState("");
  const [searchItems, setSearchItems] = useState<ContentItem[]>([]);
  const [searchPage, setSearchPage] = useState(1);
  const [searchTotal, setSearchTotal] = useState(0);
  const [searchBusy, setSearchBusy] = useState(false);
  const [searchError, setSearchError] = useState("");
  useEffect(() => { setSearchPage(1); }, [query, filters.type, filters.locale, filters.status]);
  /** A different list means a different selection. */
  useEffect(() => {
    setSelected(new Set());
    setBulkOutcome(null);
  }, [query, searchParams]);
  useEffect(() => {
    if (!query.trim()) { setSearchItems([]); setSearchBusy(false); setSearchError(""); return; }
    const controller = new AbortController();
    setSearchBusy(true); setSearchError(""); setSearchItems([]);
    const timer = setTimeout(() => {
      const params = new URLSearchParams({ q: query, page: String(searchPage), limit: "20" });
      if (filters.locale !== "all") params.set("locale", filters.locale);
      if (filters.type !== "all") params.set("type", filters.type);
      if (filters.status !== "all") params.set("status", filters.status);
      void fetch(`/api/search?${params}`, { signal: controller.signal }).then(async response => {
        if (!response.ok) throw new Error();
        const result = await response.json();
        if (!controller.signal.aborted) { setSearchItems(result.items); setSearchTotal(result.total); }
      }).catch(() => { if (!controller.signal.aborted) setSearchError(t("search.error")); })
        .finally(() => { if (!controller.signal.aborted) setSearchBusy(false); });
    }, 250);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [query, filters.type, filters.locale, filters.status, searchPage, t]);

  /**
   * Translations are managed from the editor, so "All languages" lists each
   * translation group once (the server picks the default-language entry). A
   * specific language still shows every entry in that language.
   */
  const translationsOf = (item: ContentItem) => item.translations ?? [{ id: item.id, locale: item.locale }];
  const filtered = query.trim() ? searchItems : items;
  const statusCounts = list?.statusCounts ?? NO_COUNTS;
  const isFiltered = contentFiltersToParams(filters).toString() !== "";

  const typeLabel = (slug: string) => types.find((type) => type.slug === slug)?.label ?? slug;
  const activeType = filters.type !== "all" ? types.find((type) => type.slug === filters.type) : undefined;
  const createType = activeType ?? types.find((type) => type.slug === "post") ?? types[0];

  const visibleIds = filtered.map((item) => item.id).slice(0, BULK_LIMIT);
  const allSelected = visibleIds.length > 0 && visibleIds.every((id) => selected.has(id));
  const toggle = (id: string) =>
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else if (next.size < BULK_LIMIT) next.add(id);
      return next;
    });
  const selectedRows = filtered.filter((item) => selected.has(item.id));

  return (
    <div className="jf-page jf-content">
      <header className="jf-pagehead">
        <div className="jf-pagehead__text">
          <h1>{activeType ? activeType.settings?.pluralLabel || activeType.label : t("content.list.heading")}</h1>
          {!activeType && <p>{t("content.list.subtitle")}</p>}
        </div>
        <div className="jf-pagehead__actions">
          <button className="jf-btn jf-btn--ghost" aria-pressed={agenda} onClick={() => setAgenda((value) => !value)}>
            {t("scheduling.agenda")}
          </button>
          <Link to="/admin/trash" className="jf-btn jf-btn--ghost">
            <NavGlyph icon="trash" />
            {t("nav.trash")}
          </Link>
          {createType && (
            <Link to={`/admin/content/new?type=${encodeURIComponent(createType.slug)}`} className="jf-btn jf-btn--primary">
              {t("content.list.newItem", { label: createType.label.toLowerCase() })}
            </Link>
          )}
        </div>
      </header>

        <div className="jf-content__main">
          <Tabs
            label={t("content.list.colStatus")}
            value={filters.status}
            panelId={LIST_PANEL_ID}
            onChange={(status) => setFilters({ status })}
            items={CONTENT_STATUS_FILTERS.map((status) => ({ value: status, label: t(STATUS_FILTER_LABEL_KEYS[status]), count: statusCounts[status] }))}
          />

          <div className="jf-content__filters">
            <label className="jf-content__search">
              <span className="jf-sr-only">{t("search.query")}</span>
              <NavGlyph icon="search" className="jf-content__searchicon" />
              <input
                className="jf-input"
                type="search"
                value={query}
                maxLength={200}
                placeholder={t("search.query")}
                onChange={(e) => setQuery(e.target.value)}
              />
            </label>
            <FilterSelect
              label={t("content.list.filters.author")}
              value={filters.author}
              onChange={(author) => setFilters({ author })}
              options={[
                { value: "all", label: t("content.list.filters.anyone") },
                { value: "me", label: t("content.list.filters.me") },
              ]}
            />
            {languages.length > 1 && (
              <FilterSelect
                label={t("content.list.colLanguage")}
                value={filters.locale}
                onChange={(locale) => setFilters({ locale })}
                options={[{ value: "all", label: t("content.list.allLanguages") }, ...languages.map((language) => ({ value: language.code, label: language.code }))]}
              />
            )}
            {listTaxonomies.map((taxonomy) => (
              <FilterSelect
                key={taxonomy.slug}
                label={taxonomy.name}
                value={taxonomy.terms.some((term) => term.id === activeTerm) ? activeTerm : ""}
                onChange={(term) => setFilters({ term })}
                options={[
                  { value: "", label: t("content.list.filters.anyTerm") },
                  ...taxonomy.terms.map((term) => ({ value: term.id, label: `${term.name} (${term.count})` })),
                ]}
              />
            ))}
            <FilterSelect
              label={t("content.list.filters.updated")}
              value={filters.updated}
              onChange={(updated) => setFilters({ updated })}
              options={[
                { value: "any", label: t("content.list.filters.anyTime") },
                { value: "7d", label: t("content.list.filters.last7") },
                { value: "30d", label: t("content.list.filters.last30") },
              ]}
            />
            {isFiltered && (
              <button type="button" className="jf-btn jf-btn--quiet jf-btn--sm" onClick={() => setSearchParams(contentFiltersToParams({ ...DEFAULT_CONTENT_FILTERS, type: filters.type }), { replace: true })}>
                {t("content.list.filters.reset")}
              </button>
            )}
          </div>

          <SavedViews filters={filters} isFiltered={isFiltered} />

          {!query.trim() && catalogBusy && !list && <p className="jf-meta" role="status">{t("search.loading")}</p>}
          {!query.trim() && catalogError && <div className="jf-alert jf-alert--error" role="alert">{t("search.error")}</div>}
          {searchBusy && (
            <p className="jf-meta" role="status">
              {t("search.loading")}
            </p>
          )}
          {searchError && (
            <div className="jf-alert jf-alert--error" role="alert">
              {searchError}
            </div>
          )}

          {selectedRows.length > 0 && (
            <ContentBulkActions
              selected={selectedRows}
              taxonomies={listTaxonomies}
              onClear={() => setSelected(new Set())}
              onDone={(outcome) => {
                setBulkOutcome(outcome);
                setSelected(new Set(outcome.failed.map((failure) => failure.id)));
                /** Stay on this page; term counts and the entries a term filter shows may have changed. */
                setListRound((value) => value + 1);
                reloadTaxonomies();
              }}
            />
          )}
          {bulkOutcome && <BulkNotice outcome={bulkOutcome} />}

          {agenda || filters.status === "scheduled" ? <ContentAgenda type={filters.type} locale={null} /> : <div className="jf-card" id={LIST_PANEL_ID}>
            {query.trim() && (searchBusy || searchError) ? null : filtered.length === 0 ? (
              <div className="jf-empty">
                <NavGlyph icon="file" className="jf-empty__icon" />
                <span className="jf-empty__title">
                  {query.trim() ? t("search.empty") : t("content.list.emptyTitle")}
                </span>
                <p>
                  {!query.trim() && !isFiltered && statusCounts.all === 0
                    ? t("content.list.emptyCreateFirst")
                    : t("content.list.emptyNoMatches")}
                </p>
              </div>
            ) : (
              <div className="jf-tablewrap">
                <table className="jf-table jf-table--cards">
                  <thead>
                    <tr>
                      <th className="jf-td--check">
                        <input
                          type="checkbox"
                          aria-label={t("content.list.bulk.selectAll")}
                          checked={allSelected}
                          onChange={() => setSelected(allSelected ? new Set() : new Set(visibleIds))}
                        />
                      </th>
                      <th>{t("content.list.colTitle")}</th>
                      <th>{t("content.list.colStatus")}</th>
                      {filters.type === "all" && <th>{t("content.list.colType")}</th>}
                      <th>{t("content.list.colAuthor")}</th>
                      <th>{t("content.list.colLanguage")}</th>
                      <th>{t("content.list.colUpdated")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filtered.map((item) => (
                      <tr key={item.id} aria-selected={selected.has(item.id)}>
                        <td className="jf-td--check">
                          <input
                            type="checkbox"
                            aria-label={t("content.list.bulk.selectRow", { title: item.title || item.slug })}
                            checked={selected.has(item.id)}
                            onChange={() => toggle(item.id)}
                          />
                        </td>
                        <td className="jf-td--strong jf-td--title">
                          <Link to={`/admin/content/${item.id}`}>{item.title || t("palette.untitled")}</Link>
                          {translationsOf(item).some((entry) => entry.id === homePageId) ? (
                            <Badge tone="published">{t("content.list.homeBadge")}</Badge>
                          ) : null}
                          {translationsOf(item).some((entry) => entry.id === blogPageId) ? (
                            <Badge tone="published">{t("content.list.blogBadge")}</Badge>
                          ) : null}
                          <span className="jf-td--slug">/{item.slug}</span>
                        </td>
                        <td data-label={t("content.list.colStatus")}>
                          <StatusBadge status={item.status} hasWorkingRevision={item.hasWorkingRevision} />
                          {(item.publishOn || item.unpublishOn) && <Badge tone="info">{t("scheduling.title")}</Badge>}
                        </td>
                        {filters.type === "all" && <td data-label={t("content.list.colType")}>{typeLabel(item.type)}</td>}
                        <td className="jf-td--muted" data-label={t("content.list.colAuthor")}>
                          {item.authorId && item.authorId === session?.id ? t("content.list.authorYou") : item.authorName || "—"}
                        </td>
                        <td className="jf-td--mono" data-label={t("content.list.colLanguage")}>
                          {item.locale ?? "—"}
                          {filters.locale === "all" && !query.trim()
                            ? translationsOf(item)
                                .filter((entry) => entry.id !== item.id)
                                .map((entry) => (
                                  <span key={entry.id} className="jf-td--muted">
                                    {" "}+{entry.locale}
                                  </span>
                                ))
                            : null}
                        </td>
                        <td className="jf-td--muted" data-label={t("content.list.colUpdated")}>
                          <time dateTime={item.updatedAt} title={new Date(item.updatedAt).toLocaleString()}>
                            {relativeTime(item.updatedAt, uiLocale)}
                          </time>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>}
          {query.trim() ? (
            !searchBusy && !searchError && (
              <>
                <Pagination
                  page={searchPage}
                  pageSize={SEARCH_PAGE_SIZE}
                  total={Math.min(Number(searchTotal) || 0, SEARCH_PAGE_SIZE * SEARCH_MAX_PAGES)}
                  onPage={(page) => {
                    setSearchPage(page);
                    setSelected(new Set());
                    document.getElementById(LIST_PANEL_ID)?.scrollIntoView?.({ block: "start", behavior: "smooth" });
                  }}
                  label={t("search.pagination")}
                />
                {searchTotal > SEARCH_PAGE_SIZE * SEARCH_MAX_PAGES && (
                  <p className="jf-meta">{t("content.list.searchCapped", { count: (SEARCH_PAGE_SIZE * SEARCH_MAX_PAGES).toLocaleString(uiLocale) })}</p>
                )}
              </>
            )
          ) : (
            !agenda && filters.status !== "scheduled" && list && (
              <Pagination
                page={list.page}
                pageSize={list.pageSize}
                total={list.total}
                onPage={goToPage}
                disabled={catalogBusy}
              />
            )
          )}
        </div>
    </div>
  );
}

const STATUS_TONE: Record<string, BadgeTone> = { published: "published", archived: "archived", scheduled: "info", draft: "neutral" };

function StatusBadge({ status, hasWorkingRevision }: { status: string; hasWorkingRevision?: boolean }) {
  const { t } = useT();
  if (status === "published" && hasWorkingRevision) {
    return <Badge tone="info">{t("content.list.publishedDraftBadge")}</Badge>;
  }
  const key = `content.list.badge.${status}`;
  const label = t(key);
  return <Badge tone={STATUS_TONE[status] ?? "neutral"}>{label === key ? status : label}</Badge>;
}
