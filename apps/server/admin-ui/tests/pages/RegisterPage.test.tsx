import { render } from "../helpers/render";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import RegisterPage from "../../src/pages/RegisterPage";

function jsonResponse(body: unknown, status = 200): Promise<Response> {
  return Promise.resolve({ ok: status >= 200 && status < 300, status, json: async () => body } as Response);
}

describe("RegisterPage", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input);
        if (path === "/api/auth/registration") return jsonResponse({ enabled: true, formToken: "token" });
        if (path === "/api/auth/password/forgot") return jsonResponse({ enabled: true });
        if (path === "/api/auth/register" && init?.method === "POST") return jsonResponse({ ok: true, emailed: true }, 202);
        return jsonResponse({});
      }),
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /** The email belongs to a guest account (an earlier booking or order): the server mails the claim link. */
  it("tells the person to open the emailed link instead of signing them in", async () => {
    render(<MemoryRouter><RegisterPage /></MemoryRouter>);
    await userEvent.type(await screen.findByLabelText(/^Email/), "guest@example.com");
    await userEvent.type(screen.getByLabelText(/^Username/), "guesty");
    await userEvent.type(screen.getByLabelText(/^Password/), "a-long-enough-passphrase");
    await userEvent.click(screen.getByRole("button", { name: /Create account/ }));
    expect(await screen.findByRole("status")).toHaveTextContent("We sent a link to that email address.");
    expect(screen.queryByRole("button", { name: /Create account/ })).not.toBeInTheDocument();
  });
});
