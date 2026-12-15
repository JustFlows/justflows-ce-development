// SPDX-License-Identifier: MIT

/**
 * The page buttons of a numbered list: always the first and last page, the
 * current page with `around` pages on each side, and `null` for a gap shown
 * as "…". A gap of exactly one page shows that page instead, so the row never
 * hides a single number behind "…".
 *
 *   pageItems(1, 3)   → [1, 2, 3]
 *   pageItems(6, 20)  → [1, null, 5, 6, 7, null, 20]
 *
 * The same rules live in `@justflows/admin-bridge` (`pageItems`), so plugin
 * lists number their pages the same way.
 */
export function pageItems(page: number, pages: number, around = 1): Array<number | null> {
  const last = Math.max(1, Math.trunc(pages) || 1);
  const current = Math.min(Math.max(1, Math.trunc(page) || 1), last);
  const shown = new Set<number>([1, last]);
  for (let n = current - around; n <= current + around; n += 1) if (n >= 1 && n <= last) shown.add(n);
  const sorted = [...shown].sort((a, b) => a - b);
  const items: Array<number | null> = [];
  sorted.forEach((n, index) => {
    const before = sorted[index - 1];
    if (before !== undefined && n - before === 2) items.push(before + 1);
    else if (before !== undefined && n - before > 2) items.push(null);
    items.push(n);
  });
  return items;
}

/** How many pages `total` rows fill, at least one. */
export function pageCount(total: number, pageSize: number): number {
  return Math.max(1, Math.ceil(Math.max(0, total) / Math.max(1, pageSize)));
}
