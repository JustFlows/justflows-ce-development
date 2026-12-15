// SPDX-License-Identifier: MIT

import { afterEach, describe, expect, it, vi } from "vitest";
import { ADMIN_ICONS, applyAdminStyles, asCards, button, card, field, icon, iconMarkup, lineIconFor, pageItems, pagination, pill, table, toast } from "../../src/index.js";

afterEach(() => {
  document.head.innerHTML = "";
  document.body.innerHTML = "";
  vi.useRealTimers();
});

describe("icons", () => {
  it("names an icon, maps a known emoji or word, and leaves the rest alone", () => {
    expect(lineIconFor("calendar")).toBe("calendar");
    expect(lineIconFor("📅")).toBe("calendar");
    expect(lineIconFor("🛍️")).toBe("bag");
    expect(lineIconFor("files")).toBe("folder");
    expect(lineIconFor("🦄")).toBeNull();
  });

  it("draws an icon as a decorative SVG", () => {
    const svg = icon("home", 20);
    expect(svg.tagName.toLowerCase()).toBe("svg");
    expect(svg.getAttribute("aria-hidden")).toBe("true");
    expect(svg.getAttribute("width")).toBe("20");
    expect(svg.innerHTML).toContain("<path");
    expect(iconMarkup("home")).toContain(ADMIN_ICONS.home);
  });
});

describe("primitives", () => {
  it("loads the styles once, before the app's own", () => {
    document.head.append(document.createElement("style"));
    applyAdminStyles();
    applyAdminStyles();
    expect(document.querySelectorAll("#jf-admin-bridge-primitives")).toHaveLength(1);
    expect(document.head.firstElementChild?.id).toBe("jf-admin-bridge-primitives");
  });

  it("builds a button with the admin's classes", () => {
    const onClick = vi.fn();
    const save = button({ label: "Save", variant: "primary", icon: "check", onClick });
    expect(save.className).toBe("jf-btn jf-btn--primary");
    expect(save.textContent).toBe("Save");
    save.click();
    expect(onClick).toHaveBeenCalledOnce();
    expect(button({ label: "Delete", variant: "danger", size: "sm" }).className).toBe("jf-btn jf-btn--danger jf-btn--sm");
  });

  it("labels a field and links its hint", () => {
    const input = document.createElement("input");
    const wrapper = field({ label: "Name", control: input, hint: "Shown to customers." });
    document.body.append(wrapper);
    const label = wrapper.querySelector("label")!;
    expect(label.htmlFor).toBe(input.id);
    expect(input.classList.contains("jf-input")).toBe(true);
    expect(document.getElementById(input.getAttribute("aria-describedby")!)?.textContent).toBe("Shown to customers.");
  });

  it("builds pills, cards and tables", () => {
    expect(pill("Paid", "ok").className).toBe("jf-badge jf-badge--ok");
    const { card: section, body } = card("Orders");
    expect(section.querySelector(".jf-card__title")?.textContent).toBe("Orders");
    expect(section.contains(body)).toBe(true);
    const grid = table({ columns: ["Order", "Total"], rows: [["#1", pill("€5")]] });
    expect(grid.querySelectorAll("th")).toHaveLength(2);
    expect(grid.querySelector("td .jf-badge")?.textContent).toBe("€5");
    expect(table({ columns: ["Order"], rows: [], empty: "No orders yet." }).textContent).toContain("No orders yet.");
  });

  it("turns a table into phone cards, labelling each cell by its column", () => {
    const grid = table({ columns: ["Order", "Status", ""], rows: [["#1042", pill("Paid"), button({ label: "Open" })]], cards: true });
    const element = grid.querySelector("table")!;
    expect(element.classList.contains("jf-table--cards")).toBe(true);
    const cells = Array.from(element.tBodies[0]!.rows[0]!.cells);
    /** The first column is the card's title; a column without a header gets no label. */
    expect(cells.map((cell) => cell.getAttribute("data-label"))).toEqual([null, "Status", null]);

    const own = document.createElement("table");
    own.innerHTML = "<thead><tr><th>When</th><th>Customer</th><th>Service</th></tr></thead><tbody><tr><td>Mon</td><td colspan='2'>Walk-in</td></tr><tr><td>Tue</td><td>Ana</td><td data-label='Kept'>Cut</td></tr></tbody>";
    asCards(own);
    expect(Array.from(own.querySelectorAll("tbody td")).map((cell) => cell.getAttribute("data-label"))).toEqual([null, null, null, "Customer", "Kept"]);
    expect(applyAdminStyles).toBeTypeOf("function");
  });

  it("shows a toast screen readers hear, then removes it", () => {
    vi.useFakeTimers();
    const message = toast("Saved.", { tone: "ok" });
    expect(message.getAttribute("role")).toBe("status");
    expect(toast("Failed.", { tone: "error" }).getAttribute("role")).toBe("alert");
    vi.advanceTimersByTime(4000);
    expect(document.body.contains(message)).toBe(false);
  });
});

