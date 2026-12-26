// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it, vi } from "vitest";

/** A content type whose switch is off (#408) takes no new entries, edits or publishes. */
const mocks = vi.hoisted(() => ({
  enforce: vi.fn(),
  gate: vi.fn(),
  apply: vi.fn(),
}));
vi.mock("../../../src/lib/tenancy/quotas.js", () => ({ enforceQuota: mocks.enforce }));
vi.mock("../../../src/lib/tenancy/restrictions.js", () => ({ publishRefusal: async () => null }));
vi.mock("../../../src/lib/content/content-types-db.js", () => ({
  getContentTypeBySlug: async (slug: string) => ({ slug, settings: {} }),
}));
vi.mock("../../../src/lib/content/content-revisions.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/lib/content/content-revisions.js")>()),
  getWorkingRevision: async () => null,
  upsertWorkingRevision: async () => null,
  applySnapshotToContent: mocks.apply,
  insertHistoricalIfChanged: async () => null,
  insertHistoricalSnapshot: async () => undefined,
  archiveThenDeleteWorking: async () => undefined,
  pruneHistoricalForContent: async () => undefined,
}));
vi.mock("../../../src/lib/plugins/plugin-runtime.js", () => ({
  getRuntimeHooks: () => ({ dispatchGate: mocks.gate, dispatchAction: async () => undefined, applyFilter: async (_key: string, value: unknown) => value }),
}));
vi.mock("../../../src/lib/security/audit-log.js", () => ({ auditLog: async () => undefined }));
vi.mock("../../../src/lib/content/content-public.js", () => ({ invalidateContentCache: () => undefined }));
vi.mock("../../../src/lib/database/db.js", () => {
  const client = { query: async () => [], run: async () => undefined, transaction: async <T>(fn: (tx: unknown) => Promise<T>) => fn(client) };
  return { getDb: async () => client };
});

import { applyDraftUpdate, contentTypeSwitchedOff, createContentEntry, publishRow, saveWorkingRow } from "../../../src/lib/content/content-write.js";

const actor = { siteId: "site-a", userId: "owner", role: "administrator" };
const product = { id: "1", site_id: "site-a", type: "product", title: "Lamp", slug: "lamp", status: "draft", version: 1, fields: {}, blocks: { version: 1, blocks: [] } };
const off = { status: 403, error: "This feature is turned off for this website.", code: "feature_disabled", meter: "feature.contentType.product" };
function response() { const res = { status: vi.fn(), json: vi.fn() }; res.status.mockReturnValue(res); return res; }

beforeEach(() => {
  vi.clearAllMocks();
  mocks.enforce.mockImplementation(async (key: string) => (key === "feature.contentType.product" ? off : null));
});

describe("a switched-off content type", () => {
  it("checks the type's own switch: Pages and Posts by name", async () => {
    await contentTypeSwitchedOff("page", "site-a");
    await contentTypeSwitchedOff("post", "site-a");
    await contentTypeSwitchedOff("product", "site-a");
    expect(mocks.enforce.mock.calls).toEqual([["feature.pages", "site-a", 0], ["feature.posts", "site-a", 0], ["feature.contentType.product", "site-a", 0]]);
  });

  it("refuses a new entry with 403 feature_disabled", async () => {
    const result = await createContentEntry({ type: "product", title: "Lamp" } as never, actor as never);
    expect(result).toEqual({ status: 403, body: { error: off.error, code: "feature_disabled", meter: "feature.contentType.product" } });
    expect(mocks.gate).not.toHaveBeenCalled();
  });

  it("refuses edits, saves and publishing before any gate or write", async () => {
    for (const write of [
      (res: ReturnType<typeof response>) => applyDraftUpdate(product, { title: "New" } as never, actor as never, res),
      (res: ReturnType<typeof response>) => saveWorkingRow(product, { title: "New" }, actor as never, res),
      (res: ReturnType<typeof response>) => publishRow(product, {}, actor as never, res),
    ]) {
      const res = response();
      await write(res);
      expect(res.status).toHaveBeenCalledWith(403);
      expect(res.json).toHaveBeenCalledWith({ error: off.error, code: "feature_disabled", meter: "feature.contentType.product" });
    }
    expect(mocks.gate).not.toHaveBeenCalled();
    expect(mocks.apply).not.toHaveBeenCalled();
  });

  it("leaves other types alone", async () => {
    expect(await contentTypeSwitchedOff("post", "site-a")).toBeNull();
    const result = await createContentEntry({ type: "event", title: "Launch" } as never, actor as never).catch(() => null);
    expect(result?.status).not.toBe(403);
  });
});
