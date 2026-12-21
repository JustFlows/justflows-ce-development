import { describe, expect, it } from "vitest";
import { crossWorkspaceCallAllowed, siblingCallAllowed } from "../../../src/lib/plugins/plugin-call-site.js";

describe("sibling plugin calls", () => {
  const site = { tenantId: "workspace", status: "active", tenantStatus: "active" };

  it("allows an active site in the same workspace", () => {
    expect(siblingCallAllowed("workspace", site)).toBe(true);
  });

  it("refuses another workspace, a suspended site, and a missing tenant", () => {
    expect(siblingCallAllowed("other", site)).toBe(false);
    expect(siblingCallAllowed("workspace", { ...site, status: "suspended" })).toBe(false);
    expect(siblingCallAllowed("workspace", { ...site, tenantStatus: "suspended" })).toBe(false);
    expect(siblingCallAllowed("", site)).toBe(false);
    expect(siblingCallAllowed("workspace", null)).toBe(false);
  });
});

describe("cross-workspace plugin calls (#164)", () => {
  const site = { status: "active", tenantStatus: "active" };
  const main = { siteId: "root" };

  it("allows the main site to reach an active site in another workspace", () => {
    expect(crossWorkspaceCallAllowed(main, "root", false, site)).toBe(true);
  });

  it("refuses any other site, agents and API keys, and inactive targets", () => {
    expect(crossWorkspaceCallAllowed({ siteId: "shop" }, "root", false, site)).toBe(false);
    expect(crossWorkspaceCallAllowed(main, null, false, site)).toBe(false);
    expect(crossWorkspaceCallAllowed(main, "root", true, site)).toBe(false);
    expect(crossWorkspaceCallAllowed(main, "root", false, { ...site, status: "suspended" })).toBe(false);
    expect(crossWorkspaceCallAllowed(main, "root", false, { ...site, tenantStatus: "suspended" })).toBe(false);
    expect(crossWorkspaceCallAllowed(main, "root", false, null)).toBe(false);
  });
});
