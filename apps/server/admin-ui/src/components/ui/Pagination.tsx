// SPDX-License-Identifier: MIT
import { useT } from "../../i18n/I18nProvider";
import { pageCount, pageItems } from "../../lib/pagination";

/**
 * Numbered pages under a list, with the total: "1–50 of 1,234", Previous,
 * the page numbers (first, last, and those around the current page), and
 * Next. The one pagination control for admin lists; plugin screens get the
 * same control from `@justflows/admin-bridge` (`pagination`).
 *
 * `page` counts from 1. Nothing renders for an empty list; with one page only
 * the total shows.
 */
export function Pagination({
  page,
  pageSize,
  total,
  onPage,
  label,
  disabled = false,
}: {
  page: number;
  pageSize: number;
  total: number;
  onPage: (page: number) => void;
  /** Names the navigation for screen readers, such as "Contacts pages". Defaults to "Pages". */
  label?: string;
  /** While a page loads. */
  disabled?: boolean;
}) {
  const { t, locale } = useT();
  if (total <= 0) return null;
  const pages = pageCount(total, pageSize);
  const current = Math.min(Math.max(1, page), pages);
  const number = (value: number) => value.toLocaleString(locale);
  const from = (current - 1) * pageSize + 1;
  const to = Math.min(current * pageSize, total);
  return (
    <nav className="jf-pagination" aria-label={label ?? t("pagination.label")}>
      <span className="jf-pagination__total" role="status" aria-live="polite">
        {t("pagination.range", { from: number(from), to: number(to), total: number(total) })}
      </span>
      {pages > 1 && (
        <span className="jf-pagination__pages">
          <button
            type="button"
            className="jf-pagination__step"
            disabled={disabled || current === 1}
            onClick={() => onPage(current - 1)}
          >
            <span aria-hidden="true">‹ </span>
            {t("pagination.previous")}
          </button>
          {pageItems(current, pages).map((item, index) =>
            item === null ? (
              <span key={`gap-${index}`} className="jf-pagination__gap" aria-hidden="true">
                …
              </span>
            ) : (
              <button
                key={item}
                type="button"
                className="jf-pagination__page"
                aria-current={item === current ? "page" : undefined}
                aria-label={t("pagination.page", { page: number(item) })}
                disabled={disabled && item !== current}
                onClick={() => item !== current && onPage(item)}
              >
                {number(item)}
              </button>
            ),
          )}
          <button
            type="button"
            className="jf-pagination__step"
            disabled={disabled || current === pages}
            onClick={() => onPage(current + 1)}
          >
            {t("pagination.next")}
            <span aria-hidden="true"> ›</span>
          </button>
        </span>
      )}
    </nav>
  );
}
