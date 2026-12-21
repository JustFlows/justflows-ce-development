// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it, vi } from "vitest";
import { pluginDependentsError, pluginRequirementError } from "../../../src/lib/plugins/plugin-requirements.js";

const query = vi.fn();
vi.mock("../../../src/lib/database/db.js", () => ({ getDb: async () => ({ query }) }));

const quotes = { id: "justflows.offers", requires: ["justflows.store"] };

beforeEach(() => {
  query.mockReset();
});

describe("plugin requirements", () => {
  it("refuses install when Store is not on this site", async () => {
    query.mockResolvedValue([]);
    expect(await pluginRequirementError("site-1", quotes, "install")).toBe(
      "Install Store before installing this plugin.",
    );
    expect(query).toHaveBeenCalledWith(
      "SELECT plugin_id, status FROM plugins WHERE site_id = ? AND plugin_id IN (?)",
      ["site-1", "justflows.store"],
    );
  });

  it("allows install when Store is installed but not active", async () => {
    query.mockResolvedValue([{ plugin_id: "justflows.store", status: "inactive" }]);
    expect(await pluginRequirementError("site-1", quotes, "install")).toBeNull();
  });

  it("refuses activation until Store is active", async () => {
    query.mockResolvedValue([]);
    expect(await pluginRequirementError("site-1", quotes, "activate")).toBe(
      "Install Store before activating this plugin.",
    );
    query.mockResolvedValue([{ plugin_id: "justflows.store", status: "installed" }]);
    expect(await pluginRequirementError("site-1", quotes, "activate")).toBe(
      "Activate Store before activating this plugin.",
    );
  });

  it("allows activation when Store is active and ignores a plugin with no requirement", async () => {
    query.mockResolvedValue([{ plugin_id: "justflows.store", status: "active" }]);
    expect(await pluginRequirementError("site-1", quotes, "activate")).toBeNull();
    expect(await pluginRequirementError("site-1", { id: "justflows.vault" }, "install")).toBeNull();
    expect(query).toHaveBeenCalledTimes(1);
  });
});

describe("plugins that need this one", () => {
  it("refuses to turn off Store while an active plugin on this site requires it", async () => {
    query.mockResolvedValue([
      { plugin_id: "justflows.offers", manifest: JSON.stringify(quotes) },
      { plugin_id: "justflows.vault", manifest: { id: "justflows.vault" } },
    ]);
    expect(await pluginDependentsError("site-1", "justflows.store", "deactivate")).toBe(
      "Deactivate Offers first: it needs this plugin.",
    );
    expect(query).toHaveBeenCalledWith(
      "SELECT plugin_id, manifest FROM plugins WHERE site_id = ? AND status = ? AND plugin_id <> ?",
      ["site-1", "active", "justflows.store"],
    );
  });

  it("looks at every site before the package is deleted, naming each plugin once", async () => {
    query.mockResolvedValue([
      { plugin_id: "justflows.offers", manifest: quotes },
      { plugin_id: "justflows.offers", manifest: quotes },
      { plugin_id: "justflows.bookings", manifest: { id: "justflows.bookings", requires: ["justflows.store"] } },
    ]);
    expect(await pluginDependentsError("site-1", "justflows.store", "delete")).toBe(
      "Deactivate Offers and Bookings on every site first: they need this plugin.",
    );
    expect(query).toHaveBeenCalledWith(
      "SELECT plugin_id, manifest FROM plugins WHERE status = ? AND plugin_id <> ?",
      ["active", "justflows.store"],
    );
  });

  it("allows it when nothing active requires it, and ignores a manifest it cannot read", async () => {
    query.mockResolvedValue([
      { plugin_id: "justflows.vault", manifest: "{not json" },
      { plugin_id: "justflows.offers", manifest: { id: "justflows.offers", requires: ["justflows.other"] } },
    ]);
    expect(await pluginDependentsError("site-1", "justflows.store", "deactivate")).toBeNull();
  });
});
