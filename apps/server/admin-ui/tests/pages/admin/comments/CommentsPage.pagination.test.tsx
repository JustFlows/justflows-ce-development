import { render } from "../../../helpers/render";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import CommentsPage from "../../../../src/pages/admin/comments/CommentsPage";

function jsonResponse(body: unknown): Promise<Response> {
  return Promise.resolve({ ok: true, status: 200, json: async () => body } as Response);
}

function comment(n: number) {
  return {
    id: `c${n}`,
    parent_id: null,
    content_id: "post-1",
    author_name: `Author ${n}`,
    author_email: `a${n}@example.com`,
    author_url: null,
    body: `Comment body ${n}`,
    status: "pending",
    created_at: "2026-12-01T00:00:00.000Z",
    content_title: "Post",
    content_slug: "post",
  };
}

describe("CommentsPage numbered pages", () => {
  const requests: string[] = [];
  beforeEach(() => {
    requests.length = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL) => {
        const path = String(input);
        requests.push(path);
        if (path.startsWith("/api/comments?")) {
          const page = Number(new URL(path, "http://x").searchParams.get("page"));
          return jsonResponse({ comments: [comment(page)], total: 95, page, limit: 30, pageSize: 30 });
        }
        return jsonResponse({});
      }),
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  it("shows the total and loads the page that is clicked", async () => {
    render(<CommentsPage />);
    expect(await screen.findByText("1–30 of 95")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Page 4" }));
    await waitFor(() => expect(requests).toContain("/api/comments?status=pending&page=4&limit=30"));
    expect(await screen.findByText("91–95 of 95")).toBeInTheDocument();
  });

  it("goes back to page 1 when the status tab changes", async () => {
    render(<CommentsPage />);
    await screen.findByText("1–30 of 95");
    await userEvent.click(screen.getByRole("button", { name: "Page 2" }));
    await screen.findByText("31–60 of 95");
    await userEvent.click(screen.getAllByRole("tab")[1]!);
    await waitFor(() => expect(requests.at(-1)).toMatch(/status=approved&page=1&/));
  });
});
