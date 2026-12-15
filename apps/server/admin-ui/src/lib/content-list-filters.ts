// SPDX-License-Identifier: MIT

/** What the content list is narrowed to. Every field is kept in the URL so a view can be linked and saved. */
export interface ContentFilters {
  /** Content type slug, or `all`. */
  type: string;
  status: ContentStatusFilter;
  /** Language code, or `all`. */
  locale: string;
  author: "all" | "me";
  updated: "any" | "7d" | "30d";
  /** A category or tag (term id) entries must carry, or "" for any. */
  term: string;
}

export const CONTENT_STATUS_FILTERS = ["all", "published", "draft", "scheduled"] as const;
export type ContentStatusFilter = (typeof CONTENT_STATUS_FILTERS)[number];

export const DEFAULT_CONTENT_FILTERS: ContentFilters = { type: "all", status: "all", locale: "all", author: "all", updated: "any", term: "" };

/** A term id as the address bar may carry it; matches what `GET /api/content?term=` accepts. */
const TERM_ID = /^[A-Za-z0-9-]{1,64}$/;

const SLUG = /^[A-Za-z0-9_.:-]{1,60}$/;

function pick<T extends string>(value: string | null, allowed: readonly T[], fallback: T): T {
  return value !== null && (allowed as readonly string[]).includes(value) ? (value as T) : fallback;
}

/** Filters from the address bar; anything unknown falls back to "no filter". */
export function readContentFilters(params: URLSearchParams): ContentFilters {
  const type = params.get("type");
  const locale = params.get("locale");
  const term = params.get("term");
  return {
    type: type && SLUG.test(type) ? type : "all",
    status: pick(params.get("status"), CONTENT_STATUS_FILTERS, "all"),
    locale: locale && SLUG.test(locale) ? locale : "all",
    author: pick(params.get("author"), ["all", "me"] as const, "all"),
    updated: pick(params.get("updated"), ["any", "7d", "30d"] as const, "any"),
    term: term && TERM_ID.test(term) ? term : "",
  };
}

/** Address-bar form of the filters, leaving out every field that is at its default. */
export function contentFiltersToParams(filters: Partial<ContentFilters>): URLSearchParams {
  const params = new URLSearchParams();
  for (const key of Object.keys(DEFAULT_CONTENT_FILTERS) as Array<keyof ContentFilters>) {
    const value = filters[key];
    if (value !== undefined && value !== DEFAULT_CONTENT_FILTERS[key]) params.set(key, value);
  }
  return params;
}
