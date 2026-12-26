// SPDX-License-Identifier: MIT
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

/** Queued files live in `<tmpdir>/justflows-import`; a folder of its own for this file. */
const testTmp = mkdtempSync(path.join(tmpdir(), "jf-queued-import-"));
process.env.TMPDIR = testTmp;
const dir = path.join(testTmp, "justflows-import");
mkdirSync(dir, { recursive: true });
const fixture = readFileSync(new URL("../../fixtures/wordpress/sample-export.xml", import.meta.url));

const state = vi.hoisted(() => ({
  handlers: new Map<string, { maxAttempts: number; timeoutMs?: number; run: (row: { payload: unknown }) => Promise<{ success: boolean; final?: boolean; message?: string }> }>(),
  enqueued: [] as Array<{ name: string; options: Record<string, unknown> }>,
  ran: [] as string[],
  sites: ["site-1"],
  contexts: [] as unknown[],
}));
vi.mock("../../../src/lib/plugins/plugin-jobs.js", () => ({
  getDurableJobQueue: () => ({
    register: (name: string, handler: never) => state.handlers.set(name, handler),
    enqueue: async (name: string, options: Record<string, unknown>) => {
      state.enqueued.push({ name, options });
      return "row-1";
    },
  }),
  siteJobContext: async (siteId: string) => ({ siteId }),
}));
vi.mock("../../../src/lib/tenancy/connections.js", () => ({
  eachActiveSite: async (fn: (siteId: string) => Promise<void>, options: { siteId?: string }) => {
    for (const site of state.sites) if (!options.siteId || options.siteId === site) await fn(site);
  },
}));
vi.mock("../../../src/lib/tenancy/context.js", () => ({
  runWithTenant: (context: unknown, fn: () => unknown) => {
    state.contexts.push(context);
    return fn();
  },
}));
vi.mock("../../../src/lib/import/import-jobs.js", () => ({
  runImportJob: async (id: string, work: (job: { progress: () => void; signal: AbortSignal }) => Promise<unknown>) => {
    state.ran.push(id);
    await work({ progress: () => undefined, signal: new AbortController().signal });
  },
}));
const runWordPressImport = vi.fn(async () => ({ created: { posts: 1 } }));
vi.mock("../../../src/lib/import/wordpress/importer.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/lib/import/wordpress/importer.js")>()),
  runWordPressImport: (...args: unknown[]) => runWordPressImport(...(args as [])),
}));
vi.mock("../../../src/lib/import/wordpress/store.js", () => ({ createImportStore: (actor: unknown) => ({ actor }) }));

const queued = await import("../../../src/lib/import/wordpress/queued-import.js");

function upload(name: string, body: Buffer | string = fixture): string {
  const file = path.join(dir, name);
  writeFileSync(file, body);
  return file;
}

const base = { importId: "job-1", siteId: "site-1", userId: "user-1", role: "administrator", isPackage: false, zipPath: null, options: { dryRun: false, keepStatus: false, importMedia: false, createRedirects: false } };

beforeEach(() => {
  state.enqueued.length = 0;
  state.ran.length = 0;
  state.contexts.length = 0;
  state.sites = ["site-1"];
  runWordPressImport.mockClear();
});
afterAll(() => rmSync(testTmp, { recursive: true, force: true }));

describe("queued WordPress import", () => {
  it("registers once as a single-attempt job with a long deadline", () => {
    queued.registerQueuedWordPressImport();
    queued.registerQueuedWordPressImport();
    const handler = state.handlers.get(queued.WORDPRESS_IMPORT_JOB)!;
    expect(handler.maxAttempts).toBe(1);
    expect(handler.timeoutMs).toBe(queued.QUEUED_IMPORT_TIMEOUT_MS);
  });

  it("runs on the site it was queued for, in that site's context, and removes the file", async () => {
    const filePath = upload("a.xml");
    await queued.enqueueWordPressImport({ ...base, filePath });
    expect(state.enqueued[0]).toMatchObject({ name: queued.WORDPRESS_IMPORT_JOB, options: { siteId: "site-1" } });
    const result = await state.handlers.get(queued.WORDPRESS_IMPORT_JOB)!.run({ payload: state.enqueued[0]!.options["payload"] });
    expect(result).toEqual({ success: true });
    expect(state.ran).toEqual(["job-1"]);
    expect(state.contexts).toEqual([{ siteId: "site-1" }]);
    expect(runWordPressImport).toHaveBeenCalledTimes(1);
    expect((runWordPressImport.mock.calls[0] as unknown[])[2]).toEqual({ actor: { siteId: "site-1", userId: "user-1", role: "administrator" } });
    expect(existsSync(filePath)).toBe(false);
  });

  it("refuses a payload whose file is outside the import temp folder", async () => {
    const result = await state.handlers.get(queued.WORDPRESS_IMPORT_JOB)!.run({ payload: { ...base, filePath: "/etc/passwd" } });
    expect(result).toMatchObject({ success: false, final: true });
    expect(runWordPressImport).not.toHaveBeenCalled();
  });

  it("removes the files when the site is no longer active", async () => {
    const filePath = upload("b.xml");
    state.sites = [];
    const result = await state.handlers.get(queued.WORDPRESS_IMPORT_JOB)!.run({ payload: { ...base, filePath } });
    expect(result).toMatchObject({ success: false, final: true });
    expect(existsSync(filePath)).toBe(false);
  });

  it("says so when the upload is not on this machine", async () => {
    await expect(queued.runQueuedWordPressImport({ ...base, filePath: path.join(dir, "gone.xml") }, { jobId: "job-1", progress: () => undefined, signal: new AbortController().signal })).rejects.toThrow("same machine");
  });

  it("says so when a queued package is not on this machine", async () => {
    await expect(queued.runQueuedWordPressImport({ ...base, isPackage: true, filePath: path.join(dir, "gone.zip") }, { jobId: "job-1", progress: () => undefined, signal: new AbortController().signal })).rejects.toThrow("same machine");
  });

  it("keeps the real error for a queued file that is there but unreadable", async () => {
    const filePath = upload("broken.zip", "not a zip");
    await expect(queued.runQueuedWordPressImport({ ...base, isPackage: true, filePath }, { jobId: "job-1", progress: () => undefined, signal: new AbortController().signal })).rejects.toThrow("not a readable .zip");
    expect(existsSync(filePath)).toBe(false);
  });
});
