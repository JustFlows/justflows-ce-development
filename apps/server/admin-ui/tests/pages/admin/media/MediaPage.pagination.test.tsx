import { render } from "../../../helpers/render";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import MediaPage from "../../../../src/pages/admin/media/MediaPage";

function jsonResponse(body: unknown): Promise<Response> {
  return Promise.resolve({ ok: true, status: 200, json: async () => body } as Response);
}

function item(page: number) {
  return {
    id: `m${page}`,
    filename: `file-${page}.pdf`,
    mimeType: "application/pdf",
    sizeBytes: 10,
    url: `/uploads/file-${page}.pdf`,
    altText: null,
    caption: null,
    uploadedAt: "2026-12-01T00:00:00.000Z",
  };
}

describe("MediaPage numbered pages", () => {
  const requests: string[] = [];
  let total = 130;
  beforeEach(() => {
    requests.length = 0;
    total = 130;
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input);
        requests.push(`${init?.method ?? "GET"} ${path}`);
        if (init?.method === "DELETE") {
          total -= 1;
          return jsonResponse({ ok: true });
        }
        if (path.startsWith("/api/media?")) {
          const page = Number(new URL(path, "http://x").searchParams.get("page"));
          return jsonResponse({ items: [item(page)], total, page, pageSize: 40 });
        }
        return jsonResponse({});
      }),
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  it("shows the library total, not only the newest page", async () => {
    render(<MediaPage />);
    expect(await screen.findByText("1–40 of 130")).toBeInTheDocument();
    expect(requests).toContain("GET /api/media?page=1&pageSize=40");
    expect(screen.getByText(/130/, { selector: ".jf-pagehead__text p" })).toBeInTheDocument();
  });

  it("loads another page and stays on it after a trash", async () => {
    vi.stubGlobal("confirm", () => true);
    render(<MediaPage />);
    await screen.findByText("1–40 of 130");
    await userEvent.click(screen.getByRole("button", { name: "Page 4" }));
    expect(await screen.findByText("121–130 of 130")).toBeInTheDocument();
    expect(screen.getByText("file-4.pdf")).toBeInTheDocument();
    await userEvent.click(screen.getAllByRole("button", { name: /trash/i })[0]!);
    await waitFor(() => expect(requests.at(-1)).toBe("GET /api/media?page=4&pageSize=40"));
    expect(await screen.findByText("121–129 of 129")).toBeInTheDocument();
  });
});
