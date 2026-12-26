// SPDX-License-Identifier: MIT
import { describe, expect, it, vi } from "vitest";

const stored = new Map<string, unknown>();
let tenant: { rootSite: boolean } | null = null;
vi.mock("../../../src/lib/database/db.js", () => ({ getDb: async () => ({ query: async () => [], run: async () => undefined }) }));
vi.mock("../../../src/lib/settings/site-settings.js", () => ({
  getSiteId: async () => "root",
  setSiteSetting: async (_site: string, key: string, value: unknown) => void stored.set(key, value),
  settingsKeyColumn: () => "setting_key",
}));
vi.mock("../../../src/lib/email/mail.js", () => ({
  getMailConfig: async () => ({}),
  PLATFORM_MAIL_TRANSPORT: "platform",
  saveMailConfig: async () => undefined,
  siteMailScope: async () => ({ root: true, ownAllowed: true }),
  toPublicMailSettings: () => ({}),
}));
vi.mock("../../../src/lib/tenancy/context.js", () => ({ getTenantContext: () => tenant }));
vi.mock("../../../src/lib/security/audit-log.js", () => ({ auditLog: async () => undefined }));
vi.mock("../../../src/lib/cache/cache-revalidate.js", () => ({ revalidateOnUpdate: async () => undefined }));

const { applySettingsChange, SettingsSchema } = await import("../../../src/lib/settings/settings-admin.js");

/** The admin's "Members confirm their email before they can sign in" checkbox (#413). */
describe("member email confirmation setting", () => {
  it("accepts on and off, and nothing else", () => {
    expect(SettingsSchema.safeParse({ members_confirm_email: true }).success).toBe(true);
    expect(SettingsSchema.safeParse({ members_confirm_email: "yes" }).success).toBe(false);
  });

  it("stores the choice as a site setting, on any site", async () => {
    tenant = { rootSite: false };
    const result = await applySettingsChange({ members_confirm_email: true }, { siteId: "shop", userId: "u1", role: "administrator" });
    expect(result.status).toBe(200);
    expect(stored.get("members_confirm_email")).toBe(true);
    await applySettingsChange({ members_confirm_email: false }, { siteId: "shop", userId: "u1", role: "administrator" });
    expect(stored.get("members_confirm_email")).toBe(false);
    tenant = null;
  });

  /** How many days an unconfirmed account may wait before it is removed (#415). 0 keeps them. */
  it("accepts 0 to 365 days for removing unconfirmed accounts, and nothing else (#415)", () => {
    expect(SettingsSchema.safeParse({ members_remove_unconfirmed_days: 0 }).success).toBe(true);
    expect(SettingsSchema.safeParse({ members_remove_unconfirmed_days: 365 }).success).toBe(true);
    expect(SettingsSchema.safeParse({ members_remove_unconfirmed_days: 366 }).success).toBe(false);
    expect(SettingsSchema.safeParse({ members_remove_unconfirmed_days: -1 }).success).toBe(false);
    expect(SettingsSchema.safeParse({ members_remove_unconfirmed_days: 2.5 }).success).toBe(false);
    expect(SettingsSchema.safeParse({ members_remove_unconfirmed_days: "x" }).success).toBe(false);
  });

  it("stores the removal window as a site setting (#415)", async () => {
    const result = await applySettingsChange({ members_remove_unconfirmed_days: 14 }, { siteId: "shop", userId: "u1", role: "administrator" });
    expect(result.status).toBe(200);
    expect(stored.get("members_remove_unconfirmed_days")).toBe(14);
    await applySettingsChange({ members_remove_unconfirmed_days: 0 }, { siteId: "shop", userId: "u1", role: "administrator" });
    expect(stored.get("members_remove_unconfirmed_days")).toBe(0);
  });
});
