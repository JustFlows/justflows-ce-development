// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it, vi } from "vitest";

/** A restricted workspace (workspace_restrictions) keeps drafts but publishes and schedules nothing. */
const mocks = vi.hoisted(() => ({
  refusal: vi.fn(),
  apply: vi.fn(),
  gate: vi.fn(),
  rows: [] as Array<Record<string, unknown>>,
  runs: [] as string[],
}));
vi.mock("../../../src/lib/tenancy/restrictions.js", () => ({
  publishRefusal: mocks.refusal,
  RESTRICTED_PUBLISH_ERROR: "This workspace cannot publish yet.",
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
vi.mock("../../../src/lib/navigation/permalinks-db.js", () => ({
  uniquePermalinkSlug: async (value: { slug: string }) => value.slug,
  rememberContentPermalink: async () => undefined,
  PermalinkConflictError: class extends Error {},
}));
vi.mock("../../../src/lib/content/content-public.js", () => ({ invalidateContentCache: () => undefined }));
vi.mock("../../../src/lib/cdn/cdn-purge.js", () => ({ purgeCdnCache: async () => undefined }));
vi.mock("../../../src/lib/security/audit-log.js", () => ({ auditLog: async () => undefined }));
vi.mock("../../../src/lib/http/webhooks.js", () => ({ enqueueWebhookEvent: async () => undefined }));
/** Every content type switched on (#408). */
vi.mock("../../../src/lib/tenancy/quotas.js", () => ({ enforceQuota: async () => null }));
vi.mock("../../../src/lib/database/db.js", () => {
  const client = {
    query: async () => mocks.rows,
    run: async (sql: string) => { mocks.runs.push(sql); },
    transaction: async <T>(fn: (tx: unknown) => Promise<T>) => fn(client),
  };
  return { getDb: async () => client };
});

import { publishRow } from "../../../src/lib/content/content-write.js";
import { ScheduleError, setContentSchedule, transitionScheduledContent } from "../../../src/lib/content/content-scheduling-db.js";

const actor = { siteId: "site-a", userId: "owner", role: "administrator" };
const draft = { id: "1", site_id: "site-a", type: "post", title: "Post", slug: "post", status: "draft", version: 1, fields: {}, blocks: { version: 1, blocks: [] } };
const refused = { error: "This workspace cannot publish yet.", code: "workspace_restricted", url: "/admin/plugins/justflows.kyc/verify" };
function response() { const res = { status: vi.fn(), json: vi.fn() }; res.status.mockReturnValue(res); return res; }
const future = new Date(Date.now() + 86_400_000).toISOString();

beforeEach(() => {
  vi.clearAllMocks();
  mocks.rows = [];
  mocks.runs = [];
  mocks.apply.mockResolvedValue(true);
});

describe("publishing on a restricted workspace", () => {
  it("refuses to publish with 403 workspace_restricted, before any gate or write", async () => {
    mocks.refusal.mockResolvedValue(refused);
    const res = response();
    await publishRow(draft, {}, actor, res);
    expect(mocks.refusal).toHaveBeenCalledWith("site-a");
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith(refused);
    expect(mocks.gate).not.toHaveBeenCalled();
    expect(mocks.apply).not.toHaveBeenCalled();
  });

  it("publishes as before when the workspace is not restricted", async () => {
    mocks.refusal.mockResolvedValue(null);
    mocks.rows = [draft];
    await publishRow(draft, {}, actor, response());
    expect(mocks.apply).toHaveBeenCalledWith("1", "site-a", expect.anything(), expect.objectContaining({ status: "published" }));
  });

  it("refuses a publish date, but still lets staff clear a schedule", async () => {
    mocks.refusal.mockResolvedValue(refused);
    mocks.rows = [draft];
    const scheduled = setContentSchedule("1", actor as never, { publishOn: future, unpublishOn: null, expectedVersion: 1 });
    await expect(scheduled).rejects.toBeInstanceOf(ScheduleError);
    await expect(setContentSchedule("1", actor as never, { publishOn: future, unpublishOn: null, expectedVersion: 1 })).rejects.toMatchObject({ status: 403 });
    expect(mocks.runs).toEqual([]);
    await setContentSchedule("1", actor as never, { publishOn: null, unpublishOn: null, expectedVersion: 1 }).catch(() => undefined);
    expect(mocks.runs.some((sql) => sql.startsWith("UPDATE content SET publish_on"))).toBe(true);
  });

  it("leaves a due entry scheduled until the restriction lifts", async () => {
    mocks.refusal.mockResolvedValue(refused);
    mocks.rows = [{ ...draft, status: "scheduled", publish_on: new Date(Date.now() - 1000).toISOString() }];
    expect(await transitionScheduledContent("1", "site-a")).toBe(false);
    expect(mocks.runs).toEqual([]);
    expect(mocks.gate).not.toHaveBeenCalled();
  });
});
