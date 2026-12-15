// SPDX-License-Identifier: MIT
import { render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SessionProvider } from "@components/SessionProvider";
import { I18nProvider } from "../../../../src/i18n/I18nProvider";
import TaxonomiesPage from "../../../../src/pages/admin/content/TaxonomiesPage";
import TrashPage from "../../../../src/pages/admin/content/TrashPage";

/** Trash and Categories & tags show one card per row on phones: every cell but the title is labelled by its column. */

function json(body: unknown): Promise<Response> {
  return Promise.resolve({ ok: true, status: 200, json: async () => body } as Response);
}

function mockFetch(routes: Record<string, unknown>): void {
  vi.stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo | URL) => {
      const path = String(input);
      if (path === "/api/auth/me") return json({ id: "self", email: "self@example.com", role: "administrator" });
      return json(routes[path] ?? {});
    }),
  );
}

function renderPage(page: React.ReactElement) {
  return render(
    <MemoryRouter>
      <SessionProvider>
        <I18nProvider>{page}</I18nProvider>
      </SessionProvider>
    </MemoryRouter>,
  );
}

afterEach(() => vi.unstubAllGlobals());

describe("phone card tables", () => {
  it("labels Trash's cells", async () => {
    mockFetch({ "/api/trash?page=1&pageSize=50": { items: [{ id: "c1", type: "content", label: "Old post", detail: null, trashedAt: "2026-11-30T10:00:00.000Z" }], total: 1, page: 1, pageSize: 50 } });
    renderPage(<TrashPage />);
    const row = (await screen.findByText("Old post")).closest("tr")!;
    expect(row.closest("table")).toHaveClass("jf-table--cards");
    expect(within(row).getByText("content").closest("td")).toHaveAttribute("data-label", "Type");
  });

  it("labels a category's cells", async () => {
    mockFetch({
      "/api/taxonomies": { taxonomies: [{ id: "t1", slug: "category", name: "Categories", description: "", hierarchical: true, builtin: true, contentTypes: ["post"] }] },
      "/api/content-types": { types: [{ slug: "post", label: "Post" }] },
      "/api/taxonomies/category/terms": { terms: [{ id: "n1", taxonomy: "category", slug: "news", name: "News", description: "", parentId: null, count: 4 }] },
    });
    renderPage(<TaxonomiesPage />);
    /** "News" is also an option in the parent picker; take the one in the table. */
    const row = (await screen.findAllByText("News")).map((node) => node.closest("tr")).find(Boolean)!;
    expect(row.closest("table")).toHaveClass("jf-table--cards");
    expect(within(row).getByText("news").closest("td")).toHaveAttribute("data-label", "Slug");
    expect(within(row).getByText("4").closest("td")).toHaveAttribute("data-label", "Entries");
  });
});
