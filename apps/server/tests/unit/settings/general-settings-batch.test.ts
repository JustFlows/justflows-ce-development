// SPDX-License-Identifier: MIT

import { describe, expect, it, vi } from "vitest";

const settings = vi.hoisted(() => ({
  getSiteSettings: vi.fn(async () => ({ users_can_register: true, timezone: "Europe/Amsterdam", admin_email: "owner@example.com" })),
}));

vi.mock("../../../src/lib/settings/site-settings.js", () => ({
  getSiteId: async () => "site",
  getSiteSettings: settings.getSiteSettings,
}));
vi.mock("../../../src/lib/auth/assignable-roles.js", () => ({
  listAssignableRoles: async () => [{ id: "subscriber" }, { id: "editor" }],
}));
vi.mock("../../../src/lib/database/db.js", () => ({ getDb: async () => ({ query: async () => [] }) }));

import { runWithRequestMemo } from "../../../src/lib/runtime/request-memo.js";
import { getGeneralSettings } from "../../../src/lib/settings/general-settings.js";

describe("general settings", () => {
  it("reads every key in one query, once per request, and hands out copies", async () => {
    await runWithRequestMemo(() => {}, async () => {
      const first = await getGeneralSettings();
      first.passwordResetRoles.push("editor");
      const second = await getGeneralSettings("site");
      expect(second).toMatchObject({ usersCanRegister: true, timezone: "Europe/Amsterdam", adminEmail: "owner@example.com" });
      expect(second.passwordResetRoles).toEqual([]);
    });
    expect(settings.getSiteSettings).toHaveBeenCalledTimes(1);
    expect(settings.getSiteSettings.mock.calls[0]).toEqual(["site", expect.arrayContaining(["users_can_register", "start_of_week"])]);
  });

  it("keeps member email confirmation off unless it is turned on (#413)", async () => {
    await runWithRequestMemo(() => {}, async () => {
      expect((await getGeneralSettings("site")).membersConfirmEmail).toBe(false);
    });
    settings.getSiteSettings.mockResolvedValueOnce({ users_can_register: true, members_confirm_email: true } as never);
    await runWithRequestMemo(() => {}, async () => {
      expect((await getGeneralSettings("site")).membersConfirmEmail).toBe(true);
    });
    expect((settings.getSiteSettings.mock.calls.at(-1) as unknown[])[1]).toContain("members_confirm_email");
  });

  it("reads the unconfirmed removal window and keeps it off when it is out of range (#415)", async () => {
    await runWithRequestMemo(() => {}, async () => {
      expect((await getGeneralSettings("site")).membersRemoveUnconfirmedDays).toBe(0);
    });
    for (const [raw, expected] of [[30, 30], ["7", 7], [1, 1], [365, 365], [0, 0], [366, 0], [-3, 0], ["x", 0]] as const) {
      settings.getSiteSettings.mockResolvedValueOnce({ members_remove_unconfirmed_days: raw } as never);
      await runWithRequestMemo(() => {}, async () => {
        expect((await getGeneralSettings("site")).membersRemoveUnconfirmedDays).toBe(expected);
      });
    }
    expect((settings.getSiteSettings.mock.calls.at(-1) as unknown[])[1]).toContain("members_remove_unconfirmed_days");
  });
});
