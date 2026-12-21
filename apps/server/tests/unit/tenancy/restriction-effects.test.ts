// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it, vi } from "vitest";

/** What a workspace restriction (workspace_restrictions) changes outside the admin. */
const mocks = vi.hoisted(() => ({
  restriction: vi.fn(),
  sitePublic: true as boolean | null,
}));
vi.mock("../../../src/lib/tenancy/restrictions.js", () => ({
  restrictionForCurrentWorkspace: mocks.restriction,
  restrictionForWorkspace: (tenantId: string, root: boolean) => (root ? Promise.resolve(null) : mocks.restriction(tenantId)),
}));
vi.mock("../../../src/lib/settings/site-settings.js", () => ({
  getSiteId: async () => "site-a",
  getSiteSetting: async (_siteId: string, key: string) => (key === "site_public" ? mocks.sitePublic : null),
}));

import { isSitePublic } from "../../../src/lib/settings/site-visibility.js";
import { createPluginTenancyApi } from "../../../src/lib/plugins/plugin-tenancy.js";
import { runWithTenant } from "../../../src/lib/tenancy/context.js";

const restriction = { pluginId: "justflows.kyc", adminPath: "verify", url: "/admin/plugins/justflows.kyc/verify", reason: null };
const siteA = { tenantId: "ws-a", siteId: "site-a", hostname: "a.test", userMode: "isolated" as const, databaseMode: "current" as const, activePluginIds: null };

beforeEach(() => {
  mocks.restriction.mockReset();
  mocks.sitePublic = true;
});

describe("a restricted workspace's public site", () => {
  it("shows visitors the coming-soon page even when the owner made it public", async () => {
    mocks.restriction.mockResolvedValue(restriction);
    expect(await isSitePublic()).toBe(false);
    mocks.restriction.mockResolvedValue(null);
    expect(await isSitePublic()).toBe(true);
  });

  it("stays closed while the owner keeps it private, without asking for a restriction", async () => {
    mocks.sitePublic = false;
    expect(await isSitePublic()).toBe(false);
    expect(mocks.restriction).not.toHaveBeenCalled();
  });

  it("counts a restriction that cannot be read as none", async () => {
    mocks.restriction.mockRejectedValue(new Error("control database down"));
    expect(await isSitePublic()).toBe(true);
  });
});

describe("ctx.tenancy.current() on a restricted workspace", () => {
  it("tells every plugin the workspace is restricted, so it can stop orders and listings", async () => {
    const api = createPluginTenancyApi("justflows.shop", new Set());
    mocks.restriction.mockResolvedValue(restriction);
    expect(await runWithTenant(siteA, () => api.current())).toMatchObject({ tenantId: "ws-a", restricted: true });
    mocks.restriction.mockResolvedValue(null);
    expect(await runWithTenant(siteA, () => api.current())).toMatchObject({ restricted: false });
    expect(await runWithTenant({ ...siteA, rootSite: true }, () => api.current())).toMatchObject({ rootSite: true, restricted: false });
    mocks.restriction.mockRejectedValue(new Error("down"));
    expect(await runWithTenant(siteA, () => api.current())).toMatchObject({ restricted: false });
  });
});
