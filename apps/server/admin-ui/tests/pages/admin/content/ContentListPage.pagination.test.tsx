// SPDX-License-Identifier: MIT
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { I18nProvider } from "../../../../src/i18n/I18nProvider";
import ContentListPage, { contentListUrl } from "../../../../src/pages/admin/content/ContentListPage";
import { DEFAULT_CONTENT_FILTERS } from "../../../../src/lib/content-list-filters";
import { setAdminSsrPayload } from "../../../../src/ssr-data";

const COUNTS = { all: 120, published: 70, draft: 50, scheduled: 0 };

/** A server of 120 entries, 50 per page; each row is named after its page. */
function setup({ searchTotal = 0 } = {}) {
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      calls.push(url);
      let data: unknown = {};
      if (url === "/api/languages") data = { languages: [{ code: "en-US", isDefault: true }, { code: "nl-NL" }] };
      if (url === "/api/content-types") data = { types: [{ slug: "post", label: "Post" }] };
      if (url.startsWith("/api/content?")) {
        const params = new URL(url, "http://admin.test").searchParams;
        const page = Math.min(Number(params.get("page")), 3);
        const draft = params.get("status") === "draft";
        data = {
          items: [{
            id: `entry-${page}`,
            title: `Entry on page ${page}${draft ? " (draft)" : ""}`,
            slug: `entry-${page}`,
            type: "post",
            locale: "en-US",
            status: draft ? "draft" : "published",
            updatedAt: "2026-12-01T00:00:00.000Z",
            translations: [{ id: `entry-${page}`, locale: "en-US" }, { id: `entry-${page}-nl`, locale: "nl-NL" }],
          }],
          total: draft ? 50 : 120,
          page,
          pageSize: 50,
          statusCounts: COUNTS,
        };
      }
      if (url.startsWith("/api/search?")) {
        data = { items: [{ id: "hit", title: "A match", type: "post", slug: "hit", status: "published", updatedAt: "2026-01-01" }], total: searchTotal };
      }
      return { ok: true, json: async () => data } as Response;
    }),
  );
  render(
    <MemoryRouter initialEntries={["/admin/content"]}>
      <I18nProvider>
        <ContentListPage />
      </I18nProvider>
    </MemoryRouter>,
  );
  return calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
  setAdminSsrPayload(null);
});

it("builds one list request per filter set, grouping translations only for all languages", () => {
  expect(contentListUrl(DEFAULT_CONTENT_FILTERS, "", 1)).toBe("/api/content?page=1&pageSize=50&group=1");
  expect(
    contentListUrl({ ...DEFAULT_CONTENT_FILTERS, type: "post", locale: "nl-NL", status: "draft", author: "me", updated: "7d" }, "t-1", 3),
  ).toBe("/api/content?page=3&pageSize=50&locale=nl-NL&type=post&status=draft&author=me&updated=7d&term=t-1");
});

it("pages the list on the server with the total, tab counts and translations from the answer", async () => {
  const calls = setup();
  expect(await screen.findByRole("link", { name: "Entry on page 1" })).toBeInTheDocument();
  expect(screen.getByText("1–50 of 120")).toBeInTheDocument();
  expect(screen.getByRole("tab", { name: /Draft.*50/ })).toBeInTheDocument();
  expect(screen.getByText(/\+nl-NL/)).toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Page 3" }));
  expect(await screen.findByRole("link", { name: "Entry on page 3" })).toBeInTheDocument();
  expect(screen.getByText("101–120 of 120")).toBeInTheDocument();
  expect(calls).toContain("/api/content?page=3&pageSize=50&group=1");

  /** Another status tab starts again at page 1. */
  fireEvent.click(screen.getByRole("tab", { name: /Draft/ }));
  expect(await screen.findByRole("link", { name: "Entry on page 1 (draft)" })).toBeInTheDocument();
  expect(calls).toContain("/api/content?page=1&pageSize=50&group=1&status=draft");
  expect(calls.some((url) => url.includes("page=3") && url.includes("status=draft"))).toBe(false);
});

it("uses the page the admin server prefetched without asking again", async () => {
  const calls: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    calls.push(String(input));
    return { ok: true, json: async () => ({}) } as Response;
  }));
  setAdminSsrPayload({
    adminBasePath: "/admin",
    url: "/admin/content",
    locale: "en",
    responses: {
      "/api/content?page=1&pageSize=50&group=1": {
        status: 200,
        body: JSON.stringify({ items: [{ id: "pre", title: "Prefetched", slug: "pre", type: "post", locale: "en-US", status: "draft", updatedAt: "2026-12-01T00:00:00.000Z" }], total: 1, page: 1, pageSize: 50, statusCounts: { all: 1, published: 0, draft: 1, scheduled: 0 } }),
      },
    },
  });
  render(
    <MemoryRouter initialEntries={["/admin/content"]}>
      <I18nProvider>
        <ContentListPage />
      </I18nProvider>
    </MemoryRouter>,
  );
  expect(screen.getByRole("link", { name: "Prefetched" })).toBeInTheDocument();
  await waitFor(() => expect(calls).toContain("/api/languages"));
  expect(calls.some((url) => url.startsWith("/api/content?"))).toBe(false);
});

it("numbers search pages and says when matches go past the last page search serves", async () => {
  const calls = setup({ searchTotal: 2500 });
  const user = userEvent.setup();
  await screen.findByRole("link", { name: "Entry on page 1" });
  await user.type(screen.getByRole("searchbox", { name: "Search content" }), "bread");
  expect(await screen.findByRole("link", { name: "A match" })).toBeInTheDocument();
  expect(screen.getByText("1–20 of 2,000")).toBeInTheDocument();
  expect(screen.getByText(/first 2,000 matches/)).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Page 100" }));
  await waitFor(() => expect(calls.some((url) => url.startsWith("/api/search?") && url.includes("page=100"))).toBe(true));
});
