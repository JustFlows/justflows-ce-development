// SPDX-License-Identifier: MIT
/** Search backends receive public text only; no fields, revisions, or credentials. */
export interface SearchDocument {
  id: string;
  siteId: string;
  locale: string;
  type: string;
  title: string;
  slug: string;
  summary: string;
  body: string;
}
/** One result a plugin adds to public site search (`search.results`, SDK 1.12.0). Plain text only. */
export interface SearchResultItem {
  /** At most 200 characters. */
  title: string;
  /** A path on the same site, such as `/p/acme-phone/42`. Anything else drops the item. */
  url: string;
  /** One line under the title, at most 300 characters. */
  summary?: string;
  /** A short note, such as a price or a type, at most 120 characters. */
  meta?: string;
}

/**
 * A plugin's own results, shown as one group with its label above the page results on the first
 * page of public site search. The host keeps at most 5 groups and 10 items a group.
 */
export interface SearchResultGroup {
  /** Stable id, such as `marketplace.products`: lower-case letters, digits, dots, dashes. */
  id: string;
  /** Heading, at most 60 characters. */
  label: string;
  items: SearchResultItem[];
  /** A same-site path with every result, such as `/products?q=phone`. */
  moreUrl?: string;
}

/** What a `search.results` listener gets: the visitor's words, language and how many items to add. */
export interface SearchResultsQuery {
  siteId: string;
  q: string;
  locale: string;
  limit: number;
}

/** Optional external candidate engine. The host always rechecks live visibility. */
export interface SearchBackend {
  id: string;
  typoTolerance?: boolean;
  search(query: { siteId: string; q: string; locale: string; limit: number }): Promise<string[]>;
  upsert(document: SearchDocument): Promise<void>;
  remove(id: string, siteId: string): Promise<void>;
}