describe("pagination", () => {
  it("numbers the first, last and nearby pages, with gaps", () => {
    expect(pageItems(1, 1)).toEqual([1]);
    expect(pageItems(1, 3)).toEqual([1, 2, 3]);
    expect(pageItems(1, 10)).toEqual([1, 2, null, 10]);
    expect(pageItems(6, 20)).toEqual([1, null, 5, 6, 7, null, 20]);
    expect(pageItems(3, 20)).toEqual([1, 2, 3, 4, null, 20]);
    expect(pageItems(99, 7)).toEqual([1, null, 6, 7]);
  });

  it("shows the total and the pages, and asks for the page chosen", () => {
    const onPage = vi.fn();
    const nav = pagination({ page: 2, pageSize: 50, total: 1234, onPage, locale: "en" });
    expect(nav.getAttribute("aria-label")).toBe("Pages");
    expect(nav.querySelector(".jf-pagination__total")?.textContent).toBe("51–100 of 1,234");
    const numbers = [...nav.querySelectorAll(".jf-pagination__page")].map((node) => node.textContent);
    expect(numbers).toEqual(["1", "2", "3", "25"]);
    expect(nav.querySelector("[aria-current='page']")?.textContent).toBe("2");
    expect(nav.querySelector(".jf-pagination__gap")?.textContent).toBe("…");
    (nav.querySelectorAll<HTMLButtonElement>(".jf-pagination__page")[3])!.click();
    expect(onPage).toHaveBeenLastCalledWith(25);
    const [previous, next] = nav.querySelectorAll<HTMLButtonElement>(".jf-pagination__step");
    previous!.click();
    expect(onPage).toHaveBeenLastCalledWith(1);
    next!.click();
    expect(onPage).toHaveBeenLastCalledWith(3);
  });

  it("speaks the admin's language, hides for an empty list and shows only the total for one page", () => {
    const nav = pagination({ page: 1, pageSize: 50, total: 120, onPage: () => undefined, locale: "nl", labels: { label: "Pagina's", previous: "Vorige", next: "Volgende", range: "{from}–{to} van {total}", page: "Pagina {page}" } });
    expect(nav.querySelector(".jf-pagination__total")?.textContent).toBe("1–50 van 120");
    expect(nav.querySelector(".jf-pagination__step")?.textContent).toContain("Vorige");
    expect((nav.querySelector(".jf-pagination__step") as HTMLButtonElement).disabled).toBe(true);
    expect(nav.querySelector(".jf-pagination__page")?.getAttribute("aria-label")).toBe("Pagina 1");
    expect(pagination({ page: 1, pageSize: 50, total: 0, onPage: () => undefined }).hidden).toBe(true);
    const one = pagination({ page: 1, pageSize: 50, total: 12, onPage: () => undefined, locale: "en" });
    expect(one.textContent).toBe("1–12 of 12");
    expect(one.querySelector("button")).toBeNull();
  });

  it("loads its own styles once when the app keeps its own stylesheet", () => {
    pagination({ page: 1, pageSize: 10, total: 30, onPage: () => undefined });
    pagination({ page: 1, pageSize: 10, total: 30, onPage: () => undefined });
    expect(document.querySelectorAll("#jf-admin-bridge-pagination")).toHaveLength(1);
    expect(document.getElementById("jf-admin-bridge-pagination")?.textContent).toContain(".jf-pagination__page");
  });

  it("blocks other pages while one loads", () => {
    const nav = pagination({ page: 2, pageSize: 10, total: 30, onPage: () => undefined, disabled: true });
    expect([...nav.querySelectorAll<HTMLButtonElement>("button")].filter((node) => !node.disabled).map((node) => node.textContent)).toEqual(["2"]);
  });
});
