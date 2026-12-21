// SPDX-License-Identifier: MIT

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Request, Response } from "express";

/** The admin server refuses a switched-off screen itself, not only the app (#408). */
const disabled = vi.hoisted(() => ({ paths: [] as string[] }));
vi.mock("../../../src/lib/tenancy/site-features.js", () => ({ disabledAdminPaths: async () => disabled.paths }));

import { redirectSwitchedOffAdminPage } from "../../../src/lib/admin/admin-ssr.js";

function call(path: string, session: { siteId: string } | null = { siteId: "site-a" }) {
  const redirect = vi.fn();
  const setHeader = vi.fn();
  const req = { session } as unknown as Request;
  const res = { redirect, setHeader } as unknown as Response;
  return { done: redirectSwitchedOffAdminPage(req, res, path), redirect, setHeader };
}

/** A fixed admin path, so no database is read. */
beforeEach(() => vi.stubEnv("JF_ADMIN_PATH_RECOVERY", "/team-desk"));

afterEach(() => {
  disabled.paths = [];
  vi.unstubAllEnvs();
});

describe("switched-off admin screens on a full page load", () => {
  it("go to the admin home on the site's admin path, uncached", async () => {
    disabled.paths = ["/admin/comments"];
    const { done, redirect, setHeader } = call("/admin/comments/");
    expect(await done).toBe(true);
    expect(redirect).toHaveBeenCalledWith(302, "/team-desk");
    expect(setHeader).toHaveBeenCalledWith("Cache-Control", "private, no-store");
  });

  it("follow `$` paths: the theme list goes, the customizer stays", async () => {
    disabled.paths = ["/admin/themes$"];
    expect(await call("/admin/themes").done).toBe(true);
    expect(await call("/admin/themes/customize").done).toBe(false);
  });

  it("leave other screens and signed-out visitors alone", async () => {
    disabled.paths = ["/admin/comments"];
    expect(await call("/admin/content").done).toBe(false);
    expect(await call("/admin/comments", null).done).toBe(false);
  });
});
