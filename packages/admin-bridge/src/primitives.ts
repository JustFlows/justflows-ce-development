// SPDX-License-Identifier: MIT
import { icon as lineIcon, type AdminIconName } from "./icons.js";

/**
 * The admin's own primitives for plugin admin apps: buttons, fields, pills,
 * tables, cards and toasts, with the same class names and look as the admin
 * (`jf-btn`, `jf-field`, `jf-badge`, `jf-table`, `jf-card`). Plain DOM, no
 * framework. Their styles load only when an app calls `applyAdminStyles()`,
 * so an existing app that styles these class names itself is left alone.
 * The collapsible section (Disclosure) is `accordionSection`.
 */

const PRIMITIVES_STYLE_ID = "jf-admin-bridge-primitives";

/**
 * The dark token values, shared by the explicit Dark choice and by "System"
 * when the operating system is dark.
 */
const DARK_TOKENS = `
  --jf-bg: #0d0f13; --jf-surface: #15181e; --jf-surface-2: #1a1e25; --jf-surface-3: #20242c;
  --jf-border: #262b34; --jf-border-strong: #353c48; --jf-control-border: #6a7180;
  --jf-text: #e8eaf0; --jf-text-2: #a7aebc; --jf-text-3: #8a91a0;
  --jf-accent: #8e90fa; --jf-accent-hover: #a9abfc; --jf-accent-soft: #1f2142; --jf-accent-contrast: #0d0f13;
  --jf-success: #4cc785; --jf-success-soft: #12291d; --jf-warning: #e6a74a; --jf-warning-soft: #2d2210;
  --jf-danger: #f07a74; --jf-danger-soft: #301615; --jf-danger-border: #5a2422;
  --jf-shadow-sm: 0 1px 2px rgba(0, 0, 0, 0.4);
  --jf-shadow: 0 1px 2px rgba(0, 0, 0, 0.4), 0 8px 24px -12px rgba(0, 0, 0, 0.7);
  --jf-ring: 0 0 0 3px color-mix(in srgb, var(--jf-accent) 30%, transparent);
  color-scheme: dark;
`;

/**
 * Light defaults, and dark under `data-jf-theme="dark"` or, with no choice
 * set, when the system is dark (as the admin itself does), for an app opened
 * outside the admin. Inside it, `syncHostDesign` copies the admin's live
 * values and colour scheme onto the root element, which win over these.
 */
const TOKENS_CSS = `
:where(:root) {
  --jf-bg: #f5f6f8; --jf-surface: #ffffff; --jf-surface-2: #f8f9fb; --jf-surface-3: #eff1f5;
  --jf-border: #e3e6ec; --jf-border-strong: #cdd2dc; --jf-control-border: #838a97;
  --jf-text: #14161c; --jf-text-2: #4f5665; --jf-text-3: #646b7a;
  --jf-accent: #4f46e5; --jf-accent-hover: #4338ca; --jf-accent-soft: #eef0ff; --jf-accent-contrast: #ffffff;
  --jf-success: #157a45; --jf-success-soft: #e2f5ea; --jf-warning: #a15c07; --jf-warning-soft: #fdf1dc;
  --jf-danger: #c62a2a; --jf-danger-soft: #fdeceb; --jf-danger-border: #f7c6c3;
  --jf-radius-sm: 8px; --jf-radius: 12px; --jf-radius-lg: 16px;
  --jf-shadow-sm: 0 1px 2px rgba(20, 22, 28, 0.05);
  --jf-shadow: 0 1px 2px rgba(20, 22, 28, 0.05), 0 8px 24px -12px rgba(20, 22, 28, 0.16);
  --jf-ring: 0 0 0 3px color-mix(in srgb, var(--jf-accent) 22%, transparent);
  --jf-font: ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  --jf-font-mono: ui-monospace, SFMono-Regular, Menlo, monospace;
  color-scheme: light;
}
@media (prefers-color-scheme: dark) {
  :where(:root:not([data-jf-theme="light"])) {${DARK_TOKENS}}
}
:where(:root[data-jf-theme="dark"]) {${DARK_TOKENS}}
`;

