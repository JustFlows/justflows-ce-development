// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ settings: new Map<string, unknown>(), siteId: "site-a" as string | null, fail: false }));
vi.mock("../../../src/lib/settings/site-settings.js", () => ({
  getSiteId: async () => mocks.siteId,
  getSiteSetting: async (_site: string, key: string) => (mocks.settings.has(key) ? mocks.settings.get(key) : null),
  getSiteSettings: async (_site: string, keys: string[]) => {
    if (mocks.fail) throw new Error("db down");
    return Object.fromEntries(keys.filter((key) => mocks.settings.has(key)).map((key) => [key, mocks.settings.get(key)]));
  },
  setSiteSetting: async (_site: string, key: string, value: unknown) => void mocks.settings.set(key, value),
}));
vi.mock("../../../src/lib/auth/auth-session.js", () => ({ resolveSession: async () => null }));

import {
  getPublicApiPolicy,
  isPublicApiEnabled,
  modeForLegacySwitch,
  modeFrom,
  normalizeOrigins,
  PUBLIC_API_DEFAULT_TOKEN_RATE_LIMIT,
  savePublicApiPolicy,
} from "../../../src/lib/http/public-api-access.js";

beforeEach(() => {
  mocks.settings = new Map();
  mocks.siteId = "site-a";
  mocks.fail = false;
});

describe("public API policy (justflows-ce#406)", () => {
  it("reads the mode, else the pre-#406 switch", () => {
    expect(modeFrom("restricted", false)).toBe("restricted");
    expect(modeFrom(undefined, true)).toBe("public");
    expect(modeFrom("weird", false)).toBe("off");
  });

  it("is off with the default limit on a fresh site, and when the settings cannot be read", async () => {
    expect(await getPublicApiPolicy()).toEqual({ mode: "off", allowedIps: [], allowedOrigins: [], tokenRateLimitPerMin: PUBLIC_API_DEFAULT_TOKEN_RATE_LIMIT });
    mocks.settings.set("public_api_mode", "public");
    mocks.fail = true;
    expect((await getPublicApiPolicy()).mode).toBe("off");
    mocks.fail = false;
    mocks.siteId = null;
    expect(await isPublicApiEnabled()).toBe(false);
  });

  it("keeps a site that had the old switch on public", async () => {
    mocks.settings.set("public_api_enabled", true);
    expect((await getPublicApiPolicy()).mode).toBe("public");
    expect(await isPublicApiEnabled()).toBe(true);
  });

  it("saves the mode with the old switch beside it, and normalised lists", async () => {
    await savePublicApiPolicy("site-a", { mode: "restricted", allowedIps: ["203.0.113.7", "bad"], allowedOrigins: ["https://shop.example.com/path", "ftp://x"], tokenRateLimitPerMin: 1_000_000 });
    expect(mocks.settings.get("public_api_mode")).toBe("restricted");
    expect(mocks.settings.get("public_api_enabled")).toBe(true);
    expect(await getPublicApiPolicy()).toEqual({ mode: "restricted", allowedIps: ["203.0.113.7"], allowedOrigins: ["https://shop.example.com"], tokenRateLimitPerMin: 100_000 });
    await savePublicApiPolicy("site-a", { mode: "off" });
    expect(mocks.settings.get("public_api_enabled")).toBe(false);
  });

  it("never lets the old switch open a restricted API to everyone", async () => {
    expect(await modeForLegacySwitch("site-a", true)).toBe("public");
    mocks.settings.set("public_api_mode", "restricted");
    expect(await modeForLegacySwitch("site-a", true)).toBe("restricted");
    expect(await modeForLegacySwitch("site-a", false)).toBe("off");
  });

  it("keeps only http(s) origins without credentials, as origins", () => {
    expect(normalizeOrigins(["https://a.example/x?y", "https://a.example", "http://localhost:3010", "https://u:p@b.example", "nope", 3])).toEqual(["https://a.example", "http://localhost:3010"]);
    expect(normalizeOrigins("https://a.example")).toEqual([]);
  });
});
