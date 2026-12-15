import { render } from "../../../helpers/render";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SessionProvider } from "@components/SessionProvider";
import DataRequestsPage from "../../../../src/pages/admin/users/DataRequestsPage";

function jsonResponse(body: unknown, status = 200): Promise<Response> {
  return Promise.resolve({ ok: status >= 200 && status < 300, status, json: async () => body } as Response);
}

describe("DataRequestsPage removal requests", () => {
  const calls: string[] = [];

  beforeEach(() => {
    calls.length = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL) => {
        const path = String(input);
        if (path === "/api/auth/me") return jsonResponse({ id: "self", email: "self@example.com", role: "administrator" });
        if (path.startsWith("/api/privacy-requests/requests?")) {
          calls.push(path);
          const params = new URL(path, "http://x").searchParams;
          const page = Number(params.get("page"));
          const open = params.get("scope") === "open";
          return jsonResponse({
            requests: [{
              id: `r-${page}`, userId: "u-1", email: "ada@example.com", displayName: `${open ? "Open" : "Handled"} request ${page}`,
              status: open ? "pending" : "completed", note: null, outcome: null,
              requestedAt: "2026-01-01T00:00:00.000Z", dueAt: "2099-01-01T00:00:00.000Z", handledAt: open ? null : "2026-01-02T00:00:00.000Z",
            }],
            total: open ? 60 : 3,
            page,
            pageSize: 25,
          });
        }
        return jsonResponse({});
      }),
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  it("asks for one page, numbers the pages, and starts again at page 1 for the other list", async () => {
    const user = userEvent.setup();
    render(<MemoryRouter><SessionProvider><DataRequestsPage /></SessionProvider></MemoryRouter>);

    expect(await screen.findByText("Open request 1")).toBeInTheDocument();
    expect(calls[0]).toBe("/api/privacy-requests/requests?scope=open&page=1&pageSize=25");
    expect(screen.getByText("1–25 of 60")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Page 3" }));
    expect(await screen.findByText("Open request 3")).toBeInTheDocument();
    expect(calls.at(-1)).toBe("/api/privacy-requests/requests?scope=open&page=3&pageSize=25");

    await user.click(screen.getByRole("button", { name: "Show handled requests" }));
    expect(await screen.findByText("Handled request 1")).toBeInTheDocument();
    expect(calls.at(-1)).toBe("/api/privacy-requests/requests?scope=handled&page=1&pageSize=25");
    expect(screen.getByText("1–3 of 3")).toBeInTheDocument();
  });
});
