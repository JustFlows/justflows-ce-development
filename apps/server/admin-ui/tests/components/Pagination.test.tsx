// SPDX-License-Identifier: MIT
import { fireEvent, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { Pagination } from "../../src/components/ui/Pagination";
import { I18nProvider } from "../../src/i18n/I18nProvider";
import { pageCount, pageItems } from "../../src/lib/pagination";
import { expectNoCriticalAxe } from "../helpers/a11y";
import { render } from "../helpers/render";

describe("pageItems", () => {
  it("numbers the first, last and nearby pages, with gaps", () => {
    expect(pageItems(1, 1)).toEqual([1]);
    expect(pageItems(1, 10)).toEqual([1, 2, null, 10]);
    expect(pageItems(6, 20)).toEqual([1, null, 5, 6, 7, null, 20]);
    expect(pageItems(3, 20)).toEqual([1, 2, 3, 4, null, 20]);
    expect(pageCount(0, 50)).toBe(1);
    expect(pageCount(101, 50)).toBe(3);
  });
});

describe("Pagination", () => {
  it("shows the total and the page numbers, and asks for the page chosen", async () => {
    const onPage = vi.fn();
    const { container } = render(<Pagination page={2} pageSize={50} total={1234} onPage={onPage} label="Contacts pages" />);
    const nav = await screen.findByRole("navigation", { name: "Contacts pages" });
    expect(nav).toHaveTextContent("51–100 of 1,234");
    expect(screen.getByRole("button", { name: "Page 2" })).toHaveAttribute("aria-current", "page");
    fireEvent.click(screen.getByRole("button", { name: "Page 25" }));
    expect(onPage).toHaveBeenLastCalledWith(25);
    fireEvent.click(screen.getByRole("button", { name: /Previous/ }));
    expect(onPage).toHaveBeenLastCalledWith(1);
    fireEvent.click(screen.getByRole("button", { name: /Next/ }));
    expect(onPage).toHaveBeenLastCalledWith(3);
    await expectNoCriticalAxe(container);
  });

  it("shows only the total for one page, and nothing for an empty list", async () => {
    const { container, rerender } = render(<Pagination page={1} pageSize={50} total={12} onPage={() => undefined} />);
    expect(await screen.findByRole("navigation")).toHaveTextContent("1–12 of 12");
    expect(screen.queryByRole("button")).toBeNull();
    rerender(<I18nProvider><Pagination page={1} pageSize={50} total={0} onPage={() => undefined} /></I18nProvider>);
    expect(container.querySelector(".jf-pagination")).toBeNull();
  });
});
