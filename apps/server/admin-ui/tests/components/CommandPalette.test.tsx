// SPDX-License-Identifier: MIT
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CommandPalette, matchesQuery, pageItems } from "../../src/components/CommandPalette";
import { ADMIN_NAV_DOMAINS } from "../../src/config/admin-nav";
import { expectNoCriticalAxe } from "../helpers/a11y";
import { render } from "../helpers/render";

function Location() {
  return <output data-testid="location">{useLocation().pathname + useLocation().search}</output>;
}

function renderPalette(props: Partial<Parameters<typeof CommandPalette>[0]> = {}) {
  const onClose = vi.fn();
  const utils = render(
    <MemoryRouter initialEntries={["/admin"]}>
      <CommandPalette
        open
        onClose={onClose}
        domains={ADMIN_NAV_DOMAINS}
        contentTypes={[
          { slug: "post", label: "Post" },
          { slug: "page", label: "Page" },
        ]}
        {...props}
      />
      <Location />
    </MemoryRouter>,
  );
  return { ...utils, onClose, input: screen.getByRole("combobox") };
}

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (String(url).startsWith("/api/search") && String(url).includes("sour")) {
        return new Response(JSON.stringify({ items: [{ id: "c1", title: "Sourdough starter", type: "post", status: "draft" }] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ items: [] }), { status: 200, headers: { "Content-Type": "application/json" } });
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

describe("matchesQuery", () => {
  it("matches when every query word starts a word of the label or hint", () => {
    expect(matchesQuery("sec head", { label: "Headers", hint: "Settings › Security" })).toBe(true);
    expect(matchesQuery("new po", { label: "New Post" })).toBe(true);
    expect(matchesQuery("eaders", { label: "Headers" })).toBe(false);
    expect(matchesQuery("", { label: "Anything" })).toBe(true);
  });
});

describe("CommandPalette", () => {
  it("finds a Developer-mode page and opens it with the keyboard", async () => {
    const { input, onClose } = renderPalette();
    fireEvent.change(input, { target: { value: "api" } });
    const option = await screen.findByRole("option", { name: /^API/ });
    expect(option).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onClose).toHaveBeenCalled();
    expect(screen.getByTestId("location")).toHaveTextContent("/admin/settings/api");
  });

  it("finds a setting by what it does, with its Settings group, and opens its page", async () => {
    const { input } = renderPalette();
    fireEvent.change(input, { target: { value: "favicon" } });
    const option = await screen.findByRole("option", { name: /Site Icon/ });
    expect(option).toHaveTextContent("Settings › General › General Settings");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(screen.getByTestId("location")).toHaveTextContent("/admin/settings");
  });

  it("offers create actions for content types", async () => {
    const { input } = renderPalette();
    fireEvent.change(input, { target: { value: "new post" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(screen.getByTestId("location")).toHaveTextContent("/admin/content/new?type=post"));
  });

  it("searches content and moves through results with the arrow keys", async () => {
    const { input } = renderPalette();
    fireEvent.change(input, { target: { value: "sourdough" } });
    const hit = await screen.findByRole("option", { name: /Sourdough starter/ });
    const options = screen.getAllByRole("option");
    for (let i = 0; i < options.indexOf(hit); i += 1) fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(hit).toHaveAttribute("aria-selected", "true");
    expect(input).toHaveAttribute("aria-activedescendant", hit.id);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(screen.getByTestId("location")).toHaveTextContent("/admin/content/c1");
  });

  it("finds a plugin action by its keywords and opens the plugin page", async () => {
    const { input } = renderPalette({
      pluginActions: [
        { pluginId: "justflows.shop", id: "add-product", label: { en: "Add a product" }, path: "/admin/plugins/justflows.shop/products/new", keywords: ["sku"], icon: "bag" },
      ],
    });
    fireEvent.change(input, { target: { value: "sku" } });
    expect(await screen.findByRole("option", { name: /Add a product/ })).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(screen.getByTestId("location")).toHaveTextContent("/admin/plugins/justflows.shop/products/new");
  });

  it("offers the assistant only when it is available", () => {
    const assistant = vi.fn();
    renderPalette({ assistant });
    fireEvent.click(screen.getByRole("option", { name: /assistant/i }));
    expect(assistant).toHaveBeenCalled();
  });

  it("closes on Escape and says when nothing matches", async () => {
    const { input, onClose } = renderPalette();
    fireEvent.change(input, { target: { value: "zzqx" } });
    expect(await screen.findByText(/zzqx/)).toHaveAttribute("role", "status");
    fireEvent.keyDown(input, { key: "Escape" });
    expect(onClose).toHaveBeenCalled();
  });

  it("has no serious accessibility violations", async () => {
    const { container } = renderPalette();
    await expectNoCriticalAxe(container);
  });
});

describe("settings a website switched off (#408)", () => {
  const t = (key: string) => key;
  const ids = (off: string[]) => pageItems(ADMIN_NAV_DOMAINS, t, "en", () => undefined, off).map((item) => item.id);

  it("leaves out a setting whose section is switched off, and keeps the others on that page", () => {
    expect(ids([])).toContain("setting:searchEngines");
    const off = ids(["feature.searchEngines", "feature.comments"]);
    expect(off).not.toContain("setting:searchEngines");
    expect(off).not.toContain("setting:spamHold");
    expect(off).toContain("setting:postsPerPage");
  });
});
