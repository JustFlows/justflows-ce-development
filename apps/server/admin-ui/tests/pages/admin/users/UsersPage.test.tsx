import { render } from "../../../helpers/render";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SessionProvider } from "@components/SessionProvider";
import UsersPage from "../../../../src/pages/admin/users/UsersPage";

function jsonResponse(body: unknown, status = 200): Promise<Response> {
  return Promise.resolve({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response);
}

const USERS = [
  { id: "admin-1", email: "admin@example.com", username: "admin", display_name: "Admin One", role: "administrator", created_at: "2026-01-01T00:00:00.000Z" },
  { id: "member-1", email: "member@example.com", username: "member", display_name: "Member One", role: "subscriber", created_at: "2026-01-02T00:00:00.000Z" },
];

/** The paged list answer the server gives for `GET /api/users?page=`. */
function usersAnswer(users: Array<Record<string, string>>, extra: Record<string, unknown> = {}) {
  return { users, total: users.length, page: 1, pageSize: 50, guests: 0, ...extra };
}

function mockFetch(role: string, onDelete?: (id: string) => void): void {
  let users = [...USERS];
  vi.stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (path === "/api/auth/me") return jsonResponse({ id: "self", email: "self@example.com", role });
      if (path.startsWith("/api/users?") && (!init || init.method === undefined)) {
        return jsonResponse(usersAnswer(users));
      }
      if (init?.method === "DELETE") {
        const id = path.split("/").pop()!;
        onDelete?.(id);
        users = users.filter((user) => user.id !== id);
        return jsonResponse({ ok: true });
      }
      return jsonResponse({});
    }),
  );
}

function renderPage() {
  return render(
    <MemoryRouter initialEntries={["/admin/users"]}>
      <SessionProvider>
        <Routes>
          <Route path="/admin/users" element={<UsersPage />} />
          <Route path="/admin/users/:id" element={<div>User detail</div>} />
        </Routes>
      </SessionProvider>
    </MemoryRouter>,
  );
}

describe("UsersPage as an administrator", () => {
  beforeEach(() => mockFetch("administrator"));
  afterEach(() => vi.unstubAllGlobals());

  it("labels each cell for the phone card layout", async () => {
    mockFetch("administrator");
    renderPage();
    const row = (await screen.findByText("Member One")).closest("tr")!;
    expect(row.closest("table")).toHaveClass("jf-table--cards");
    expect(within(row).getByText("member@example.com").closest("td")).toHaveAttribute("data-label", "Email");
    expect(within(row).getByText("@member").closest("td")).toHaveAttribute("data-label", "Username");
    expect(within(row).getByText("2026-01-02").closest("td")).toHaveAttribute("data-label", "Joined");
  });

  it("shows Edit for every user and Remove only for non-administrators", async () => {
    renderPage();

    const adminRow = (await screen.findByText("Admin One")).closest("tr")!;
    expect(within(adminRow).getByRole("link", { name: "Edit" })).toHaveAttribute("href", "/admin/users/admin-1");
    expect(within(adminRow).queryByRole("button", { name: "Remove" })).not.toBeInTheDocument();

    const memberRow = screen.getByText("Member One").closest("tr")!;
    expect(within(memberRow).getByRole("link", { name: "Edit" })).toHaveAttribute("href", "/admin/users/member-1");
    expect(within(memberRow).getByRole("button", { name: "Remove" })).toBeInTheDocument();
  });

  it("does nothing when the removal is not confirmed", async () => {
    const onDelete = vi.fn();
    mockFetch("administrator", onDelete);
    vi.stubGlobal("confirm", vi.fn(() => false));
    const user = userEvent.setup();

    renderPage();

    const memberRow = (await screen.findByText("Member One")).closest("tr")!;
    await user.click(within(memberRow).getByRole("button", { name: "Remove" }));
    expect(onDelete).not.toHaveBeenCalled();
    expect(screen.getByText("Member One")).toBeInTheDocument();
  });

  it("removes the row and shows a notice once confirmed", async () => {
    const onDelete = vi.fn();
    mockFetch("administrator", onDelete);
    vi.stubGlobal("confirm", vi.fn(() => true));
    const user = userEvent.setup();

    renderPage();

    const memberRow = (await screen.findByText("Member One")).closest("tr")!;
    await user.click(within(memberRow).getByRole("button", { name: "Remove" }));

    expect(onDelete).toHaveBeenCalledWith("member-1");
    await waitFor(() => expect(screen.queryByText("Member One")).not.toBeInTheDocument());
    expect(screen.getByText("User removed.")).toBeInTheDocument();
  });
});

describe("UsersPage as an editor", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("shows the roster read-only, with no invite, edit, or remove controls", async () => {
    mockFetch("editor");
    renderPage();

    await screen.findByText("Member One");
    expect(screen.queryByRole("button", { name: "+ Invite user" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Edit" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Remove" })).not.toBeInTheDocument();
  });

  it("links each user's name to their detail page", async () => {
    mockFetch("editor");
    renderPage();

    expect(await screen.findByRole("link", { name: "Member One" })).toHaveAttribute("href", "/admin/users/member-1");
  });

  it("opens the user when the row is clicked", async () => {
    mockFetch("editor");
    const user = userEvent.setup();
    renderPage();

    await user.click(await screen.findByText("member@example.com"));
    expect(await screen.findByText("User detail")).toBeInTheDocument();
  });
});

