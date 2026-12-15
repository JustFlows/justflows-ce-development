// SPDX-License-Identifier: MIT
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../../../../src/i18n/I18nProvider";
import ContentListPage from "../../../../src/pages/admin/content/ContentListPage";

const rows = [
  { id: "a", title: "Rye is back", slug: "rye", type: "post", locale: "en-US", status: "published", authorId: "u2", authorName: "Robin Vos", updatedAt: new Date().toISOString() },
  { id: "b", title: "Holiday breads", slug: "holiday", type: "post", locale: "en-US", status: "draft", updatedAt: new Date().toISOString() },
  { id: "c", title: "Sourdough recipe", slug: "sourdough", type: "recipe", locale: "en-US", status: "draft", updatedAt: new Date().toISOString() },
];

function json(body: unknown, status = 200): Promise<Response> {
  return Promise.resolve({ ok: status >= 200 && status < 300, status, json: async () => body } as Response);
}

const NEWS = "11111111-1111-4111-8111-111111111111";
const SPRING = "22222222-2222-4222-8222-222222222222";

/** What `GET /api/content?page=` answers: the type, status and term filters run on the server. */
function contentPage(url: string) {
  const params = new URL(url, "http://admin.test").searchParams;
  const type = params.get("type");
  const status = params.get("status");
  const term = params.get("term");
  const narrowed = rows.filter((row) => (!type || row.type === type) && (!term || (term === NEWS && row.id === "a")));
  const items = narrowed.filter((row) => !status || row.status === status);
  return {
    items,
    total: items.length,
    page: 1,
    pageSize: 50,
    statusCounts: {
      all: narrowed.length,
      published: narrowed.filter((row) => row.status === "published").length,
      draft: narrowed.filter((row) => row.status === "draft").length,
      scheduled: 0,
    },
    nextCursor: null,
  };
}

function mockFetch(refuse: string[] = []) {
  const calls: Array<{ method: string; url: string; body?: unknown }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      calls.push({ method, url, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
      if (url.startsWith("/api/content?")) return json(contentPage(url));
      if (url === "/api/taxonomies") {
        return json({ taxonomies: [{ slug: "category", name: "Categories", contentTypes: ["post"] }, { slug: "tag", name: "Tags", contentTypes: ["post", "recipe"] }] });
      }
      if (url === "/api/taxonomies/category/terms") return json({ terms: [{ id: NEWS, name: "News", count: 1 }] });
      if (url === "/api/taxonomies/tag/terms") return json({ terms: [{ id: SPRING, name: "Spring", count: 0 }] });
      if (/^\/api\/content\/[a-z]+\/terms$/.test(url) && method === "GET") {
        return json({ terms: url.includes("/a/") ? [{ id: "33333333-3333-4333-8333-333333333333", taxonomy: "tag" }] : [] });
      }
      if (url === "/api/content-types") return json({ types: [{ slug: "post", label: "Post" }, { slug: "recipe", label: "Recipe", settings: { pluralLabel: "Recipes" } }] });
      if (url === "/api/languages") return json({ languages: [{ code: "en-US", isDefault: true }] });
      if (url === "/api/settings") return json({});
      if (url.startsWith("/api/content/") && method !== "GET") {
        const id = url.split("/")[3]!;
        return refuse.includes(id) ? json({ error: "Forbidden" }, 403) : json({});
      }
      return json({});
    }),
  );
  return calls;
}

function Location() {
  const location = useLocation();
  return <output data-testid="search">{location.search}</output>;
}

function renderList(path = "/admin/content") {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <I18nProvider>
        <ContentListPage />
        <Location />
      </I18nProvider>
    </MemoryRouter>,
  );
}

afterEach(() => vi.unstubAllGlobals());

