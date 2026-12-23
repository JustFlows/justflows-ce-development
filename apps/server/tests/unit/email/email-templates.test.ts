import { describe, expect, it } from "vitest";
import { DEFAULT_EMAIL_DESIGN, listEmailTemplateDefinitions, previewValues, renderEmailSource } from "../../../src/lib/email/email-templates.js";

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
