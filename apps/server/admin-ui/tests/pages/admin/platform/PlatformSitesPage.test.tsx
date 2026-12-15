import { render } from "../../../helpers/render";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import PlatformSitesPage from "../../../../src/pages/admin/platform/PlatformSitesPage";

function jsonResponse(body: unknown, status = 200): Promise<Response> {
  return Promise.resolve({ ok: status >= 200 && status < 300, status, json: async () => body } as Response);
}

describe("PlatformSitesPage", () => {
  const calls: string[] = [];

  beforeEach(() => {
    calls.length = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL) => {
        const path = String(input);
        calls.push(path);
        const page = Number(new URL(path, "http://x").searchParams.get("page"));
        return jsonResponse({
          sites: [{ id: `site-${page}`, tenant_id: "ws-a", tenant_name: "Workspace A", name: `Site on page ${page}`, hostname: null, status: "active" }],
          total: 120,
          page,
          pageSize: 50,
        });
      }),
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  it("loads one page from the server and moves between numbered pages", async () => {
    const user = userEvent.setup();
    render(<MemoryRouter><PlatformSitesPage /></MemoryRouter>);

    expect(await screen.findByText("Site on page 1")).toBeInTheDocument();
    expect(calls[0]).toBe("/api/platform/sites?page=1&pageSize=50");
    expect(screen.getByRole("link", { name: "Workspace A" })).toHaveAttribute("href", "/admin/platform/workspaces/ws-a");
    expect(screen.getByText("1–50 of 120")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Page 3" }));
    expect(await screen.findByText("Site on page 3")).toBeInTheDocument();
    expect(calls.at(-1)).toBe("/api/platform/sites?page=3&pageSize=50");
    expect(screen.getByText("101–120 of 120")).toBeInTheDocument();
  });
});
