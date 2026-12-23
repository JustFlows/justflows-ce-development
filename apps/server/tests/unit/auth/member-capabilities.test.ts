// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Member capabilities (justflows-ce#412): a plugin capability ordinary
 * accounts hold, marked `member`, never makes an account staff. Without the
 * flag a plugin capability still does.
 */
const plugins = vi.hoisted(() => ({
  capabilities: [] as Array<{ id: string; pluginId: string; defaultRoles: string[]; member?: boolean }>,
}));
vi.mock("../../../src/lib/plugins/plugin-runtime.js", () => ({
  getPluginLoader: () => ({
    roleRegistry: { get: () => undefined, all: () => [] },
    capabilityRegistry: { all: () => plugins.capabilities },
  }),
}));
vi.mock("../../../src/lib/database/db.js", () => ({
  getDb: async () => ({ query: async () => [] }),
  getControlDb: async () => ({ query: async () => [] }),
}));
vi.mock("../../../src/lib/tenancy/registry.js", () => ({ installationRootSiteId: async () => null }));
vi.mock("../../../src/lib/account/pages.js", () => ({ accountHomeUrl: async () => "/account" }));
vi.mock("../../../src/lib/admin/admin-path.js", () => ({
  getAdminPathConfig: async () => ({ path: "/control-room", oldPathBehavior: "not_found" }),
}));

const { holdsStaffCapability, memberCapabilityIds } = await import("../../../src/lib/auth/access-policy.js");
const { isStaffAccount, postAuthRedirect } = await import("../../../src/lib/auth/auth-surface.js");

const shopperFeature = { id: "acme.shopper:assistant", pluginId: "acme.shop", defaultRoles: ["subscriber"], member: true };
const staffFeature = { id: "acme.orders:manage", pluginId: "acme.shop", defaultRoles: ["subscriber"] };

beforeEach(() => {
  plugins.capabilities = [];
});

describe("holdsStaffCapability", () => {
  it("never counts content:read or a member capability as staff", async () => {
    plugins.capabilities = [shopperFeature];
    expect(await memberCapabilityIds()).toEqual(new Set(["content:read", "acme.shopper:assistant"]));
    expect(await holdsStaffCapability([])).toBe(false);
    expect(await holdsStaffCapability(["content:read"])).toBe(false);
    expect(await holdsStaffCapability(["content:read", "acme.shopper:assistant"])).toBe(false);
  });

  it("counts any other capability as staff, a plugin one without the flag included", async () => {
    plugins.capabilities = [shopperFeature, staffFeature];
    expect(await holdsStaffCapability(["content:read", "content:create"])).toBe(true);
    expect(await holdsStaffCapability(["content:read", "acme.orders:manage"])).toBe(true);
    expect(await holdsStaffCapability(["acme.shopper:assistant", "acme.orders:manage"])).toBe(true);
  });

  it("trusts the member flag only from an active plugin", async () => {
    plugins.capabilities = [shopperFeature];
    expect(await holdsStaffCapability(["acme.shopper:assistant"])).toBe(false);
    plugins.capabilities = [];
    expect(await holdsStaffCapability(["acme.shopper:assistant"])).toBe(true);
  });
});

describe("where a subscriber lands after signing in", () => {
  it("sends a subscriber holding only a member capability to the account page", async () => {
    plugins.capabilities = [shopperFeature];
    expect(await postAuthRedirect("subscriber", "user-1", "site-1")).toBe("/account");
    expect(await isStaffAccount("subscriber", "user-1", "site-1")).toBe(false);
  });

  it("sends a subscriber holding a plugin staff capability to the admin", async () => {
    plugins.capabilities = [staffFeature];
    expect(await postAuthRedirect("subscriber", "user-1", "site-1")).toBe("/control-room");
    expect(await isStaffAccount("subscriber", "user-1", "site-1")).toBe(true);
  });
});
