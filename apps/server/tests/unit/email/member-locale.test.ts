// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it, vi } from "vitest";

process.env.APP_SECRET = "test-secret-that-is-at-least-32-characters-long";

/** The site has only English; a template row exists only where a test puts one. */
let activeLocales = ["en"];
let rows: Array<{ locale: string; subject: string }> = [];
vi.mock("../../../src/lib/database/db.js", () => ({
  getDb: async () => ({
    query: async (sql: string, params: unknown[] = []) => {
      if (/FROM email_template_versions/i.test(sql)) {
        const row = rows.find((item) => item.locale === params[2]);
        return row ? [{ id: "r", template_key: params[1], owner: "core", locale: row.locale, version: 3, status: "published", enabled: 1, sender_name: null, reply_to_policy: "global", subject: row.subject, preheader: "", html_content: "<p>{{action_url}}</p>", text_content: "{{action_url}}", created_at: "", published_at: "" }] : [];
      }
      return [];
    },
    run: async () => ({}),
  }),
}));
vi.mock("../../../src/lib/i18n/languages-db.js", () => ({
  getActiveLocaleCodes: async () => activeLocales,
  getDefaultLocale: async () => activeLocales[0],
}));
vi.mock("../../../src/lib/email/email-asset-url.js", () => ({ emailSiteOrigin: async () => "https://site.example", withAbsoluteLogos: (design: unknown) => design }));

const { renderEmailTemplate, templateMailLocale } = await import("../../../src/lib/email/email-templates.js");
const { runWithFrontendLinks } = await import("../../../src/lib/auth/frontend-shoppers.js");

const values = { site_name: "Shop", display_name: "", action_url: "https://shop.example/account?action=confirm-email&token=t&locale=nl-NL" };

beforeEach(() => {
  activeLocales = ["en"];
  rows = [];
});

describe("templateMailLocale", () => {
  it("follows the shopper only for member emails during a frontend client's request", () => {
    expect(templateMailLocale("core.password-reset")).toBeUndefined();
    runWithFrontendLinks("https://shop.example/account", () => {
      expect(templateMailLocale("core.password-reset")).toBe("nl-NL");
      expect(templateMailLocale("core.admin-notification")).toBeUndefined();
      expect(templateMailLocale("core.password-reset", "en")).toBe("en");
    }, "nl-NL");
  });
});

describe("renderEmailTemplate in a member's language", () => {
  it("uses the built-in Dutch text and Dutch durations when the site has no Dutch of its own", async () => {
    const out = await renderEmailTemplate({ siteId: "s", key: "core.registration-confirm", locale: "nl-NL", values, durations: { expiration: 3 * 24 * 60 } });
    expect(out.subject).toBe("Bevestig je e-mailadres voor Shop");
    expect(out.text).toContain("Deze link verloopt over 3 dagen.");
    expect(out.text.startsWith("Hallo,")).toBe(true);
    expect(out.locale).toBe("nl");
  });

  it("uses the site's English for an English shopper, with English durations", async () => {
    const out = await renderEmailTemplate({ siteId: "s", key: "core.registration-confirm", locale: "en-NL", values: { ...values, display_name: "Sam" }, durations: { expiration: 3 * 24 * 60 } });
    expect(out.subject).toBe("Confirm your email for Shop");
    expect(out.text).toContain("This link expires in 3 days.");
    expect(out.locale).toBe("en");
  });

  it("uses the site's own text in the closest site language", async () => {
    activeLocales = ["en", "nl-NL"];
    rows = [{ locale: "nl-NL", subject: "Eigen tekst van de site" }];
    const out = await renderEmailTemplate({ siteId: "s", key: "core.registration-confirm", locale: "nl", values });
    expect(out.subject).toBe("Eigen tekst van de site");
    expect(out.locale).toBe("nl-NL");
  });

  it("keeps the site default without a language", async () => {
    const out = await renderEmailTemplate({ siteId: "s", key: "core.registration-confirm", values: { ...values, display_name: "Sam" } });
    expect(out.subject).toBe("Confirm your email for Shop");
    expect(out.locale).toBe("en");
  });
});