describe("one content list for every type", () => {
  it("names each entry's author in its own column", async () => {
    mockFetch();
    renderList();
    const row = (await screen.findByRole("link", { name: "Rye is back" })).closest("tr")!;
    expect(screen.getByRole("columnheader", { name: "Author" })).toBeInTheDocument();
    expect(within(row).getByText("Robin Vos")).toHaveAttribute("data-label", "Author");
    const other = screen.getByRole("link", { name: "Holiday breads" }).closest("tr")!;
    expect(within(other).getByText("—")).toHaveAttribute("data-label", "Author");
  });

  it("narrows to one type, named in its plural, without repeating the menu", async () => {
    mockFetch();
    renderList("/admin/content?type=recipe");
    expect(await screen.findByRole("link", { name: "Sourdough recipe" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Rye is back" })).toBeNull();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Recipes");
    /** The sidebar lists the types; the page has no second list of them. */
    expect(screen.queryByRole("navigation", { name: "Collections" })).toBeNull();
    expect(screen.getByRole("link", { name: "Trash" })).toHaveAttribute("href", "/admin/trash");
  });

  it("filters by status tab and keeps the filter in the address bar", async () => {
    mockFetch();
    renderList();
    await screen.findByRole("link", { name: "Rye is back" });
    expect(screen.getByRole("tab", { name: /Draft.*2/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: /Draft/ }));
    expect(screen.getByTestId("search")).toHaveTextContent("status=draft");
    await waitFor(() => expect(screen.queryByRole("link", { name: "Rye is back" })).toBeNull());
    expect(screen.getByRole("link", { name: "Holiday breads" })).toBeInTheDocument();
  });

  it("publishes selected entries one by one and reports the ones that failed", async () => {
    const calls = mockFetch(["c"]);
    renderList();
    await screen.findByRole("link", { name: "Holiday breads" });
    fireEvent.click(screen.getByRole("checkbox", { name: "Select Holiday breads" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Select Sourdough recipe" }));
    expect(screen.getByText("2 selected")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Publish" }));
    await waitFor(() => expect(screen.getByText(/1 could not be changed/)).toBeInTheDocument());
    expect(screen.getByText(/Sourdough recipe \(Forbidden\)/)).toBeInTheDocument();
    expect(calls.filter((call) => call.method === "POST").map((call) => call.url).sort()).toEqual([
      "/api/content/b/publish",
      "/api/content/c/publish",
    ]);
  });

  it("only unpublishes entries that are published", async () => {
    const calls = mockFetch();
    renderList();
    await screen.findByRole("link", { name: "Rye is back" });
    fireEvent.click(screen.getByRole("checkbox", { name: "Select Holiday breads" }));
    expect(screen.getByRole("button", { name: "Unpublish" })).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox", { name: "Select Rye is back" }));
    fireEvent.click(screen.getByRole("button", { name: "Unpublish" }));
    await waitFor(() => expect(calls.some((call) => call.method === "PATCH")).toBe(true));
    expect(calls.filter((call) => call.method === "PATCH").map((call) => call.url)).toEqual(["/api/content/a"]);
  });

  it("narrows to one category and keeps it in the address bar", async () => {
    mockFetch();
    renderList("/admin/content?type=post");
    await screen.findByRole("link", { name: "Holiday breads" });
    const category = await screen.findByRole("combobox", { name: "Categories" });
    /** Tags apply to recipes too; Categories only to posts. */
    expect(screen.getByRole("combobox", { name: "Tags" })).toBeInTheDocument();
    fireEvent.change(category, { target: { value: NEWS } });
    expect(screen.getByTestId("search")).toHaveTextContent(`term=${NEWS}`);
    await waitFor(() => expect(screen.queryByRole("link", { name: "Holiday breads" })).toBeNull());
    expect(screen.getByRole("link", { name: "Rye is back" })).toBeInTheDocument();
  });

  it("hides a category filter that does not apply to the type shown", async () => {
    mockFetch();
    renderList("/admin/content?type=recipe");
    await screen.findByRole("combobox", { name: "Tags" });
    expect(screen.queryByRole("combobox", { name: "Categories" })).toBeNull();
  });

  it("adds a tag to the selected entries and keeps the tags they have", async () => {
    const calls = mockFetch();
    renderList("/admin/content?type=post");
    await screen.findByRole("link", { name: "Rye is back" });
    fireEvent.click(screen.getByRole("checkbox", { name: "Select Rye is back" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Select Holiday breads" }));
    fireEvent.click(await screen.findByRole("button", { name: "Add to…" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Tags: Spring" }));
    await waitFor(() => expect(calls.filter((call) => call.method === "PUT")).toHaveLength(2));
    const put = (id: string) => calls.find((call) => call.method === "PUT" && call.url === `/api/content/${id}/terms`)?.body;
    expect(put("a")).toEqual({ terms: { tag: ["33333333-3333-4333-8333-333333333333", SPRING] } });
    expect(put("b")).toEqual({ terms: { tag: [SPRING] } });
  });
});
