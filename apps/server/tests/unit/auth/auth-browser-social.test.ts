// SPDX-License-Identifier: MIT
// @vitest-environment jsdom
import { createBlockRegistrySync } from "@justflows/blocks";
import { afterEach, describe, expect, it, vi } from "vitest";

/** The member sign-in page's social buttons and answers (#175), as /js/auth.js runs them. */
const social = vi.hoisted(() => ({ providers: [{ id: "google", name: "Google" }] }));
vi.mock("../../../src/lib/settings/general-settings.js", () => ({ getGeneralSettings: async () => ({ usersCanRegister: false, passwordResetEnabled: true }) }));
vi.mock("../../../src/lib/settings/site-settings.js", () => ({ getSiteId: async () => "site-1" }));
vi.mock("../../../src/lib/auth/social-login.js", () => ({
  readySocialProviders: async () => social.providers,
  getSocialSettings: async () => ({ createAccounts: true, providers: [] }),
}));

const { renderAuthBlocks } = await import("../../../src/lib/auth/auth-render.js");
const registry = createBlockRegistrySync();

async function loginPage(search: string, answer: (url: string, body: unknown) => { ok?: boolean; data: unknown }) {
  document.body.innerHTML = await renderAuthBlocks(registry.renderNode({ type: "core.auth-form", props: { form: "login" } }));
  document.cookie = "jf_csrf=token";
  window.history.replaceState(null, "", `/login${search}`);
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    const reply = answer(String(url), init?.body ? JSON.parse(String(init.body)) : undefined);
    return { ok: reply.ok ?? true, status: reply.ok === false ? 401 : 200, json: async () => reply.data };
  });
  vi.stubGlobal("fetch", fetch);
  vi.resetModules();
  const script = "../../../public-scripts/src/auth.ts";
  await import(script);
  const message = () => document.querySelector<HTMLElement>(".jf-auth-form__message")!;
  return { fetch, message };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

describe("social sign-in on the member sign-in page", () => {
  it("shows the buttons and sends the visitor to the provider", async () => {
    const { fetch } = await loginPage("", (url) => ({ data: url.endsWith("/start") ? { url: "https://accounts.google.com/auth" } : {} }));
    const box = document.querySelector<HTMLElement>("[data-jf-social]")!;
    expect(box.hidden).toBe(false);
    box.querySelector<HTMLButtonElement>('[data-jf-social-provider="google"]')!.click();
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/auth/oidc/social/google/start", expect.objectContaining({ method: "POST" })));
    expect(JSON.parse(String(fetch.mock.calls.find(([url]) => url.endsWith("/start"))![1]!.body))).toEqual({ intent: "signin" });
  });

  it("explains an existing account and takes the answer off the address bar", async () => {
    const { message } = await loginPage("?social=exists", () => ({ data: {} }));
    expect(message().textContent).toContain("An account with this email already exists");
    expect(message().hidden).toBe(false);
    expect(window.location.search).toBe("");
  });

  it("asks only for the second factor, then finishes the pending sign-in", async () => {
    const { fetch, message } = await loginPage("?social=verify", (url, body) => {
      if (url === "/api/auth/oidc/pending") return { data: { totpAccepted: true } };
      if (url === "/api/auth/oidc/complete") return (body as { totp?: string }).totp === "123456" ? { data: { ok: true, redirectTo: "/shop/basket" } } : { ok: false, data: { error: "That code is not valid" } };
      return { data: {} };
    });
    await vi.waitFor(() => expect(message().textContent).toBe("Confirm it is you to finish signing in."));
    const form = document.querySelector<HTMLFormElement>("form[data-jf-auth]")!;
    expect((form.elements.namedItem("email") as HTMLInputElement).hidden).toBe(true);
    expect((form.elements.namedItem("password") as HTMLInputElement).required).toBe(false);
    expect(document.querySelector<HTMLElement>(".jf-auth-form__totp")!.hidden).toBe(false);
    expect(document.querySelector<HTMLElement>("[data-jf-social]")!.hidden).toBe(true);
    (form.elements.namedItem("totp") as HTMLInputElement).value = "123456";
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/auth/oidc/complete", expect.objectContaining({ body: JSON.stringify({ totp: "123456" }) })));
    expect(fetch.mock.calls.some(([url]) => url === "/api/auth/login")).toBe(false);
  });
});
