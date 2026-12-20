// SPDX-License-Identifier: MIT
import express from "express";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ settings: new Map<string, unknown>(), audits: [] as Array<{ action: string; detail?: string }> }));
vi.mock("../../../src/lib/settings/site-settings.js", () => ({
  getSiteId: async () => "site-a",
  getSiteSetting: async (_site: string, key: string) => mocks.settings.get(key) ?? null,
  getSiteSettings: async (_site: string, keys: string[]) => Object.fromEntries(keys.filter((key) => mocks.settings.has(key)).map((key) => [key, mocks.settings.get(key)])),
  setSiteSetting: async (_site: string, key: string, value: unknown) => void mocks.settings.set(key, value),
}));
vi.mock("../../../src/middleware/auth.js", () => ({
  requireCapability: () => (req: express.Request, _res: express.Response, next: express.NextFunction) => {
    req.session = { userId: "u-1", siteId: "site-a", role: "administrator", email: "a@example.test", iat: 0 };
    next();
  },
}));
vi.mock("../../../src/lib/security/audit-log.js", () => ({
  auditFromRequest: (_req: unknown, action: string, extra: { detail?: string } = {}) => void mocks.audits.push({ action, ...(extra.detail ? { detail: extra.detail } : {}) }),
}));

import router from "../../../src/routes/auth/api-keys.js";

let server: Server;
let base: string;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use("/api/api-keys", router);
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve()))));

beforeEach(() => {
  mocks.settings = new Map();
  mocks.audits = [];
});

const put = (body: unknown) =>
  fetch(`${base}/api/api-keys/settings`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

describe("Settings → API: the public API policy (justflows-ce#406)", () => {
  it("reads the policy beside the management settings", async () => {
    const body = (await (await fetch(`${base}/api/api-keys/settings`)).json()) as Record<string, unknown>;
    expect(body).toMatchObject({ publicApiEnabled: false, publicApiMode: "off", publicApiAllowedIps: [], publicApiAllowedOrigins: [], publicApiTokenRateLimit: 600 });
  });

  it("saves the restricted mode with its lists, and audits each change", async () => {
    const res = await put({ publicApiMode: "restricted", publicApiAllowedIps: ["198.51.100.0/24"], publicApiAllowedOrigins: ["https://shop.example.com"], publicApiTokenRateLimit: 900 });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ publicApiEnabled: true, publicApiMode: "restricted", publicApiAllowedIps: ["198.51.100.0/24"], publicApiAllowedOrigins: ["https://shop.example.com"], publicApiTokenRateLimit: 900 });
    expect(mocks.audits.map((entry) => entry.action)).toEqual([
      "public_api.toggled",
      "public_api.mode_changed",
      "public_api.allowed_ips_changed",
      "public_api.allowed_origins_changed",
      "public_api.rate_limit_changed",
    ]);
    expect(mocks.audits[1]).toEqual({ action: "public_api.mode_changed", detail: "off -> restricted" });
  });

  it("does not report a toggle between the two open modes, and audits nothing when nothing changed", async () => {
    mocks.settings.set("public_api_mode", "public");
    await put({ publicApiMode: "restricted" });
    expect(mocks.audits.map((entry) => entry.action)).toEqual(["public_api.mode_changed"]);
    mocks.audits = [];
    await put({ publicApiMode: "restricted" });
    expect(mocks.audits).toEqual([]);
  });

  it.each([
    [{ publicApiMode: "everyone" }],
    [{ publicApiAllowedIps: ["example.com"] }],
    [{ publicApiAllowedOrigins: ["not an origin"] }],
    [{ publicApiTokenRateLimit: 0 }],
  ])("refuses %o", async (body) => {
    expect((await put(body)).status).toBe(400);
    expect(mocks.settings.size).toBe(0);
  });

  it("maps the old on/off switch, never opening a restricted API", async () => {
    await put({ publicApiEnabled: true });
    expect(mocks.settings.get("public_api_mode")).toBe("public");
    mocks.settings.set("public_api_mode", "restricted");
    await put({ publicApiEnabled: true });
    expect(mocks.settings.get("public_api_mode")).toBe("restricted");
    await put({ publicApiEnabled: false });
    expect(mocks.settings.get("public_api_mode")).toBe("off");
    await put({ publicApiEnabled: false, publicApiMode: "public" });
    expect(mocks.settings.get("public_api_mode")).toBe("public");
  });
});
