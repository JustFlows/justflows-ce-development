// SPDX-License-Identifier: MIT
import express from "express";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  operator: true,
  sites: [] as Array<{ id: string; tenant_id: string; tenant_name: string; name: string; url: string; status: string; hostname: string | null }>,
  queries: [] as Array<{ sql: string; params: unknown[] }>,
  siteUsers: [] as unknown[][],
}));
vi.mock("../../../src/lib/tenancy/site-users.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/lib/tenancy/site-users.js")>()),
  listSiteUsers: async (...args: unknown[]) => {
    mocks.siteUsers.push(args);
    return { status: 200, body: { users: [] } };
  },
}));

vi.mock("../../../src/middleware/auth.js", () => ({
  requireSession: (req: { session?: unknown }, _res: unknown, next: () => void) => {
    req.session = { userId: "11111111-1111-4111-8111-111111111111", siteId: "root-site", role: "administrator" };
    next();
  },
}));
vi.mock("../../../src/lib/tenancy/access.js", () => ({ isPlatformOperator: async () => mocks.operator }));
vi.mock("../../../src/lib/database/db.js", () => ({
  getControlDb: async () => ({
    run: async () => undefined,
    query: async (sql: string, params: unknown[] = []) => {
      mocks.queries.push({ sql, params });
      if (sql.startsWith("SELECT COUNT(*) AS total FROM sites")) return [{ total: String(mocks.sites.length) }];
      if (sql.includes("LIMIT ? OFFSET ?")) {
        const [limit, offset] = params.slice(-2).map(Number) as [number, number];
        return mocks.sites.slice(offset, offset + limit);
      }
      return [];
    },
  }),
}));

const { default: router } = await import("../../../src/routes/platform/tenants.js");

let server: Server;
let base: string;
beforeAll(async () => {
  const app = express();
  app.use("/api/platform", router);
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/platform`;
});
afterAll(() => new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve()))));

beforeEach(() => {
  mocks.operator = true;
  mocks.queries = [];
  mocks.siteUsers = [];
  mocks.sites = Array.from({ length: 7 }, (_, n) => ({
    id: `site-${n}`,
    tenant_id: "ws-a",
    tenant_name: "Workspace A",
    name: `Site ${n}`,
    url: `https://s${n}.example`,
    status: "active",
    hostname: `s${n}.example`,
  }));
});

describe("Platform → Sites list", () => {
  it("returns one page with the total, page and page size, workspace name included", async () => {
    const res = await fetch(`${base}/sites?page=2&pageSize=3`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { sites: Array<{ id: string; tenant_name: string }>; total: number; page: number; pageSize: number };
    expect(body).toMatchObject({ total: 7, page: 2, pageSize: 3 });
    expect(body.sites.map((site) => site.id)).toEqual(["site-3", "site-4", "site-5"]);
    expect(body.sites[0]!.tenant_name).toBe("Workspace A");
    const page = mocks.queries.find((query) => query.sql.includes("LIMIT ? OFFSET ?"))!;
    expect(page.sql).toContain("ORDER BY s.created_at ASC, s.id ASC");
    expect(page.params.slice(-2)).toEqual([3, 3]);
  });

  it("clamps a page past the end and defaults to 50 per page", async () => {
    expect(await (await fetch(`${base}/sites?page=9&pageSize=3`)).json()).toMatchObject({ page: 3, total: 7 });
    expect(await (await fetch(`${base}/sites`)).json()).toMatchObject({ page: 1, pageSize: 50, total: 7 });
    mocks.sites = [];
    expect(await (await fetch(`${base}/sites?page=4`)).json()).toMatchObject({ sites: [], page: 1, total: 0 });
  });

  it("is for platform operators only", async () => {
    mocks.operator = false;
    expect((await fetch(`${base}/sites?page=1`)).status).toBe(403);
  });
});

describe("Platform → Site users list", () => {
  it("pages with guests included when page is given, and stays unpaged without it", async () => {
    await fetch(`${base}/sites/site-a/users?page=2&pageSize=25&q=ada`);
    await fetch(`${base}/sites/site-a/users?page=1&guests=0`);
    await fetch(`${base}/sites/site-a/users`);
    expect(mocks.siteUsers).toEqual([
      ["site-a", { page: 2, pageSize: 25, guests: true, unconfirmed: false, search: "ada" }],
      ["site-a", { page: 1, pageSize: 50, guests: false, unconfirmed: false, search: "" }],
      ["site-a", null],
    ]);
  });
});