describe("UsersPage with guest accounts", () => {
  const GUEST = { id: "guest-1", email: "walk-in@example.com", username: "walk-in-abc123", display_name: "Walk In", role: "guest", created_at: "2026-01-03T00:00:00.000Z" };

  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL) => {
        const path = String(input);
        if (path === "/api/auth/me") return jsonResponse({ id: "self", email: "self@example.com", role: "administrator" });
        if (path.startsWith("/api/users?")) {
          const withGuests = new URL(path, "http://x").searchParams.get("guests") === "1";
          return jsonResponse(usersAnswer(withGuests ? [...USERS, GUEST] : USERS, { guests: 1 }));
        }
        return jsonResponse({});
      }),
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  it("hides guests until they are switched on, and says how many there are", async () => {
    renderPage();
    await screen.findByText("Member One");
    expect(screen.queryByText("Walk In")).not.toBeInTheDocument();
    const toggle = screen.getByRole("switch", { name: /Show guests \(1\)/ });
    await userEvent.click(toggle);
    expect(await screen.findByText("Walk In")).toBeInTheDocument();
  });

  it("shows no guest switch when there are no guests", async () => {
    mockFetch("administrator");
    renderPage();
    await screen.findByText("Member One");
    expect(screen.queryByRole("switch")).not.toBeInTheDocument();
  });
});

describe("UsersPage paging and search", () => {
  afterEach(() => vi.unstubAllGlobals());

  function stubPaged(calls: string[]) {
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL) => {
        const path = String(input);
        if (path === "/api/auth/me") return jsonResponse({ id: "self", email: "self@example.com", role: "administrator" });
        if (path.startsWith("/api/users?")) {
          calls.push(path);
          const params = new URL(path, "http://x").searchParams;
          const page = Number(params.get("page"));
          const row = { ...USERS[1]!, id: `member-${page}`, display_name: `Member on page ${page}` };
          return jsonResponse(usersAnswer([row], { total: 120, page }));
        }
        return jsonResponse({});
      }),
    );
  }

  it("asks the server for one page and shows numbered pages with the total", async () => {
    const calls: string[] = [];
    stubPaged(calls);
    const user = userEvent.setup();
    renderPage();

    await screen.findByText("Member on page 1");
    expect(calls[0]).toBe("/api/users?page=1&pageSize=50");
    expect(screen.getByText("1–50 of 120")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Page 3" }));
    expect(await screen.findByText("Member on page 3")).toBeInTheDocument();
    expect(calls.at(-1)).toBe("/api/users?page=3&pageSize=50");
    expect(screen.getByText("101–120 of 120")).toBeInTheDocument();
  });

  it("searches on the server and starts again from page 1", async () => {
    const calls: string[] = [];
    stubPaged(calls);
    const user = userEvent.setup();
    renderPage();

    await screen.findByText("Member on page 1");
    await user.click(screen.getByRole("button", { name: "Page 2" }));
    await screen.findByText("Member on page 2");
    await user.type(screen.getByRole("searchbox"), "ann");
    await waitFor(() => expect(calls.at(-1)).toBe("/api/users?page=1&pageSize=50&q=ann"));
    expect(await screen.findByText("Member on page 1")).toBeInTheDocument();
  });
});

describe("UsersPage with unconfirmed accounts", () => {
  const PENDING = { id: "pending-1", email: "new@example.com", username: "new", display_name: "New Member", role: "subscriber", created_at: "2026-01-04T00:00:00.000Z" };
  const asked: string[] = [];

  beforeEach(() => {
    asked.length = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL) => {
        const path = String(input);
        if (path === "/api/auth/me") return jsonResponse({ id: "self", email: "self@example.com", role: "administrator" });
        if (path.startsWith("/api/users?")) {
          asked.push(path);
          const only = new URL(path, "http://x").searchParams.get("unconfirmed") === "1";
          const pending = { ...PENDING, emailUnconfirmed: true } as unknown as Record<string, string>;
          return jsonResponse(usersAnswer(only ? [pending] : [...USERS, pending], { unconfirmed: 1 }));
        }
        return jsonResponse({});
      }),
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  it("marks an unconfirmed account and filters the list down to them", async () => {
    renderPage();
    const row = (await screen.findByText("New Member")).closest("tr")!;
    expect(within(row).getByText("Unconfirmed")).toBeInTheDocument();
    expect(within(screen.getByText("Member One").closest("tr")!).queryByText("Unconfirmed")).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("switch", { name: /Only unconfirmed accounts \(1\)/ }));
    await waitFor(() => expect(screen.queryByText("Member One")).not.toBeInTheDocument());
    expect(screen.getByText("New Member")).toBeInTheDocument();
    expect(asked.at(-1)).toContain("unconfirmed=1");
  });
});
