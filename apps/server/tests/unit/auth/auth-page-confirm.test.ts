// SPDX-License-Identifier: MIT
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * The site sign-in page's part in member email confirmation (#413): it sends
 * the token from a confirm link and removes it from the address bar, and it
 * offers a new link when sign-in is refused because the email is unconfirmed.
 */

type Answer = { ok: boolean; status?: number; body: Record<string, unknown> };

async function loginPage(search: string, answers: Record<string, Answer>) {
  window.history.replaceState(null, "", `/login${search}`);
  document.cookie = "jf_csrf=token-1";
  document.body.innerHTML = `<form class="jf-auth-form__form" data-jf-auth="login" novalidate>
    <p class="jf-auth-form__message" role="alert" hidden></p>
    <input name="email" type="email" value="new@example.com"><input name="password" type="password" value="a-long-enough-passphrase-1">
    <div class="jf-auth-form__totp" hidden><label for="jf-auth-totp">Authentication code</label><input id="jf-auth-totp" name="totp"></div>
    <button type="submit">Sign in</button></form>`;
  const fetch = vi.fn(async (url: string) => {
    const answer = answers[url] ?? { ok: true, body: {} };
    return { ok: answer.ok, status: answer.status ?? (answer.ok ? 200 : 400), json: async () => answer.body };
  });
  vi.stubGlobal("fetch", fetch);
  vi.resetModules();
  const script = "../../../public-scripts/src/auth.ts";
  await import(script);
  const message = () => document.querySelector<HTMLElement>(".jf-auth-form__message")!;
  return { fetch, message };
}

const bodyOf = (call: unknown[]) => JSON.parse(String((call[1] as { body: string }).body));

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

describe("site sign-in page: email confirmation", () => {
  it("sends the confirm token, removes it from the address bar and says it worked", async () => {
    const { fetch, message } = await loginPage("?confirm=abcdefghijklmnopqrstuvwxyz0123456789&next=%2Faccount", {
      "/api/auth/email/confirm": { ok: true, body: { ok: true } },
    });
    expect(window.location.search).toBe("?next=%2Faccount");
    await vi.waitFor(() => expect(message().textContent).toBe("Your email address is confirmed. You can sign in now."));
    const call = fetch.mock.calls.find(([url]) => url === "/api/auth/email/confirm")!;
    expect(bodyOf(call)).toEqual({ token: "abcdefghijklmnopqrstuvwxyz0123456789" });
    expect(message().dataset.tone).toBe("success");
  });

  it("shows the server's answer for a bad link", async () => {
    const { message } = await loginPage("?confirm=used-token-used-token-used", {
      "/api/auth/email/confirm": { ok: false, body: { error: "This confirmation link is invalid or has expired. Sign in to get a new one.", code: "confirm_link_invalid" } },
    });
    await vi.waitFor(() => expect(message().textContent).toContain("invalid or has expired"));
    expect(message().dataset.tone).toBe("error");
  });

  it("sends nothing without a confirm link", async () => {
    const { fetch } = await loginPage("", {});
    expect(fetch.mock.calls.some(([url]) => url === "/api/auth/email/confirm")).toBe(false);
  });

  it("offers a new link when sign-in is refused for an unconfirmed email", async () => {
    const { fetch, message } = await loginPage("", {
      "/api/auth/login": { ok: false, status: 403, body: { error: "Confirm your email address first. Open the link we sent you, or ask for a new one.", code: "email_unconfirmed" } },
      "/api/auth/email/confirm/resend": { ok: true, body: { ok: true } },
    });
    document.querySelector("form")!.dispatchEvent(new Event("submit", { cancelable: true }));
    const resend = await vi.waitFor(() => {
      const found = document.querySelector<HTMLButtonElement>("[data-jf-auth-resend]");
      expect(found).not.toBeNull();
      return found!;
    });
    expect(message().textContent).toContain("Confirm your email address first");
    resend.click();
    await vi.waitFor(() => expect(message().textContent).toContain("a new link is on its way"));
    const call = fetch.mock.calls.find(([url]) => url === "/api/auth/email/confirm/resend")!;
    expect(bodyOf(call)).toEqual({ email: "new@example.com" });
  });

  it("does not offer a new link for a wrong password", async () => {
    await loginPage("", { "/api/auth/login": { ok: false, status: 401, body: { error: "Invalid email or password" } } });
    document.querySelector("form")!.dispatchEvent(new Event("submit", { cancelable: true }));
    await vi.waitFor(() => expect(document.querySelector(".jf-auth-form__message")!.textContent).toBe("Invalid email or password"));
    expect(document.querySelector("[data-jf-auth-resend]")).toBeNull();
  });
});
