// SPDX-License-Identifier: MIT

import express from "express";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const listAuditLog = vi.fn(async (_query: Record<string, unknown>) => [{ id: "e1" }]);
const countAuditLog = vi.fn(async (_query: Record<string, unknown>) => 120);

vi.mock("../../../../src/middleware/auth.js", () => ({
  requireRole: () => (_req: express.Request, _res: express.Response, next: express.NextFunction) => next(),
}));
vi.mock("../../../../src/lib/security/audit-log.js", () => ({
  AUDIT_ACTIONS: ["auth.login", "content.published"],
  SECURITY_AUDIT_ACTIONS: ["auth.login"],
  auditRetentionDays: () => 365,
  listAuditLog,
  countAuditLog,
  pruneAuditLog: vi.fn(),
  auditFromRequest: vi.fn(),
  auditWriteStatus: () => ({ ok: true }),
  deleteSecurityAuditLog: vi.fn(),
  exportSecurityAuditLog: vi.fn(),
  MAX_AUDIT_EXPORT_ROWS: 5000,
}));
vi.mock("../../../../src/lib/security/security-notifications.js", () => ({
  getSecurityNotificationStatus: vi.fn(),
  setSecurityNotificationSettings: vi.fn(),
}));

const { default: auditRoutes } = await import("../../../../src/routes/system/audit.js");

let server: Server;
let base = "";

beforeAll(async () => {
  const app = express();
  app.use((req, _res, next) => {
    (req as unknown as { session: { siteId: string } }).session = { siteId: "site-1" };
    next();
  });
  app.use("/api/audit", auditRoutes);
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise((r) => server.close(() => r(null))));
beforeEach(() => vi.clearAllMocks());

describe("GET /api/audit numbered pages", () => {
  it("keeps the old shape without page", async () => {
    const body = await (await fetch(`${base}/api/audit`)).json();
    expect(body.entries).toHaveLength(1);
    expect(body).not.toHaveProperty("total");
    expect(countAuditLog).not.toHaveBeenCalled();
  });

  it("returns total, page and pageSize and reads that page", async () => {
    const body = await (await fetch(`${base}/api/audit?page=2&pageSize=50&action=auth.login`)).json();
    expect(body).toMatchObject({ total: 120, page: 2, pageSize: 50 });
    expect(countAuditLog).toHaveBeenCalledWith(expect.objectContaining({ siteId: "site-1", action: "auth.login" }));
    expect(listAuditLog).toHaveBeenCalledWith(expect.objectContaining({ action: "auth.login", limit: 50, page: 2 }));
  });

  it("clamps the page to the last one", async () => {
    const body = await (await fetch(`${base}/api/audit?page=9&pageSize=50`)).json();
    expect(body.page).toBe(3);
    expect(listAuditLog).toHaveBeenCalledWith(expect.objectContaining({ page: 3 }));
  });

  it("answers page 1 for an empty trail", async () => {
    countAuditLog.mockResolvedValueOnce(0);
    const body = await (await fetch(`${base}/api/audit?page=4`)).json();
    expect(body).toMatchObject({ total: 0, page: 1, pageSize: 50 });
  });
});
