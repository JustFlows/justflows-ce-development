// SPDX-License-Identifier: MIT

import { beforeEach, describe, expect, it, vi } from "vitest";

const stored = new Map<string, unknown>();

vi.mock("../../../src/lib/plugins/plugin-kv.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../src/lib/plugins/plugin-kv.js")>();
  return {
    ...actual,
    getPluginSetting: vi.fn(async (pluginId: string, siteId: string, key: string) =>
      stored.get(`${siteId}:${pluginId}:${key}`),
    ),
  };
});

const { shouldPurgePluginContent, shouldPurgePluginData } = await import(
  "../../../src/lib/plugins/plugin-purge.js"
);
const { otherSitesDataDecision } = await import("../../../src/lib/plugins/plugin-multisite.js");

const keepByDefault = {
  settingsSchema: {
    deleteDataOnUninstall: { type: "boolean", label: "Remove data", default: false },
    deleteContentOnUninstall: { type: "boolean", label: "Remove pages", default: false },
  },
};

describe("deleting a plugin follows the settings screen", () => {
  beforeEach(() => stored.clear());

  it("keeps the data of a never-saved choice whose default is off", async () => {
    expect(await shouldPurgePluginData("site-1", "acme.demo", keepByDefault)).toBe(false);
    expect(await shouldPurgePluginContent("site-1", "acme.demo", keepByDefault)).toBe(false);
  });

  it("follows a saved choice over the default", async () => {
    stored.set("site-1:acme.demo:deleteDataOnUninstall", true);
    stored.set("site-1:acme.demo:deleteContentOnUninstall", "false");
    expect(await shouldPurgePluginData("site-1", "acme.demo", keepByDefault)).toBe(true);
    expect(await shouldPurgePluginContent("site-1", "acme.demo", keepByDefault)).toBe(false);
  });

  it("still cleans up a plugin that offers no choice", async () => {
    expect(await shouldPurgePluginData("site-1", "acme.demo", { settingsSchema: {} })).toBe(true);
    expect(await shouldPurgePluginData("site-1", "acme.demo")).toBe(true);
  });
});

describe("other sites' data on a main-site delete", () => {
  it("asks before touching other sites' data", () => {
    expect(otherSitesDataDecision({ otherSites: 3, purgeData: true, answer: undefined })).toBe("ask");
    expect(otherSitesDataDecision({ otherSites: 3, purgeData: true, answer: "yes" })).toBe("ask");
  });

  it("takes the operator's answer", () => {
    expect(otherSitesDataDecision({ otherSites: 3, purgeData: true, answer: "delete" })).toBe("delete");
    expect(otherSitesDataDecision({ otherSites: 3, purgeData: true, answer: "keep" })).toBe("keep");
  });

  it("asks nothing when no other site uses the plugin or this site keeps its data", () => {
    expect(otherSitesDataDecision({ otherSites: 0, purgeData: true, answer: undefined })).toBe("none");
    expect(otherSitesDataDecision({ otherSites: 3, purgeData: false, answer: undefined })).toBe("none");
  });
});
