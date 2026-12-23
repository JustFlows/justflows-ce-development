// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it, vi } from "vitest";

const stored = new Map<string, unknown>();
/** Fields the switched-off General settings sections cover, as `settingsFieldsTurnedOff` answers. */
const locked = new Set<string>();
vi.mock("../../../src/lib/database/db.js", () => ({ getDb: async () => ({ query: async () => [], run: async () => undefined }) }));
vi.mock("../../../src/lib/settings/site-settings.js", () => ({
  getSiteId: async () => "site-a",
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
vi.mock("../../../src/lib/tenancy/site-features.js", () => ({ settingsFieldsTurnedOff: async () => locked }));

const { applySettingsChange } = await import("../../../src/lib/settings/settings-admin.js");
const actor = { siteId: "site-a", userId: "u1", role: "administrator" };

describe("General settings sections a website switched off (#408)", () => {
  beforeEach(() => {
    stored.clear();
    locked.clear();
  });

  it("keeps the fields of a switched-off section and saves the rest", async () => {
    locked.add("discourage_search_engines").add("site_public");
    const result = await applySettingsChange({ discourage_search_engines: true, site_public: false, posts_per_page: 12 }, actor);
    expect(result.status).toBe(200);
    expect(stored.has("discourage_search_engines")).toBe(false);
    expect(stored.has("site_public")).toBe(false);
    expect(stored.get("posts_per_page")).toBe(12);
  });

  it("saves every field while no section is off", async () => {
    await applySettingsChange({ discourage_search_engines: true, users_can_register: true }, actor);
    expect(stored.get("discourage_search_engines")).toBe(true);
    expect(stored.get("users_can_register")).toBe(true);
  });
});
