import { render } from "../../../helpers/render";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SessionProvider } from "@components/SessionProvider";
import TrashPage from "../../../../src/pages/admin/content/TrashPage";

function jsonResponse(body: unknown): Promise<Response> {
  return Promise.resolve({ ok: true, status: 200, json: async () => body } as Response);
}

describe("TrashPage numbered pages", () => {
  const requests: string[] = [];
  let total = 120;
  beforeEach(() => {
    requests.length = 0;
    total = 120;
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input);
        requests.push(`${init?.method ?? "GET"} ${path}`);
        if (path === "/api/auth/me") return jsonResponse({ id: "self", email: "a@example.com", role: "administrator" });
        if (init?.method === "POST") {
          total -= 1;
          return jsonResponse({ ok: true });
        }
        if (path.startsWith("/api/trash?")) {
          const page = Number(new URL(path, "http://x").searchParams.get("page"));
          return jsonResponse({
            items: [{ id: `p${page}`, type: "content", label: `Entry ${page}`, detail: "post", trashedAt: "2026-12-01T00:00:00.000Z" }],
            total,
            page,
            pageSize: 50,
            referencedTotal: 2,
          });
        }
        return jsonResponse({});
      }),
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  function renderPage() {
    return render(
      <SessionProvider>
        <TrashPage />
      </SessionProvider>,
    );
  }

  it("shows the trash total and stays on the page after a restore", async () => {
    renderPage();
    expect(await screen.findByText("1–50 of 120")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Page 3" }));
    expect(await screen.findByText("Entry 3")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /restore/i }));
    await waitFor(() => expect(requests.at(-1)).toBe("GET /api/trash?page=3&pageSize=50"));
    expect(await screen.findByText("101–119 of 119")).toBeInTheDocument();
  });

  it("confirms emptying with the whole trash, not only this page", async () => {
    const confirm = vi.fn(() => false);
    vi.stubGlobal("confirm", confirm);
    renderPage();
    await screen.findByText("1–50 of 120");
    await userEvent.click(await screen.findByRole("button", { name: /empty trash/i }));
    expect(String(confirm.mock.calls[0]![0])).toMatch(/120/);
    expect(String(confirm.mock.calls[0]![0])).toMatch(/2/);
  });
});
