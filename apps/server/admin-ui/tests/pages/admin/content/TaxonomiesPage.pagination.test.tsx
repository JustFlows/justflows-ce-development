import { render } from "../../../helpers/render";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SessionProvider } from "@components/SessionProvider";
import TaxonomiesPage from "../../../../src/pages/admin/content/TaxonomiesPage";

function json(body: unknown): Promise<Response> {
  return Promise.resolve({ ok: true, status: 200, json: async () => body } as Response);
}

function term(taxonomy: string, n: number, parentId: string | null = null) {
  return { id: `${taxonomy}-${n}`, taxonomy, slug: `${taxonomy}-${n}`, name: `${taxonomy} ${String(n).padStart(3, "0")}`, description: "", parentId, count: 0 };
}

const requests: string[] = [];

function mockFetch(taxonomy: { slug: string; hierarchical: boolean }) {
  requests.length = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo | URL) => {
      const path = String(input);
      requests.push(path);
      if (path === "/api/auth/me") return json({ id: "self", email: "a@example.com", role: "administrator" });
      if (path === "/api/taxonomies")
        return json({ taxonomies: [{ id: "t1", name: taxonomy.slug, description: "", builtin: true, contentTypes: ["post"], ...taxonomy }] });
      if (path === "/api/content-types") return json({ types: [{ slug: "post", label: "Post" }] });
      if (path.startsWith("/api/taxonomies/tag/terms?")) {
        const page = Number(new URL(path, "http://x").searchParams.get("page"));
        return json({ terms: [term("tag", page)], total: 240, page, pageSize: 50 });
      }
      if (path === "/api/taxonomies/category/terms")
        return json({ terms: Array.from({ length: 60 }, (_, i) => term("category", i, i > 0 ? "category-0" : null)) });
      return json({});
    }),
  );
}

function renderPage(slug: string) {
  return render(
    <MemoryRouter initialEntries={[`/admin/taxonomies?taxonomy=${slug}`]}>
      <SessionProvider>
        <TaxonomiesPage />
      </SessionProvider>
    </MemoryRouter>,
  );
}

afterEach(() => vi.unstubAllGlobals());

describe("TaxonomiesPage numbered pages", () => {
  it("asks the server for one page of a flat taxonomy", async () => {
    mockFetch({ slug: "tag", hierarchical: false });
    renderPage("tag");
    expect(await screen.findByText("1–50 of 240")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Page 5" }));
    await waitFor(() => expect(requests).toContain("/api/taxonomies/tag/terms?page=5&pageSize=50"));
    expect(await screen.findByText("201–240 of 240")).toBeInTheDocument();
  });

  it("loads a hierarchical taxonomy whole and pages its tree", async () => {
    mockFetch({ slug: "category", hierarchical: true });
    renderPage("category");
    expect(await screen.findByText("1–50 of 60")).toBeInTheDocument();
    expect(screen.queryByRole("cell", { name: /category 055/ })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Page 2" }));
    expect(await screen.findByText("51–60 of 60")).toBeInTheDocument();
    expect(screen.getByRole("cell", { name: /category 055/ })).toBeInTheDocument();
    expect(requests.filter((path) => path.startsWith("/api/taxonomies/category/terms"))).toHaveLength(1);
  });
});
