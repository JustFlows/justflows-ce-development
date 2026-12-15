// SPDX-License-Identifier: MIT

import express from "express";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const listWebhookDeliveries = vi.fn(async (..._args: unknown[]) => [{ id: "d1" }]);
const countWebhookDeliveries = vi.fn(async (..._args: unknown[]) => 120);

vi.mock("../../../../src/middleware/auth.js", () => ({
  requireRole: () => (_req: express.Request, _res: express.Response, next: express.NextFunction) => next(),
}));
vi.mock("../../../../src/lib/http/webhooks.js", () => ({
  createWebhook: vi.fn(),
  deleteWebhook: vi.fn(),
  listWebhookDeliveries,
  countWebhookDeliveries,
  listWebhookEventTypes: vi.fn(async () => []),
  listWebhooks: vi.fn(async () => []),
  redeliverWebhook: vi.fn(),
  rotateWebhookSecret: vi.fn(),
  updateWebhook: vi.fn(),
}));

const { default: router } = await import("../../../../src/routes/settings/webhooks.js");

let server: Server;
let base = "";
const endpointId = "bd922cab-6845-4035-bbdb-4fabbe06f87a";

beforeAll(async () => {
  const app = express();
  app.use((req, _res, next) => {
    (req as unknown as { session: { siteId: string } }).session = { siteId: "site-1" };
    next();
  });
  app.use("/api/webhooks", router);
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/webhooks/deliveries/history`;
});
afterAll(() => new Promise((r) => server.close(() => r(null))));
beforeEach(() => vi.clearAllMocks());

describe("GET /api/webhooks/deliveries/history numbered pages", () => {
  it("keeps the old shape without page", async () => {
    const body = await (await fetch(base)).json();
    expect(body).toEqual({ deliveries: [{ id: "d1" }] });
    expect(listWebhookDeliveries).toHaveBeenCalledWith("site-1", undefined);
    expect(countWebhookDeliveries).not.toHaveBeenCalled();
  });

  it("returns total, page and pageSize, filtered by endpoint", async () => {
    const body = await (await fetch(`${base}?page=2&pageSize=50&endpointId=${endpointId}`)).json();
    expect(body).toMatchObject({ total: 120, page: 2, pageSize: 50 });
    expect(countWebhookDeliveries).toHaveBeenCalledWith("site-1", endpointId);
    expect(listWebhookDeliveries).toHaveBeenCalledWith("site-1", endpointId, { limit: 50, offset: 50 });
  });

  it("clamps the page to the last one and rejects a bad page", async () => {
    const body = await (await fetch(`${base}?page=40`)).json();
    expect(body.page).toBe(3);
    expect(listWebhookDeliveries).toHaveBeenCalledWith("site-1", undefined, { limit: 50, offset: 100 });
    expect((await fetch(`${base}?page=0`)).status).toBe(400);
  });
});
