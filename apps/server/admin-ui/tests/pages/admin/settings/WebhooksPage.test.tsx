import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import WebhooksPage from "../../../../src/pages/admin/settings/WebhooksPage";

vi.mock("../../../../src/i18n/I18nProvider", () => ({
  useT: () => ({
    t: (key: string, vars?: Record<string, string | number>) =>
      key === "webhooks.selectedEvents" ? `${vars?.count} events selected` : key,
    locale: "en",
  }),
}));

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/deliveries/history")) {
        return new Response(JSON.stringify({ deliveries: [] }), { status: 200 });
      }
      return new Response(
        JSON.stringify({
          endpoints: [],
          eventTypes: ["content.published", "user.created", "plugin.installed", "core.updated"],
        }),
        { status: 200 },
      );
    }),
  );
});

describe("WebhooksPage", () => {
  it("uses a dropdown multi-select and shows selected event chips", async () => {
    const user = userEvent.setup();
    render(<WebhooksPage />);

    await screen.findByRole("heading", { name: "webhooks.title" });
    const selector = screen.getByText("webhooks.chooseEvents");
    await user.click(selector);
    await user.click(screen.getByRole("checkbox", { name: "user.created" }));
    await user.click(screen.getByRole("checkbox", { name: "plugin.installed" }));

    expect(screen.getByText("2 events selected")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "user.created ×" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "plugin.installed ×" })).toBeInTheDocument();
  });

  it("selects and clears every event from the dropdown", async () => {
    const user = userEvent.setup();
    render(<WebhooksPage />);
    await screen.findByRole("heading", { name: "webhooks.title" });
    await user.click(screen.getByText("webhooks.chooseEvents"));
    await user.click(screen.getByRole("button", { name: "webhooks.selectAll" }));
    await waitFor(() => expect(screen.getByText("4 events selected")).toBeInTheDocument());
    await user.click(screen.getByRole("button", { name: "webhooks.clear" }));
    expect(screen.getByText("webhooks.chooseEvents")).toBeInTheDocument();
  });

  it("shows the delivery history in numbered pages", async () => {
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/deliveries/history")) {
        const page = Number(new URL(url, "http://x").searchParams.get("page") ?? 1);
        const delivery = { id: `d${page}`, endpoint_id: "e1", endpoint_name: `Hook ${page}`, event: "user.created", status: "delivered", attempt_count: 1, response_status: 200, error: null, created_at: "2026-12-15" };
        return new Response(JSON.stringify({ deliveries: [delivery], total: 120, page, pageSize: 50 }), { status: 200 });
      }
      return new Response(JSON.stringify({ endpoints: [], eventTypes: [] }), { status: 200 });
    });
    const user = userEvent.setup();
    render(<WebhooksPage />);
    expect(await screen.findByText("Hook 1")).toBeInTheDocument();
    expect(vi.mocked(fetch).mock.calls.map(([url]) => String(url))).toContain("/api/webhooks/deliveries/history?page=1&pageSize=50");
    const pager = screen.getByRole("navigation", { name: "webhooks.deliveries" });
    await user.click(within(pager).getByRole("button", { name: /pagination.next/ }));
    expect(await screen.findByText("Hook 2")).toBeInTheDocument();
  });
});
