// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it, vi } from "vitest";

const stored = new Map<string, unknown>();
vi.mock("../../../src/lib/database/db.js", () => ({ getDb: async () => ({ query: async () => [], run: async () => undefined }) }));
vi.mock("../../../src/lib/settings/site-settings.js", () => ({
  getSiteId: async () => "site-a",
  getSiteSetting: async (_site: string, key: string) => stored.get(key) ?? null,
  getSiteSettings: async () => ({}),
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
vi.mock("../../../src/lib/tenancy/context.js", () => ({ getTenantContext: () => null }));
vi.mock("../../../src/lib/security/audit-log.js", () => ({ auditLog: async () => undefined }));
vi.mock("../../../src/lib/cache/cache-revalidate.js", () => ({ revalidateOnUpdate: async () => undefined }));

const { applySettingsChange } = await import("../../../src/lib/settings/settings-admin.js");
const actor = { siteId: "site-a", userId: "u1", role: "administrator" };

beforeEach(() => stored.clear());

describe("the general settings' public API switch (justflows-ce#406)", () => {
  it("writes the mode beside the old switch", async () => {
    await applySettingsChange({ public_api_enabled: true }, actor);
    expect(stored.get("public_api_mode")).toBe("public");
    expect(stored.get("public_api_enabled")).toBe(true);
    await applySettingsChange({ public_api_enabled: false }, actor);
    expect(stored.get("public_api_mode")).toBe("off");
    expect(stored.get("public_api_enabled")).toBe(false);
  });

  it("keeps a restricted API restricted when switched on", async () => {
    stored.set("public_api_mode", "restricted");
    await applySettingsChange({ public_api_enabled: true }, actor);
    expect(stored.get("public_api_mode")).toBe("restricted");
  });
});
