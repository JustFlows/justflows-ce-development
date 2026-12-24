import { describe, expect, it } from "vitest";
import { DEFAULT_EMAIL_DESIGN, closestSiteLocale, defaultEmailTemplateContent, formatDuration, isMemberTemplate, listEmailTemplateDefinitions, previewValues, renderEmailSource } from "../../../src/lib/email/email-templates.js";

describe("system email templates", () => {
  it("publishes a typed core registry", () => {
    const definitions = listEmailTemplateDefinitions();
    expect(definitions.map((item) => item.key)).toContain("core.password-reset");
    expect(definitions.map((item) => item.key)).toContain("core.two-factor-disabled");
    expect(definitions.map((item) => item.key)).toEqual(expect.arrayContaining(["core.data-address-confirmation", "core.data-request-admin"]));
    expect(definitions.every((item) => item.variables.length > 0)).toBe(true);
  });

  it("ships a default registration confirm email next to the welcome email (#413)", () => {
    const definitions = listEmailTemplateDefinitions();
    const confirm = definitions.find((item) => item.key === "core.registration-confirm")!;
    expect(confirm.label).toBe("Confirm your registration");
    expect(confirm.platformOnly).toBeUndefined();
    expect(definitions.find((item) => item.key === "core.account-created")!.platformOnly).toBeUndefined();
    const output = renderEmailSource({ key: confirm.key, values: { ...previewValues(confirm), action_url: "https://shop.example/account?action=confirm-email&token=abc", expiration: "3 days" }, source: confirm.defaults, design: DEFAULT_EMAIL_DESIGN });
    expect(output.errors).toEqual([]);
    expect(output.html).toContain('href="https://shop.example/account?action=confirm-email&amp;token=abc"');
    expect(output.text).toContain("This link expires in 3 days.");
  });

  it("escapes text variables and rejects unsafe action URLs", () => {
    const definition = listEmailTemplateDefinitions().find((item) => item.key === "core.password-reset")!;
    const output = renderEmailSource({ key: definition.key, values: { ...previewValues(definition), display_name: '<img src=x onerror="alert(1)">', action_url: "javascript:alert(1)" }, source: definition.defaults, design: DEFAULT_EMAIL_DESIGN });
    expect(output.html).not.toContain("<img src=x");
    expect(output.html).not.toContain("javascript:");
    expect(output.html).toContain("&lt;img");
  });

  it("reports unknown and missing variables before publication", () => {
    const definition = listEmailTemplateDefinitions().find((item) => item.key === "core.password-reset")!;
    const output = renderEmailSource({ key: definition.key, values: {}, source: { ...definition.defaults, subject: "{{unknown}}" }, design: DEFAULT_EMAIL_DESIGN });
    expect(output.errors).toContain("Unknown variable: unknown");
    expect(output.errors).toContain("Missing required variable: site_name");
  });

  it("keeps the owned-sites list on separate lines and escapes site names", () => {
    const definition = listEmailTemplateDefinitions().find((item) => item.key === "core.owned-sites")!;
    expect(definition.platformOnly).toBe(true);
    const site_list = "Shop <b>: https://shop.example.com\nBlog: https://blog.example.com";
    const output = renderEmailSource({ key: definition.key, values: { ...previewValues(definition), site_list }, source: definition.defaults, design: DEFAULT_EMAIL_DESIGN });
    expect(output.errors).toEqual([]);
    expect(output.html).toContain("Shop &lt;b&gt;: https://shop.example.com<br>Blog: https://blog.example.com");
    expect(output.text).toContain(site_list);
    expect(definition.variables.map((item) => item.key)).not.toContain("action_url");
    expect(`${output.html}${output.text}`).not.toMatch(/\/account|manage your sites|href=/i);
  });
});

describe("member emails in the member's language (#417)", () => {
  const definition = (key: string) => listEmailTemplateDefinitions().find((item) => item.key === key)!;

  it("finds the closest site language: the same tag, then the same language", () => {
    expect(closestSiteLocale("en-NL", ["nl-NL", "en-NL"])).toBe("en-NL");
    expect(closestSiteLocale("EN-nl", ["nl", "en-nl"])).toBe("en-nl");
    expect(closestSiteLocale("en-NL", ["nl", "en"])).toBe("en");
    expect(closestSiteLocale("en-NL", ["nl", "en-GB"])).toBe("en-GB");
    expect(closestSiteLocale("de-DE", ["nl", "en"])).toBeNull();
  });

  it("writes durations in the email's language, in the largest whole unit", () => {
    expect(formatDuration(3 * 24 * 60, "en")).toBe("3 days");
    expect(formatDuration(3 * 24 * 60, "nl-NL")).toBe("3 dagen");
    expect(formatDuration(60, "en-NL")).toBe("1 hour");
    expect(formatDuration(90, "nl")).toBe("90 minuten");
    expect(formatDuration(30, "not a tag")).toBe("30 minutes");
  });

  it("ships Dutch texts for the member account emails, for nl and any nl- tag", () => {
    for (const key of ["core.registration-confirm", "core.account-created", "core.password-reset", "core.password-changed"]) {
      const item = definition(key);
      expect(defaultEmailTemplateContent(item, "nl").subject).not.toBe(item.defaults.subject);
      expect(defaultEmailTemplateContent(item, "nl-NL")).toBe(defaultEmailTemplateContent(item, "nl"));
      expect(defaultEmailTemplateContent(item, "en-NL")).toBe(item.defaults);
      const output = renderEmailSource({ key, values: { ...previewValues(item), expiration: "3 dagen" }, source: defaultEmailTemplateContent(item, "nl"), design: DEFAULT_EMAIL_DESIGN });
      expect(output.errors).toEqual([]);
    }
    const confirm = renderEmailSource({ key: "core.registration-confirm", values: { ...previewValues(definition("core.registration-confirm")), expiration: "3 dagen" }, source: defaultEmailTemplateContent(definition("core.registration-confirm"), "nl"), design: DEFAULT_EMAIL_DESIGN });
    expect(confirm.subject).toBe("Bevestig je e-mailadres voor Acme Studio");
    expect(confirm.text).toContain("Deze link verloopt over 3 dagen.");
  });

  it("greets a member without a name or username in the welcome email", () => {
    for (const locale of ["en", "nl"]) {
      const item = definition("core.account-created");
      const output = renderEmailSource({ key: item.key, values: { ...previewValues(item), display_name: "", username: "" }, source: defaultEmailTemplateContent(item, locale), design: DEFAULT_EMAIL_DESIGN });
      expect(output.errors).toEqual([]);
      expect(output.text.split("\n")[0]).toBe(locale === "en" ? "Welcome" : "Welkom");
      expect(output.text).not.toMatch(/Username|Gebruikersnaam/);
      const named = renderEmailSource({ key: item.key, values: { ...previewValues(item), display_name: "Sam", username: "sam" }, source: defaultEmailTemplateContent(item, locale), design: DEFAULT_EMAIL_DESIGN });
      expect(named.text).toContain(locale === "en" ? "Welcome, Sam" : "Welkom, Sam");
      expect(named.text).toContain(locale === "en" ? "Username: sam" : "Gebruikersnaam: sam");
    }
  });

  it("tells member emails apart from staff emails", () => {
    expect(isMemberTemplate("core.password-reset")).toBe(true);
    expect(isMemberTemplate("core.admin-notification")).toBe(false);
    expect(isMemberTemplate("no.such-template")).toBe(false);
  });
});
