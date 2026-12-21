// SPDX-License-Identifier: MIT
import { esc, safeHref } from "@justflows/blocks";
import type { SearchQuery } from "@justflows/content";
import type { searchContent } from "./search-db.js";

export function renderSearchPage(
  query: SearchQuery,
  result: Awaited<ReturnType<typeof searchContent>>,
  action: string,
  t: (key: string) => string,
): string {
  const highlight = (parts: Array<{ text: string; match: boolean }>) =>
    parts.map((p) => (p.match ? `<mark>${esc(p.text)}</mark>` : esc(p.text))).join("");
  const input = (name: "type" | "taxonomy" | "term" | "after" | "before", type = "text") =>
    `<label>${esc(t(`search.${name}`))} <input name="${name}" type="${type}" value="${esc(query[name] ?? "")}" maxlength="255"></label>`;
  const pageLink = (page: number, label: string) => {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries({ ...query, page }))
      if (value !== undefined && value !== "") params.set(key, String(value));
    return `<a href="${esc(`${action}?${params}`)}">${esc(label)}</a>`;
  };
  /** Plugins' own results (`search.results`), each group under its heading, above the pages. */
  const groupItems = result.groups.reduce((sum, group) => sum + group.items.length, 0);
  const groups = result.groups
    .map(
      (group) =>
        `<section class="jf-search-group" data-group="${esc(group.id)}"><h2>${esc(group.label)}</h2><ol class="jf-search-results">${group.items
          .map(
            (item) =>
              `<li><article><h3><a href="${safeHref(item.url)}">${esc(item.title)}</a></h3>${item.summary ? `<p>${esc(item.summary)}</p>` : ""}${item.meta ? `<small>${esc(item.meta)}</small>` : ""}</article></li>`,
          )
          .join("")}</ol>${group.moreUrl ? `<p class="jf-search-more"><a href="${safeHref(group.moreUrl)}">${esc(t("search.more"))}</a></p>` : ""}</section>`,
    )
    .join("");
  return `<section class="jf-search-page"><h1>${esc(t("search.title"))}</h1>
    <form class="jf-search" role="search" action="${esc(action)}" method="get">
      <label>${esc(t("search.query"))} <input type="search" name="q" maxlength="200" value="${esc(query.q)}" required></label>
      <details><summary>${esc(t("search.filters"))}</summary>${input("type")}${input("taxonomy")}${input("term")}${input("after", "date")}${input("before", "date")}</details>
      <input type="hidden" name="limit" value="${query.limit}"><button type="submit">${esc(t("search.submit"))}</button>
    </form>
    ${!query.q ? `<p>${esc(t("search.prompt"))}</p>` : `<p role="status">${result.total + groupItems} ${esc(t("search.results"))}</p>`}
    ${groups}
    ${query.q && !result.items.length && !groupItems ? `<p>${esc(t("search.empty"))}</p>` : ""}
    <ol class="jf-search-results" start="${(query.page - 1) * query.limit + 1}">${result.items.map((item) => `<li><article><h2><a href="${safeHref(item.url)}">${highlight(item.highlights.title)}</a></h2><p>${highlight(item.highlights.excerpt)}</p><small>${esc(item.type)}</small></article></li>`).join("")}</ol>
    <nav class="jf-search-pagination" aria-label="${esc(t("search.pagination"))}">${query.page > 1 ? pageLink(query.page - 1, t("search.previous")) : ""} ${result.hasMore && query.page < 100 ? pageLink(query.page + 1, t("search.next")) : ""}</nav>
  </section>`;
}