/**
 * The pagination control's rules, also loaded on their own by `pagination()`
 * so an app that keeps its own stylesheet can use it. Copied from the
 * admin's stylesheet; keep in step.
 */
const PAGINATION_CSS = `
.jf-pagination { display: flex; align-items: center; justify-content: space-between; gap: 0.75rem; flex-wrap: wrap; padding: 0.75rem 0; font-size: 0.83rem; color: var(--jf-text-2); }
.jf-pagination__total { color: var(--jf-text-3); font-variant-numeric: tabular-nums; }
.jf-pagination__pages { display: inline-flex; align-items: center; gap: 0.25rem; flex-wrap: wrap; }
.jf-pagination__page, .jf-pagination__step { min-width: 2.1rem; height: 2.1rem; padding: 0 0.6rem; border: 1px solid var(--jf-border); border-radius: var(--jf-radius-sm); background: var(--jf-surface); color: var(--jf-text-2); font: inherit; font-size: 0.83rem; font-weight: 600; font-variant-numeric: tabular-nums; cursor: pointer; }
.jf-pagination__page:hover:not(:disabled):not([aria-current]), .jf-pagination__step:hover:not(:disabled) { background: var(--jf-surface-3, var(--jf-surface-2)); color: var(--jf-text); border-color: var(--jf-border-strong); }
.jf-pagination__page:focus-visible, .jf-pagination__step:focus-visible { outline: none; box-shadow: var(--jf-ring, 0 0 0 2px var(--jf-accent)); }
.jf-pagination__page[aria-current="page"] { background: var(--jf-accent); border-color: var(--jf-accent); color: var(--jf-accent-contrast); cursor: default; }
.jf-pagination__page:disabled, .jf-pagination__step:disabled { opacity: 0.5; cursor: not-allowed; }
.jf-pagination__gap { min-width: 1.5rem; text-align: center; color: var(--jf-text-3); }
@media (max-width: 560px) { .jf-pagination { justify-content: center; } .jf-pagination__step { padding: 0 0.5rem; } }
`;
const PAGINATION_STYLE_ID = "jf-admin-bridge-pagination";

