// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DbClient } from "../../../src/lib/database/db.js";

type SiteRow = { tenant_id: string; database_choice: string; database_mode: string };

/** The installation database: it answers the site lookup with `siteRows`. */
let siteRows: SiteRow[] = [];
const control = { query: async () => siteRows } as unknown as DbClient;
const subsiteDatabase = { query: async () => [] } as unknown as DbClient;
const separateClient = { query: async () => [] } as unknown as DbClient;

const separateDatabaseForSite = vi.fn();
const borrowSeparateDatabase = vi.fn();

vi.mock("../../../src/lib/database/db.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/lib/database/db.js")>()),
  getControlDb: async () => control,
}));
vi.mock("../../../src/lib/tenancy/connections.js", () => ({
  separateDatabaseForSite: (...args: unknown[]) => separateDatabaseForSite(...args),
  borrowSeparateDatabase: (...args: unknown[]) => borrowSeparateDatabase(...args),
}));

const { getDb, runWithDatabase } = await import("../../../src/lib/database/db.js");
const { runWithSiteDatabase, SiteDatabaseUnavailableError } = await import("../../../src/lib/tenancy/provision.js");

const separateRow = { id: "db1", site_id: "s1" };

beforeEach(() => {
  siteRows = [{ tenant_id: "t1", database_choice: "inherit", database_mode: "current" }];
  separateDatabaseForSite.mockReset().mockResolvedValue(null);
  borrowSeparateDatabase.mockReset().mockResolvedValue(null);
});

describe("runWithSiteDatabase", () => {
  it("reads a site without its own database from the installation database, even from another site's own database", async () => {
    const used = await runWithDatabase(subsiteDatabase, () => runWithSiteDatabase("root", async () => getDb()));
    expect(used).toBe(control);
  });

  it("leaves the caller's database in place afterwards", async () => {
    const after = await runWithDatabase(subsiteDatabase, async () => {
      await runWithSiteDatabase("root", async () => undefined);
      return getDb();
    });
    expect(after).toBe(subsiteDatabase);
  });

  it("runs on the site's own database when it has one", async () => {
    siteRows = [{ tenant_id: "t1", database_choice: "separate", database_mode: "current" }];
    separateDatabaseForSite.mockResolvedValue(separateRow);
    borrowSeparateDatabase.mockResolvedValue(separateClient);
    const used = await runWithDatabase(subsiteDatabase, () => runWithSiteDatabase("s1", async () => getDb()));
    expect(used).toBe(separateClient);
  });

  it("refuses an unknown site and never runs fn", async () => {
    siteRows = [];
    const fn = vi.fn(async () => "ran");
    const error = await runWithDatabase(subsiteDatabase, () => runWithSiteDatabase("gone", fn)).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(SiteDatabaseUnavailableError);
    expect(error).toMatchObject({ siteId: "gone", reason: "unknown_site" });
    expect(fn).not.toHaveBeenCalled();
  });

  it("refuses a site whose own database cannot be opened, instead of running on the caller's database", async () => {
    siteRows = [{ tenant_id: "t1", database_choice: "separate", database_mode: "current" }];
    separateDatabaseForSite.mockResolvedValue(separateRow);
    borrowSeparateDatabase.mockResolvedValue(null);
    const fn = vi.fn(async () => "ran");
    const error = await runWithDatabase(subsiteDatabase, () => runWithSiteDatabase("s1", fn)).catch((err: unknown) => err);
    expect(error).toMatchObject({ name: "SiteDatabaseUnavailableError", reason: "database_unavailable" });
    expect(fn).not.toHaveBeenCalled();
  });

  it("refuses a site whose own database is not ready, instead of running on the installation database", async () => {
    siteRows = [{ tenant_id: "t1", database_choice: "separate", database_mode: "current" }];
    const fn = vi.fn(async () => "ran");
    await expect(runWithSiteDatabase("s1", fn)).rejects.toBeInstanceOf(SiteDatabaseUnavailableError);
    expect(fn).not.toHaveBeenCalled();
    expect(borrowSeparateDatabase).not.toHaveBeenCalled();
  });

  it("refuses an inheriting site of a workspace on its own database when that is unavailable", async () => {
    siteRows = [{ tenant_id: "t1", database_choice: "inherit", database_mode: "separate" }];
    separateDatabaseForSite.mockRejectedValue(new Error("lookup failed"));
    const fn = vi.fn(async () => "ran");
    await expect(runWithSiteDatabase("s1", fn)).rejects.toBeInstanceOf(SiteDatabaseUnavailableError);
    expect(fn).not.toHaveBeenCalled();
  });

  it("passes errors from fn through unchanged", async () => {
    const boom = new Error("boom");
    await expect(runWithSiteDatabase("root", async () => { throw boom; })).rejects.toBe(boom);
  });
});
