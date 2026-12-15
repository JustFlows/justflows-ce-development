// SPDX-License-Identifier: MIT
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import AuditLogPage from "../../../../src/pages/admin/security/AuditLogPage";

vi.mock("../../../../src/i18n/I18nProvider", () => ({ useT: () => ({ t: (key: string) => key, locale: "en" }) }));

function entry(id: string) {
  return { id, occurredAt: "2026-12-15 10:00:00", action: "auth.login", outcome: "success", actorEmail: null, actorRole: null, target: null, ip: null, detail: null };
}

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string | URL | Request) => {
      const params = new URL(String(url), "http://x").searchParams;
      const page = Number(params.get("page") ?? 1);
      return new Response(
        JSON.stringify({ entries: [entry(`e${page}`)], actions: ["auth.login"], view: "all", total: 120, page, pageSize: 50 }),
      );
    }),
  );
});

describe("AuditLogPage", () => {
  it("asks for numbered pages and moves between them", async () => {
    const user = userEvent.setup();
    render(<MemoryRouter><AuditLogPage /></MemoryRouter>);
    expect(await screen.findByRole("navigation", { name: "pagination.label" })).toBeInTheDocument();
    expect(String(vi.mocked(fetch).mock.calls[0]![0])).toContain("page=1&pageSize=50");
    /** The mocked t() drops values, so every number button is "pagination.page"; the second is page 2. */
    await user.click(screen.getAllByRole("button", { name: "pagination.page" })[1]!);
    await vi.waitFor(() => expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes("page=2&"))).toBe(true));
  });

  it("goes back to page 1 when the action filter changes", async () => {
    const user = userEvent.setup();
    render(<MemoryRouter><AuditLogPage /></MemoryRouter>);
    await screen.findByRole("navigation", { name: "pagination.label" });
    await user.click(screen.getByRole("button", { name: /pagination.next/ }));
    await vi.waitFor(() => expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes("page=2&"))).toBe(true));
    await user.selectOptions(screen.getByLabelText("security.audit.filterLabel"), "auth.login");
    await vi.waitFor(() => {
      const last = String(vi.mocked(fetch).mock.calls.at(-1)![0]);
      expect(last).toContain("page=1&");
      expect(last).toContain("action=auth.login");
    });
  });
});