/** Copied from the admin's own stylesheet (apps/server/admin-ui/src/styles/admin.css); keep in step. */
const PRIMITIVES_CSS = `
.jf-icon { display: block; flex-shrink: 0; }
.jf-btn { display: inline-flex; align-items: center; justify-content: center; gap: 0.4rem; padding: 0.5rem 0.9rem; border-radius: var(--jf-radius-sm); border: 1px solid transparent; background: var(--jf-surface); color: var(--jf-text); font: inherit; font-size: 0.83rem; font-weight: 600; line-height: 1.35; cursor: pointer; white-space: nowrap; text-decoration: none; transition: background 0.15s ease, border-color 0.15s ease, color 0.15s ease, box-shadow 0.15s ease; }
.jf-btn:focus-visible { outline: none; box-shadow: 0 0 0 2px var(--jf-accent); }
.jf-btn:disabled { opacity: 0.55; cursor: not-allowed; }
.jf-btn--primary { background: var(--jf-accent); color: var(--jf-accent-contrast); box-shadow: var(--jf-shadow-sm); }
.jf-btn--primary:hover:not(:disabled) { background: var(--jf-accent-hover); }
.jf-btn--ghost { background: var(--jf-surface); border-color: var(--jf-border); color: var(--jf-text-2); box-shadow: var(--jf-shadow-sm); }
.jf-btn--ghost:hover:not(:disabled) { background: var(--jf-surface-3); color: var(--jf-text); border-color: var(--jf-border-strong); }
.jf-btn--quiet { background: transparent; color: var(--jf-text-2); padding-inline: 0.6rem; }
.jf-btn--quiet:hover:not(:disabled) { background: var(--jf-surface-3); color: var(--jf-text); }
.jf-btn--danger { background: transparent; border-color: var(--jf-danger-border); color: var(--jf-danger); }
.jf-btn--danger:hover:not(:disabled) { background: var(--jf-danger-soft); }
.jf-btn--sm { padding: 0.3rem 0.55rem; font-size: 0.75rem; }
.jf-field { display: flex; flex-direction: column; gap: 0.375rem; min-width: 0; }
.jf-field__label { font-size: 0.78rem; font-weight: 600; color: var(--jf-text-2); }
.jf-field__hint { font-size: 0.72rem; color: var(--jf-text-3); }
.jf-input { width: 100%; box-sizing: border-box; padding: 0.55rem 0.75rem; background: var(--jf-surface); border: 1px solid var(--jf-control-border); border-radius: var(--jf-radius-sm); font: inherit; font-size: 0.875rem; color: var(--jf-text); }
.jf-input::placeholder { color: var(--jf-text-3); }
.jf-input:focus { outline: none; border-color: var(--jf-accent); box-shadow: var(--jf-ring); }
.jf-input:disabled { background: var(--jf-surface-3); cursor: not-allowed; opacity: 0.7; }
.jf-badge { display: inline-flex; align-items: center; gap: 0.35rem; padding: 0.15rem 0.55rem; border-radius: 999px; font-size: 0.68rem; font-weight: 700; letter-spacing: 0.04em; text-transform: uppercase; background: var(--jf-surface-3); color: var(--jf-text-2); }
.jf-badge::before { content: ""; width: 6px; height: 6px; border-radius: 50%; background: currentColor; }
.jf-badge--ok { background: var(--jf-success-soft); color: var(--jf-success); }
.jf-badge--warn { background: var(--jf-warning-soft); color: var(--jf-warning); }
.jf-badge--error { background: var(--jf-danger-soft); color: var(--jf-danger); }
.jf-badge--info { background: var(--jf-accent-soft); color: var(--jf-accent); }
.jf-card { background: var(--jf-surface); border: 1px solid var(--jf-border); border-radius: var(--jf-radius); box-shadow: var(--jf-shadow-sm); overflow: hidden; }
.jf-card__head { display: flex; align-items: center; gap: 0.75rem; flex-wrap: wrap; padding: 0.875rem 1.25rem; border-bottom: 1px solid var(--jf-border); background: var(--jf-surface-2); }
.jf-card__title { margin: 0; font-size: 0.8125rem; font-weight: 650; letter-spacing: 0.02em; text-transform: uppercase; color: var(--jf-text-2); }
.jf-card__head > :last-child:not(:first-child) { margin-inline-start: auto; }
.jf-card__body { padding: 1.25rem; }
.jf-tablewrap { width: 100%; overflow-x: auto; }
.jf-table { width: 100%; border-collapse: collapse; font-size: 0.875rem; }
.jf-table th { text-align: start; padding: 0.7rem 1rem; background: var(--jf-surface-2); border-bottom: 1px solid var(--jf-border); font-size: 0.7rem; font-weight: 650; letter-spacing: 0.05em; text-transform: uppercase; color: var(--jf-text-3); white-space: nowrap; }
.jf-table td { padding: 0.75rem 1rem; border-bottom: 1px solid var(--jf-border); color: var(--jf-text-2); vertical-align: middle; }
.jf-table tbody tr:last-child td { border-bottom: 0; }
.jf-table tbody tr:hover td { background: var(--jf-surface-2); }
.jf-table__empty { padding: 1.25rem 1rem; color: var(--jf-text-3); text-align: center; }
@media (max-width: 720px) {
  .jf-table--cards thead { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
  .jf-table--cards, .jf-table--cards tbody, .jf-table--cards tr, .jf-table--cards td { display: block; width: 100%; box-sizing: border-box; }
  .jf-table--cards tr { padding: 0.75rem 0.85rem; border-bottom: 1px solid var(--jf-border); }
  .jf-table--cards tbody tr:last-child { border-bottom: 0; }
  .jf-table--cards td, .jf-table--cards tbody tr:hover td { padding: 0.1rem 0; border: 0; background: none; }
  .jf-table--cards td[data-label]::before { content: attr(data-label) ": "; color: var(--jf-text-3); font-size: 0.78rem; }
  .jf-table--cards td:first-child { font-weight: 600; color: var(--jf-text); }
}
.jf-toasts { position: fixed; inset-block-end: 1rem; inset-inline-end: 1rem; display: grid; gap: 0.5rem; z-index: 1000; max-width: min(24rem, calc(100vw - 2rem)); }
.jf-toast { padding: 0.65rem 0.9rem; border-radius: var(--jf-radius-sm); border: 1px solid var(--jf-border); background: var(--jf-surface); color: var(--jf-text); box-shadow: var(--jf-shadow); font-size: 0.85rem; }
.jf-toast--ok { border-color: color-mix(in srgb, var(--jf-success) 40%, var(--jf-border)); }
.jf-toast--error { border-color: var(--jf-danger-border); color: var(--jf-danger); }
`;

