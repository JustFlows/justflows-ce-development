// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Request, Response } from "express";

/** The public website switch (#408). */
const state = vi.hoisted(() => ({ off: false, reads: 0, purges: [] as unknown[], site: "site-a" as string | null }));
vi.mock("../../../src/lib/tenancy/quotas.js", () => ({
  flagsTurnedOff: async (_siteId: string, keys: string[]) => {
    state.reads += 1;
    return new Set(state.off ? keys : []);
  },
}));
vi.mock("../../../src/lib/cdn/cdn-purge.js", () => ({ purgeCdnCache: async (opts: unknown) => void state.purges.push(opts) }));
vi.mock("../../../src/lib/settings/site-settings.js", () => ({ getSiteId: async () => state.site }));

import { clearPublicThemeCache, publicThemeGate, publicThemeOff, refreshPublicTheme } from "../../../src/lib/tenancy/public-theme.js";

beforeEach(() => {
  clearPublicThemeCache();
  state.off = false;
  state.reads = 0;
  state.purges = [];
  state.site = "site-a";
});

function run(path: string, method = "GET", canView = false) {
  const notFound = vi.fn(async () => undefined);
  const next = vi.fn();
  const headers: Record<string, string> = {};
  const res = { locals: {} as Record<string, unknown>, setHeader: (name: string, value: string) => void (headers[name] = value) } as unknown as Response;
  const gate = publicThemeGate({ canView: async () => canView, notFound });
  gate({ path, method } as Request, res, next);
  return new Promise<{ notFound: typeof notFound; next: typeof next; headers: Record<string, string> }>((resolve) => setTimeout(() => resolve({ notFound, next, headers }), 0));
}

describe("the public website switch", () => {
  it("reads the switch once for a few seconds", async () => {
    state.off = true;
    expect(await publicThemeOff("site-a")).toBe(true);
    expect(await publicThemeOff("site-a")).toBe(true);
    expect(state.reads).toBe(1);
  });

  it("purges the site at the CDN only when the answer flips", async () => {
    await publicThemeOff("site-a");
    await refreshPublicTheme("site-a");
    expect(state.purges).toEqual([]);
    state.off = true;
    await refreshPublicTheme("site-a");
    expect(state.purges).toEqual([{ siteId: "site-a" }]);
  });

  it("answers visitors 404, uncached, while it is off", async () => {
    state.off = true;
    const { notFound, next, headers } = await run("/about");
    expect(notFound).toHaveBeenCalled();
    expect(next).not.toHaveBeenCalled();
    expect(headers["CDN-Cache-Control"]).toBe("no-store");
  });

  it("lets pages through while it is on, and staff, favicon, robots.txt and writes while it is off", async () => {
    expect((await run("/about")).next).toHaveBeenCalled();
    state.off = true;
    clearPublicThemeCache();
    expect((await run("/about", "GET", true)).next).toHaveBeenCalled();
    expect((await run("/robots.txt")).next).toHaveBeenCalled();
    expect((await run("/favicon.ico")).next).toHaveBeenCalled();
    expect((await run("/set-locale", "POST")).next).toHaveBeenCalled();
  });
});
