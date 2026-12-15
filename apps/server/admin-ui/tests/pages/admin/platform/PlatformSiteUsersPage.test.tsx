import { render } from "../../../helpers/render";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import PlatformSiteUsersPage from "../../../../src/pages/admin/platform/PlatformSiteUsersPage";

function jsonResponse(body: unknown, status = 200): Promise<Response> {
  return Promise.resolve({ ok: status >= 200 && status < 300, status, json: async () => body } as Response);
}

describe("PlatformSiteUsersPage", () => {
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
          site: { siteId: "site-a", siteName: "Site A", tenantName: "Workspace A", userMode: "isolated", databaseMode: "current", separateDatabase: false },
          users: [{ id: `u-${page}`, email: `u${page}@example.com`, username: `u${page}`, display_name: `Person on page ${page}`, role: "subscriber", created_at: "2026-01-01" }],
          roles: [{ id: "subscriber", label: "Subscriber" }],
          total: 75,
          page,
          pageSize: 50,
        });
      }),
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  it("pages the site's users on the server and shows the full count", async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={["/admin/platform/sites/site-a/users"]}>
        <Routes>
          <Route path="/admin/platform/sites/:id/users" element={<PlatformSiteUsersPage />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByText("Person on page 1")).toBeInTheDocument();
    expect(calls[0]).toBe("/api/platform/sites/site-a/users?page=1&pageSize=50");
    expect(screen.getByText("75")).toBeInTheDocument();
    expect(screen.getByText("1–50 of 75")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Page 2" }));
    expect(await screen.findByText("Person on page 2")).toBeInTheDocument();
    expect(calls.at(-1)).toBe("/api/platform/sites/site-a/users?page=2&pageSize=50");
    expect(screen.getByText("51–75 of 75")).toBeInTheDocument();
  });
});