/**
 * Load the admin's primitive styles and token defaults into this document,
 * once. Call it at start-up; pair it with `syncHostDesign(context.theme)` so
 * the app follows the admin's light or dark choice.
 */
export function applyAdminStyles(): void {
  if (document.getElementById(PRIMITIVES_STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = PRIMITIVES_STYLE_ID;
  style.textContent = TOKENS_CSS + PRIMITIVES_CSS + PAGINATION_CSS;
  document.head.prepend(style);
}

/** How a button looks: the one main action (`primary`), a normal one (`ghost`, default), a light one (`quiet`), or a destructive one (`danger`). */
export type ButtonVariant = "primary" | "ghost" | "quiet" | "danger";

/** A button like the admin's. `icon` names an admin line icon shown before the label. */
export function button(options: {
  label: string;
  variant?: ButtonVariant;
  size?: "sm";
  icon?: AdminIconName;
  type?: "button" | "submit";
  disabled?: boolean;
  onClick?: (event: MouseEvent) => void;
}): HTMLButtonElement {
  const element = document.createElement("button");
  element.type = options.type ?? "button";
  element.className = ["jf-btn", `jf-btn--${options.variant ?? "ghost"}`, options.size ? `jf-btn--${options.size}` : ""].filter(Boolean).join(" ");
  if (options.icon) element.append(lineIcon(options.icon, 16));
  element.append(document.createTextNode(options.label));
  if (options.disabled) element.disabled = true;
  if (options.onClick) element.addEventListener("click", options.onClick);
  return element;
}

let fieldCount = 0;

/**
 * A labelled field like the admin's: the label, the control, and an optional
 * hint linked to it for screen readers. `control` is an input, select or
 * textarea; it gets the `jf-input` look and an id when it has none.
 */
export function field(options: { label: string; control: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement; hint?: string }): HTMLElement {
  const wrapper = document.createElement("div");
  wrapper.className = "jf-field";
  const control = options.control;
  if (!control.id) control.id = `jf-field-${String((fieldCount += 1))}`;
  if (!(control instanceof HTMLInputElement && (control.type === "checkbox" || control.type === "radio"))) control.classList.add("jf-input");
  const label = document.createElement("label");
  label.className = "jf-field__label";
  label.htmlFor = control.id;
  label.textContent = options.label;
  wrapper.append(label, control);
  if (options.hint) {
    const hint = document.createElement("span");
    hint.className = "jf-field__hint";
    hint.id = `${control.id}-hint`;
    hint.textContent = options.hint;
    control.setAttribute("aria-describedby", hint.id);
    wrapper.append(hint);
  }
  return wrapper;
}

/** A status pill like the admin's: `ok`, `warn`, `error`, `info`, or `neutral` (default). */
export function pill(text: string, tone: "neutral" | "ok" | "warn" | "error" | "info" = "neutral"): HTMLElement {
  const element = document.createElement("span");
  element.className = tone === "neutral" ? "jf-badge" : `jf-badge jf-badge--${tone}`;
  element.textContent = text;
  return element;
}

/** A titled card like the admin's. Returns the card and the body to fill. */
export function card(title: string, actions: Node[] = []): { card: HTMLElement; body: HTMLElement } {
  const section = document.createElement("section");
  section.className = "jf-card";
  const head = document.createElement("div");
  head.className = "jf-card__head";
  const heading = document.createElement("h2");
  heading.className = "jf-card__title";
  heading.textContent = title;
  head.append(heading, ...actions);
  const body = document.createElement("div");
  body.className = "jf-card__body";
  section.append(head, body);
  return { card: section, body };
}

/** A table like the admin's. Cells take text or nodes; `empty` shows when there are no rows. */
export function table(options: { columns: string[]; rows: (string | Node)[][]; empty?: string; cards?: boolean }): HTMLElement {
  const wrap = document.createElement("div");
  wrap.className = "jf-tablewrap";
  const element = document.createElement("table");
  element.className = "jf-table";
  const head = element.createTHead().insertRow();
  for (const column of options.columns) {
    const th = document.createElement("th");
    th.scope = "col";
    th.textContent = column;
    head.append(th);
  }
  const body = element.createTBody();
  if (options.rows.length === 0 && options.empty) {
    const cell = body.insertRow().insertCell();
    cell.colSpan = Math.max(1, options.columns.length);
    cell.className = "jf-table__empty";
    cell.textContent = options.empty;
  }
  for (const row of options.rows) {
    const tr = body.insertRow();
    for (const value of row) tr.insertCell().append(value);
  }
  wrap.append(element);
  if (options.cards) asCards(element);
  return wrap;
}

/**
 * Show a table as one card per row on phones (below 720px), the way the
 * admin's own lists do. Every body cell is labelled with its column's header,
 * so a card reads "Status: Paid"; the first column is the card's title and
 * columns without a header (icons, buttons) get no label. Works on any table
 * with a `<thead>`, including ones a plugin builds itself; call it again after
 * adding rows. Needs `applyAdminStyles()`.
 */
export function asCards(element: HTMLTableElement): HTMLTableElement {
  element.classList.add("jf-table--cards");
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- a table may have a head without rows; cells always have text content
  const headers = Array.from(element.tHead?.rows[0]?.cells ?? []).map((cell) => cell.textContent?.trim() ?? "");
  for (const body of Array.from(element.tBodies)) {
    for (const row of Array.from(body.rows)) {
      let column = 0;
      for (const cell of Array.from(row.cells)) {
        const label = headers[column] ?? "";
        if (column > 0 && label && cell.colSpan === 1 && !cell.hasAttribute("data-label")) cell.setAttribute("data-label", label);
        column += cell.colSpan;
      }
    }
  }
  return element;
}

/**
 * A short message in the corner, like "Saved." Screen readers hear it
 * (politely, or at once for an error). It goes away after `timeout` ms.
 */
export function toast(message: string, options: { tone?: "ok" | "error" | "neutral"; timeout?: number } = {}): HTMLElement {
  let region = document.querySelector<HTMLElement>(".jf-toasts");
  if (!region) {
    region = document.createElement("div");
    region.className = "jf-toasts";
    document.body.append(region);
  }
  const element = document.createElement("div");
  const tone = options.tone ?? "neutral";
  element.className = tone === "neutral" ? "jf-toast" : `jf-toast jf-toast--${tone}`;
  element.setAttribute("role", tone === "error" ? "alert" : "status");
  element.textContent = message;
  region.append(element);
  window.setTimeout(() => {
    element.remove();
  }, options.timeout ?? 4000);
  return element;
}

/**
 * The page buttons of a numbered list: always the first and last page, the
 * current page with `around` pages on each side, and `null` for a gap shown
 * as "…". A gap of exactly one page shows that page instead. The admin's own
 * lists use the same rules.
 *
 *   pageItems(6, 20) → [1, null, 5, 6, 7, null, 20]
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

/** The words of `pagination`, for the admin's language. `{from}`, `{to}`, `{total}` and `{page}` are filled in. */
export interface PaginationLabels {
  label?: string;
  previous?: string;
  next?: string;
  /** "{from}–{to} of {total}" */
  range?: string;
  /** "Page {page}", read out for each number. */
  page?: string;
}

const PAGINATION_LABELS: Required<PaginationLabels> = {
  label: "Pages",
  previous: "Previous",
  next: "Next",
  range: "{from}–{to} of {total}",
  page: "Page {page}",
};

function fill(text: string, values: Record<string, string>): string {
  return text.replace(/\{(\w+)\}/g, (match, key: string) => values[key] ?? match);
}

/**
 * Numbered pages under a list, with the total: "1–50 of 1,234", Previous,
 * the page numbers and Next, like the admin's own lists. `page` counts from
 * 1; `onPage` gets the page to load. Returns an empty element for an empty
 * list; with one page only the total shows. Build it again after each load.
 * Its styles load with `applyAdminStyles()`, or on their own the first time
 * when the app keeps its own stylesheet; they use the admin's `--jf-*` tokens.
 */
export function pagination(options: {
  page: number;
  pageSize: number;
  total: number;
  onPage: (page: number) => void;
  labels?: PaginationLabels;
  /** For the numbers, such as "nl"; the document's language by default. */
  locale?: string;
  disabled?: boolean;
}): HTMLElement {
  if (!document.getElementById(PRIMITIVES_STYLE_ID) && !document.getElementById(PAGINATION_STYLE_ID)) {
    const style = document.createElement("style");
    style.id = PAGINATION_STYLE_ID;
    style.textContent = PAGINATION_CSS;
    document.head.append(style);
  }
  const words = { ...PAGINATION_LABELS, ...options.labels };
  const nav = document.createElement("nav");
  nav.className = "jf-pagination";
  nav.setAttribute("aria-label", words.label);
  const total = Math.max(0, Math.trunc(options.total) || 0);
  if (!total) {
    nav.hidden = true;
    return nav;
  }
  const size = Math.max(1, Math.trunc(options.pageSize) || 1);
  const pages = Math.max(1, Math.ceil(total / size));
  const current = Math.min(Math.max(1, Math.trunc(options.page) || 1), pages);
  const locale = options.locale || document.documentElement.lang || undefined;
  const number = (value: number) => {
    try {
      return value.toLocaleString(locale);
    } catch {
      return String(value);
    }
  };
  const status = document.createElement("span");
  status.className = "jf-pagination__total";
  status.setAttribute("role", "status");
  status.setAttribute("aria-live", "polite");
  status.textContent = fill(words.range, { from: number((current - 1) * size + 1), to: number(Math.min(current * size, total)), total: number(total) });
  nav.append(status);
  if (pages === 1) return nav;
  const row = document.createElement("span");
  row.className = "jf-pagination__pages";
  const step = (text: string, target: number, off: boolean, before: boolean) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "jf-pagination__step";
    const arrow = document.createElement("span");
    arrow.setAttribute("aria-hidden", "true");
    arrow.textContent = before ? "‹ " : " ›";
    if (before) button.append(arrow, text);
    else button.append(text, arrow);
    button.disabled = off;
    button.addEventListener("click", () => options.onPage(target));
    return button;
  };
  row.append(step(words.previous, current - 1, Boolean(options.disabled) || current === 1, true));
  for (const item of pageItems(current, pages)) {
    if (item === null) {
      const gap = document.createElement("span");
      gap.className = "jf-pagination__gap";
      gap.setAttribute("aria-hidden", "true");
      gap.textContent = "…";
      row.append(gap);
      continue;
    }
    const button = document.createElement("button");
    button.type = "button";
    button.className = "jf-pagination__page";
    button.textContent = number(item);
    button.setAttribute("aria-label", fill(words.page, { page: number(item) }));
    if (item === current) button.setAttribute("aria-current", "page");
    else {
      button.disabled = Boolean(options.disabled);
      button.addEventListener("click", () => options.onPage(item));
    }
    row.append(button);
  }
  row.append(step(words.next, current + 1, Boolean(options.disabled) || current === pages, false));
  nav.append(row);
  return nav;
}
