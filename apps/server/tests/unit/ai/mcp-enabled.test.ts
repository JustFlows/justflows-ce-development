// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  settings: new Map<string, unknown>(),
  planOff: new Set<string>(),
}));

vi.mock("../../../src/lib/settings/site-settings.js", () => ({
  getSiteId: async () => "site-1",
  getSiteSetting: async (_site: string, key: string) => state.settings.get(key),
  setSiteSetting: async (_site: string, key: string, value: unknown) => void state.settings.set(key, value),
}));
vi.mock("../../../src/lib/tenancy/site-features.js", () => ({
  siteFeatureEnabled: async (key: string) => !state.planOff.has(key),
}));

const { getAiSettings, getPublicMcpRateLimit, isMcpEnabled, isPublicMcpEnabled, MCP_PUBLIC_DEFAULT_RATE_LIMIT, saveAiSettings } = await import("../../../src/lib/ai/ai-settings.js");

beforeEach(() => {
  state.settings = new Map<string, unknown>([
    ["mcp_enabled", true],
    ["manage_api_enabled", true],
  ]);
  state.planOff.clear();
});

describe("isMcpEnabled: the management API is the master switch", () => {
  it("is on when MCP and the management API are on and the plan allows both", async () => {
    expect(await isMcpEnabled()).toBe(true);
  });

  it("is off when the site turns the management API off, whatever the MCP switch says", async () => {
    state.settings.set("manage_api_enabled", false);
    expect(await isMcpEnabled()).toBe(false);
  });

  it("is off when the plan has no API, which also hides the page with the MCP switch", async () => {
    state.planOff.add("feature.api");
    expect(await isMcpEnabled()).toBe(false);
  });

  it("is off when the plan has no MCP, or the MCP switch is off", async () => {
    state.planOff.add("feature.mcp");
    expect(await isMcpEnabled()).toBe(false);
    state.planOff.clear();
    state.settings.set("mcp_enabled", false);
    expect(await isMcpEnabled()).toBe(false);
  });
});

describe("public read-only MCP tools (#177)", () => {
  it("are off by default, and on only while MCP itself is served", async () => {
    expect(await isPublicMcpEnabled()).toBe(false);
    state.settings.set("mcp_public_enabled", true);
    expect(await isPublicMcpEnabled()).toBe(true);
    state.settings.set("manage_api_enabled", false);
    expect(await isPublicMcpEnabled()).toBe(false);
  });

  it("save and read the switch and the per-address limit, which has a default", async () => {
    expect(await getPublicMcpRateLimit()).toBe(MCP_PUBLIC_DEFAULT_RATE_LIMIT);
    const saved = await saveAiSettings({ mcpPublicEnabled: true, mcpPublicRateLimit: 12.7 });
    expect(saved).toMatchObject({ mcpPublicEnabled: true, mcpPublicRateLimit: 12 });
    expect(await getPublicMcpRateLimit()).toBe(12);
    await saveAiSettings({ mcpPublicRateLimit: null });
    expect((await getAiSettings()).mcpPublicRateLimit).toBeNull();
  });

  it("cannot be changed when the plan has no MCP", async () => {
    state.planOff.add("feature.mcp");
    await expect(saveAiSettings({ mcpPublicEnabled: true })).rejects.toThrow(/MCP is not available/);
  });
});
