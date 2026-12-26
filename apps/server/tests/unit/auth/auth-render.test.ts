// SPDX-License-Identifier: MIT
import { createBlockRegistrySync } from "@justflows/blocks";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const settings = vi.hoisted(() => ({ usersCanRegister: false, passwordResetEnabled: true }));
const captcha = vi.hoisted(() => ({ provider: "none" as string, siteKey: "", secret: "" }));
vi.mock("../../../src/lib/settings/general-settings.js", () => ({ getGeneralSettings: async () => settings }));
vi.mock("../../../src/lib/comments/comments-settings.js", () => ({
  getCommentSettings: async () => ({
    captchaProvider: captcha.provider,
    captchaSiteKey: captcha.siteKey,
    captchaSecretKey: captcha.secret,
    captchaScoreThreshold: 0.5,
  }),
}));

const social = vi.hoisted(() => ({ providers: [] as Array<{ id: string; name: string }>, createAccounts: false }));
vi.mock("../../../src/lib/settings/site-settings.js", () => ({ getSiteId: async () => "site-1" }));
vi.mock("../../../src/lib/auth/social-login.js", () => ({
  readySocialProviders: async () => social.providers,
  getSocialSettings: async () => ({ createAccounts: social.createAccounts, providers: [] }),
}));

const { renderAuthBlocks } = await import("../../../src/lib/auth/auth-render.js");

const registry = createBlockRegistrySync();
const block = (form: string, props: Record<string, unknown> = {}) => registry.renderNode({ type: "core.auth-form", props: { form, ...props } });

describe("renderAuthBlocks", () => {
  beforeEach(() => {
    settings.usersCanRegister = false;
    settings.passwordResetEnabled = true;
    captcha.provider = "none";
    captcha.siteKey = "";
    captcha.secret = "";
    vi.stubEnv("APP_SECRET", "test-secret-that-is-at-least-32-characters-long");
    social.providers = [];
    social.createAccounts = false;
  });
  afterEach(() => vi.unstubAllEnvs());

  it.each([
    ["login", 'autocomplete="current-password"'],
    ["register", 'name="username"'],
    ["forgot-password", 'type="email"'],
    ["reset-password", 'name="confirm"'],
  ])("renders the %s form", async (form, marker) => {
    settings.usersCanRegister = true;
    const html = await renderAuthBlocks(block(form));
    expect(html).toContain(`data-jf-auth="${form}"`);
    expect(html).toContain(marker);
  });
  it("asks for the password twice on the register form", async () => {
    settings.usersCanRegister = true;
    const html = await renderAuthBlocks(block("register"));
    expect(html).toContain('<label for="jf-auth-password-confirm">Confirm password</label>');
    expect(html).toMatch(/id="jf-auth-password-confirm" name="confirm" type="password" autocomplete="new-password"[^>]*required/);
  });
  it.each(["login", "register", "forgot-password", "reset-password"])("never links to or names the admin on %s", async (form) => {
    settings.usersCanRegister = true;
    expect(await renderAuthBlocks(block(form))).not.toMatch(/admin/i);
  });
  it("links only to the flows the site has switched on", async () => {
    const html = await renderAuthBlocks(block("login"));
    expect(html).toContain('href="/forgot-password"');
    expect(html).not.toContain('href="/register"');
    settings.usersCanRegister = true;
    expect(await renderAuthBlocks(block("login", { showLinks: false }))).not.toContain("<a ");
  });
  it("shows a notice instead of a form for a flow that is switched off", async () => {
    settings.passwordResetEnabled = false;
    expect(await renderAuthBlocks(block("register"))).not.toContain("<form");
    expect(await renderAuthBlocks(block("forgot-password"))).not.toContain("<form");
  });
  it("renders a single form per page", async () => {
    expect((await renderAuthBlocks(block("login") + block("login"))).match(/<form/g)).toHaveLength(1);
  });
  it("leaves pages without the block untouched", async () => {
    expect(await renderAuthBlocks("<p>Hi</p>")).toBe("<p>Hi</p>");
  });
  it("embeds a single-use token and a honeypot on the registration form", async () => {
    settings.usersCanRegister = true;
    const html = await renderAuthBlocks(block("register"));
    expect(html).toContain('name="formToken"');
    expect(html).toContain('name="website_url"');
    expect(html).toContain("jf-auth-form__hp");
    expect(html).not.toContain("cf-turnstile");
  });
  it("asks for the Discussion CAPTCHA on the registration form when one is configured", async () => {
    settings.usersCanRegister = true;
    captcha.provider = "turnstile";
    captcha.siteKey = "site-key";
    captcha.secret = "secret-key";
    const html = await renderAuthBlocks(block("register"));
    expect(html).toContain("cf-turnstile");
    expect(html).toContain('data-sitekey="site-key"');
    expect(html).toContain('data-jf-captcha="turnstile"');
    expect(html).toContain('data-captcha-field="cf-turnstile-response"');
  });
  it("offers social sign-in on the sign-in page, and on registration only when it creates accounts", async () => {
    settings.usersCanRegister = true;
    expect(await renderAuthBlocks(block("login"))).not.toContain("data-jf-social");
    social.providers = [{ id: "google", name: "Google" }, { id: "apple", name: "Apple" }];
    const login = await renderAuthBlocks(block("login"));
    expect(login).toContain('<div class="jf-auth-form__social" data-jf-social hidden>');
    expect(login).toContain('data-jf-social-provider="google">Continue with Google</button>');
    expect(login).toContain('data-jf-social-provider="apple">Continue with Apple</button>');
    expect(await renderAuthBlocks(block("register"))).not.toContain("data-jf-social");
    social.createAccounts = true;
    expect(await renderAuthBlocks(block("register"))).toContain('data-jf-social-provider="google"');
    expect(await renderAuthBlocks(block("forgot-password"))).not.toContain("data-jf-social");
  });
});
