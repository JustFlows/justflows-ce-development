import { render } from "../../../helpers/render";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SessionProvider } from "@components/SessionProvider";
import SettingsPage from "../../../../src/pages/admin/settings/SettingsPage";

function jsonResponse(body: unknown, status = 200): Promise<Response> {
  return Promise.resolve({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response);
}

const SETTINGS = {
  site_name: "My Site",
  site_url: "https://example.com",
  admin_email: "admin@example.com",
  default_role: "subscriber",
  site_language: "en",
  languages: [],
  timezone: "UTC",
  timezones: ["UTC"],
  date_format: "F j, Y",
  time_format: "g:i a",
  start_of_week: 1,
  posts_per_page: 10,
  site_public: true,
  public_api_enabled: true,
  discourage_search_engines: false,
};

const saved: unknown[] = [];

function mockFetch(role: string, installationRoot?: boolean, disabledFeatures?: string[]): void {
  saved.length = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (path === "/api/auth/me") return jsonResponse({ id: "self", email: "self@example.com", role, installationRoot, disabledFeatures });
      if (path === "/api/settings" && init?.method && init.method !== "GET") {
        saved.push(JSON.parse(String(init.body)));
        return jsonResponse(SETTINGS);
      }
      if (path === "/api/settings") return jsonResponse(SETTINGS);
      return jsonResponse({});
    }),
  );
}

function renderPage() {
  return render(
    <SessionProvider>
      <SettingsPage />
    </SessionProvider>,
  );
}

describe("SettingsPage as an administrator", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("shows an enabled Save Changes button", async () => {
    mockFetch("administrator");
    renderPage();

    expect(await screen.findByDisplayValue("My Site")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save Changes" })).toBeEnabled();
  });
});

describe("SettingsPage as an editor", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("shows the form read-only, with no Save Changes button", async () => {
    mockFetch("editor");
    renderPage();

    const siteName = await screen.findByDisplayValue("My Site");
    expect(siteName).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Save Changes" })).not.toBeInTheDocument();
  });
});

describe("News from Justflows switch", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("is on by default on the installation root, and saves when turned off", async () => {
    mockFetch("administrator", true);
    renderPage();
    const toggle = await screen.findByRole("checkbox", { name: "Show news and offers from Justflows on Home" });
    expect(toggle).toBeChecked();
    expect(toggle).toHaveAttribute("id", "jf-justflows-news");
    fireEvent.click(toggle);
    fireEvent.click(screen.getByRole("button", { name: "Save Changes" }));
    await waitFor(() => expect(saved.some((body) => (body as { justflows_news?: boolean }).justflows_news === false)).toBe(true));
  });

  it("offers the root a switch for the installation's other sites, on by default", async () => {
    mockFetch("administrator", true);
    renderPage();
    expect(await screen.findByRole("checkbox", { name: "Allow installing beta plugins and themes from the Marketplace" })).toBeInTheDocument();
    const toggle = await screen.findByRole("checkbox", { name: "Show news on the other sites of this installation" });
    expect(toggle).toBeChecked();
    fireEvent.click(toggle);
    fireEvent.click(screen.getByRole("button", { name: "Save Changes" }));
    await waitFor(() =>
      expect(saved.some((body) => (body as { justflows_news_subsites?: boolean }).justflows_news_subsites === false)).toBe(true),
    );
  });

  it("is not offered on a subsite, and a subsite never sends either switch", async () => {
    mockFetch("administrator", false);
    renderPage();
    await screen.findByDisplayValue("My Site");
    expect(screen.queryByRole("checkbox", { name: "Show news and offers from Justflows on Home" })).toBeNull();
    expect(screen.queryByRole("checkbox", { name: "Show news on the other sites of this installation" })).toBeNull();
    expect(screen.queryByRole("checkbox", { name: "Allow installing beta plugins and themes from the Marketplace" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Save Changes" }));
    await waitFor(() => expect(saved.length).toBeGreaterThan(0));
    for (const key of ["justflows_news", "justflows_news_subsites", "marketplace_allow_beta"]) {
      expect(saved.every((body) => !(key in (body as object))), key).toBe(true);
    }
  });
});

describe("SettingsPage sections a website switched off (#408)", () => {
  afterEach(() => vi.unstubAllGlobals());

  const SECTIONS = ["Outgoing mail", "Membership", "Site visibility", "Search engines", "Reading", "Discussion", "Delete website"];

  it("shows every section while its switch is on", async () => {
    mockFetch("administrator", false);
    renderPage();
    expect(await screen.findByDisplayValue("My Site")).toBeInTheDocument();
    for (const title of SECTIONS) expect(await screen.findByRole("heading", { name: title }), title).toBeInTheDocument();
  });

  it("hides each switched-off section and keeps the rest", async () => {
    mockFetch("administrator", false, [
      "feature.mail", "feature.mailLog", "feature.membership", "feature.siteVisibility",
      "feature.searchEngines", "feature.reading", "feature.comments", "feature.deleteWebsite",
    ]);
    renderPage();
    expect(await screen.findByDisplayValue("My Site")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("heading", { name: "Membership" })).not.toBeInTheDocument());
    for (const title of [...SECTIONS, "Email delivery log", "Spam protection"]) {
      expect(screen.queryByRole("heading", { name: title }), title).not.toBeInTheDocument();
    }
    expect(screen.getByRole("button", { name: "Save Changes" })).toBeEnabled();
  });
});

/** The "Remove unconfirmed accounts after (days)" field under Membership (#415). */
describe("Remove unconfirmed accounts field", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    Object.assign(SETTINGS, { members_confirm_email: undefined, members_remove_unconfirmed_days: undefined });
  });

  it("is hidden while members do not confirm their email", async () => {
    mockFetch("administrator");
    renderPage();
    await screen.findByDisplayValue("My Site");
    expect(screen.queryByLabelText("Remove unconfirmed accounts after (days)")).toBeNull();
  });

  it("shows the stored value once confirmation is on, and saves a clamped whole number", async () => {
    Object.assign(SETTINGS, { members_confirm_email: true, members_remove_unconfirmed_days: 30 });
    mockFetch("administrator");
    renderPage();
    const field = await screen.findByLabelText("Remove unconfirmed accounts after (days)");
    expect(field).toHaveValue(30);
    fireEvent.change(field, { target: { value: "900" } });
    fireEvent.click(screen.getByRole("button", { name: "Save Changes" }));
    await waitFor(() => expect(saved.length).toBeGreaterThan(0));
    expect((saved.at(-1) as { members_remove_unconfirmed_days?: number }).members_remove_unconfirmed_days).toBe(365);
  });

  it("appears when confirmation is switched on, and sends 0 by default", async () => {
    mockFetch("administrator");
    renderPage();
    fireEvent.click(await screen.findByRole("checkbox", { name: "Members confirm their email before they can sign in" }));
    expect(screen.getByLabelText("Remove unconfirmed accounts after (days)")).toHaveValue(0);
    fireEvent.click(screen.getByRole("button", { name: "Save Changes" }));
    await waitFor(() => expect(saved.length).toBeGreaterThan(0));
    expect((saved.at(-1) as { members_remove_unconfirmed_days?: number }).members_remove_unconfirmed_days).toBe(0);
  });
});
