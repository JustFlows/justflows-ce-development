// SPDX-License-Identifier: MIT
import express from "express";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

process.env.APP_SECRET = "test-secret-that-is-at-least-32-characters-long";
/** Uploads land in `<tmpdir>/justflows-import`; a folder of its own shows what is left behind. */
const testTmp = mkdtempSync(path.join(tmpdir(), "jf-import-route-"));
process.env.TMPDIR = testTmp;
const leftFiles = () => {
  try {
    return readdirSync(path.join(testTmp, "justflows-import"));
  } catch {
    return [];
  }
};

const archives = vi.hoisted(() => ({
  opened: [] as Array<{ path: string; closed: boolean }>,
  fail: "",
}));
vi.mock("../../../../src/lib/import/wordpress/uploads-archive.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../../src/lib/import/wordpress/uploads-archive.js")>();
  return {
    ...actual,
    openUploadsArchive: async (zipPath: string) => {
      if (archives.fail) throw new actual.UploadsArchiveError(archives.fail);
      const record = { path: zipPath, closed: false };
      archives.opened.push(record);
      return { files: 1, has: () => true, read: async () => ({ data: Buffer.alloc(0), mimeType: "image/jpeg" }), close: () => (record.closed = true) };
    },
  };
});

const packages = vi.hoisted(() => ({
  opened: [] as Array<{ path: string; closed: boolean }>,
  fail: "",
  /** Whether the package holds an uploads folder. */
  uploads: false,
}));
vi.mock("../../../../src/lib/import/wordpress/package-archive.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../../src/lib/import/wordpress/package-archive.js")>();
  const { readFileSync } = await import("node:fs");
  const xml = readFileSync(new URL("../../../fixtures/wordpress/sample-export.xml", import.meta.url));
  return {
    ...actual,
    openWordPressPackage: async (zipPath: string) => {
      if (packages.fail) throw new actual.WordPressPackageError(packages.fail);
      const record = { path: zipPath, closed: false };
      packages.opened.push(record);
      return {
        xml,
        site: { theme: { name: "Twenty Twenty-Five", blockTheme: true } },
        uploads: packages.uploads ? { files: 1, has: () => true, read: async () => ({ data: Buffer.alloc(0), mimeType: "image/jpeg" }), close: () => undefined } : null,
        has: () => false,
        read: async () => ({ data: Buffer.alloc(0), mimeType: "image/webp" }),
        close: () => (record.closed = true),
      };
    },
  };
});

let role = "administrator";
vi.mock("../../../../src/middleware/auth.js", () => ({
  requireRole:
    (...roles: string[]) =>
    (_req: express.Request, res: express.Response, next: express.NextFunction) => {
      if (roles.includes(role)) return next();
      res.status(403).json({ error: "forbidden" });
    },
}));

const features = vi.hoisted(() => ({ off: new Set<string>() }));
vi.mock("../../../../src/lib/tenancy/site-features.js", () => ({
  siteFeatureEnabled: async (key: string) => !features.off.has(key),
}));

const runWordPressImport = vi.fn();
vi.mock("../../../../src/lib/import/wordpress/importer.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../src/lib/import/wordpress/importer.js")>()),
  runWordPressImport: (...args: unknown[]) => runWordPressImport(...args),
}));
const createImportStore = vi.fn(() => ({}));
vi.mock("../../../../src/lib/import/wordpress/store.js", () => ({
  createImportStore: (...args: unknown[]) => createImportStore(...(args as [])),
}));

const jobs = vi.hoisted(() => ({
  running: null as null | { id: string },
  started: [] as Array<{ input: unknown; context: { progress: unknown; signal: AbortSignal } }>,
  job: {
    id: "job-1",
    siteId: "site-1",
    kind: "wordpress",
    status: "running",
    phase: "media",
    done: 2,
    total: 4,
    progress: 28,
    options: { dryRun: false },
    report: null as unknown,
    error: null as string | null,
    startedBy: "user-1",
    createdAt: Date.UTC(2026, 11, 11),
    updatedAt: Date.UTC(2026, 11, 11),
  },
  cancel: vi.fn(async () => true),
  remove: vi.fn(async () => true),
}));
const queued = vi.hoisted(() => ({ enqueued: [] as Array<Record<string, unknown>>, stored: [] as unknown[] }));
vi.mock("../../../../src/lib/import/wordpress/queued-import.js", () => ({
  registerQueuedWordPressImport: () => undefined,
  enqueueWordPressImport: async (input: Record<string, unknown>) => {
    queued.enqueued.push(input);
  },
}));
vi.mock("../../../../src/lib/import/import-jobs.js", () => ({
  queueImportJob: async (input: unknown) => {
    queued.stored.push(input);
    return "job-1";
  },
  runningImportJob: async () => jobs.running,
  startImportJob: async (input: unknown, work: (context: { progress: unknown; signal: AbortSignal }) => Promise<unknown>) => {
    const context = { progress: () => undefined, signal: new AbortController().signal };
    jobs.started.push({ input, context });
    await work(context);
    return "job-1";
  },
  getImportJob: async (id: string, siteId: string) => (id === jobs.job.id && siteId === jobs.job.siteId ? jobs.job : null),
  currentImportJob: async (siteId: string) => (siteId === jobs.job.siteId ? jobs.job : null),
  requestImportJobCancel: (...args: unknown[]) => jobs.cancel(...(args as [])),
  deleteImportJob: (...args: unknown[]) => jobs.remove(...(args as [])),
}));

const { default: importRoutes } = await import("../../../../src/routes/content/import.js");
const fixture = readFileSync(new URL("../../../fixtures/wordpress/sample-export.xml", import.meta.url));

let server: Server;
let base = "";

/** Serve the import routes on a port of their own. */
async function listen(routes: express.Router): Promise<Server> {
  const app = express();
  app.use((req, _res, next) => {
    (req as unknown as { session: unknown }).session = { siteId: "site-1", userId: "user-1", role };
    next();
  });
  app.use("/api/import", routes);
  const started = app.listen(0);
  await new Promise((resolve) => started.once("listening", resolve));
  return started;
}

beforeAll(async () => {
  server = await listen(importRoutes);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await new Promise((resolve) => server.close(() => resolve(null)));
  rmSync(testTmp, { recursive: true, force: true });
});

beforeEach(() => {
  role = "administrator";
  features.off.clear();
  jobs.running = null;
  archives.opened.length = 0;
  archives.fail = "";
  packages.opened.length = 0;
  packages.fail = "";
  packages.uploads = false;
  jobs.started.length = 0;
  queued.enqueued.length = 0;
  queued.stored.length = 0;
  delete process.env.JF_PROCESS_ROLE;
  jobs.cancel.mockClear().mockResolvedValue(true);
  jobs.remove.mockClear().mockResolvedValue(true);
  runWordPressImport.mockReset();
  runWordPressImport.mockResolvedValue({
    dryRun: false,
    found: { posts: 3, pages: 1, attachments: 1, categories: 2, tags: 2, skipped: 2 },
    created: { posts: 3, pages: 1, media: 2, categories: 2, tags: 2, redirects: 0 },
    alreadyImported: 1,
  });
});

function upload(body: Buffer | string, name: string, fields: Record<string, string> = {}, zip?: { name: string; body: string }) {
  const form = new FormData();
  for (const [key, value] of Object.entries(fields)) form.append(key, value);
  form.append("file", new Blob([typeof body === "string" ? body : new Uint8Array(body)]), name);
  if (zip) form.append("uploads", new Blob([zip.body]), zip.name);
  return fetch(`${base}/api/import/wordpress`, { method: "POST", body: form });
}

describe("POST /api/import/wordpress", () => {
  it("starts a background job that imports as drafts with media and without redirects by default", async () => {
    const res = await upload(fixture, "export.xml");
    expect(res.status).toBe(202);
    expect(runWordPressImport.mock.calls[0]![1]).toEqual({ dryRun: false, keepStatus: false, importMedia: true, createRedirects: false, importDesign: false });
    expect(createImportStore).toHaveBeenCalledWith({ siteId: "site-1", userId: "user-1", role: "administrator" });
    expect(jobs.started[0]!.input).toMatchObject({ siteId: "site-1", kind: "wordpress", startedBy: "user-1" });
    expect(runWordPressImport.mock.calls[0]![4]).toEqual({ progress: jobs.started[0]!.context.progress, signal: jobs.started[0]!.context.signal });
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ ok: true, jobId: "job-1", job: { id: "job-1", status: "running", phase: "media", done: 2, total: 4, progress: 28 } });
  });

  it("answers a dry run with the report straight away", async () => {
    const res = await upload(fixture, "export.xml", { dryRun: "true" });
    expect(res.status).toBe(200);
    expect(jobs.started).toHaveLength(0);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ ok: true, imported: { posts: 3, pages: 1, skipped: 3 }, created: { media: 2 } });
  });

  it("runs one import per site at a time", async () => {
    jobs.running = { id: "job-0" };
    const res = await upload(fixture, "export.xml");
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ jobId: "job-0" });
    expect(runWordPressImport).not.toHaveBeenCalled();
  });

  it("reads the option fields", async () => {
    await upload(fixture, "EXPORT.XML", { dryRun: "true", keepStatus: "1", importMedia: "off", createRedirects: "on" });
    expect(runWordPressImport.mock.calls[0]![1]).toEqual({ dryRun: true, keepStatus: true, importMedia: false, createRedirects: true, importDesign: false });
    const parsed = runWordPressImport.mock.calls[0]![3] as { items: unknown[] };
    expect(parsed.items).toHaveLength(12);
  });

  it("turns redirects off when the plan has no Redirects", async () => {
    features.off.add("feature.redirects");
    await upload(fixture, "export.xml", { dryRun: "true", createRedirects: "true" });
    expect(runWordPressImport.mock.calls[0]![1]).toMatchObject({ createRedirects: false });
  });

  it("leaves menus out when the plan has no Design", async () => {
    features.off.add("feature.design");
    await upload(fixture, "export.xml", { dryRun: "true" });
    expect(runWordPressImport.mock.calls[0]![1]).toMatchObject({ importMenus: false });
  });

  it("passes the chosen home page on, and ignores a value that is not a post id", async () => {
    await upload(fixture, "export.xml", { dryRun: "true", homePage: "20" });
    expect(runWordPressImport.mock.calls[0]![1]).toMatchObject({ homePage: "20" });
    await upload(fixture, "export.xml", { dryRun: "true", homePage: "../20" });
    expect(runWordPressImport.mock.calls[1]![1]).not.toHaveProperty("homePage");
  });

  it("refuses a missing file, a file that is not .xml or .zip, and a file that is not a WordPress export", async () => {
    const empty = await fetch(`${base}/api/import/wordpress`, { method: "POST", body: new FormData() });
    expect(empty.status).toBe(400);
    expect((await upload(fixture, "export.txt")).status).toBe(400);
    const notWxr = await upload("<html><body>nope</body></html>", "page.xml");
    expect(notWxr.status).toBe(422);
    expect(((await notWxr.json()) as { error: string }).error).toMatch(/WordPress WXR export/);
    expect(runWordPressImport).not.toHaveBeenCalled();
  });

  it("is for administrators only", async () => {
    role = "editor";
    expect((await upload(fixture, "export.xml")).status).toBe(403);
    expect(runWordPressImport).not.toHaveBeenCalled();
  });
});

describe("import jobs", () => {
  it("reads the current job and a job by id for this site only", async () => {
    const current = await fetch(`${base}/api/import/jobs/current`);
    expect(await current.json()).toMatchObject({ job: { id: "job-1", status: "running", createdAt: "2026-12-11T00:00:00.000Z" } });
    expect((await fetch(`${base}/api/import/jobs/job-1`)).status).toBe(200);
    expect((await fetch(`${base}/api/import/jobs/other`)).status).toBe(404);
  });

  it("cancels a running job and dismisses a finished one", async () => {
    expect((await fetch(`${base}/api/import/jobs/job-1/cancel`, { method: "POST" })).status).toBe(200);
    expect(jobs.cancel).toHaveBeenCalledWith("job-1", "site-1");
    jobs.cancel.mockResolvedValue(false);
    expect((await fetch(`${base}/api/import/jobs/job-1/cancel`, { method: "POST" })).status).toBe(409);
    expect((await fetch(`${base}/api/import/jobs/job-1`, { method: "DELETE" })).status).toBe(200);
    expect(jobs.remove).toHaveBeenCalledWith("job-1", "site-1");
    jobs.remove.mockResolvedValue(false);
    expect((await fetch(`${base}/api/import/jobs/job-1`, { method: "DELETE" })).status).toBe(409);
  });

  it("is for administrators only", async () => {
    role = "editor";
    expect((await fetch(`${base}/api/import/jobs/current`)).status).toBe(403);
    expect((await fetch(`${base}/api/import/jobs/job-1/cancel`, { method: "POST" })).status).toBe(403);
    expect(jobs.cancel).not.toHaveBeenCalled();
  });
});

describe("POST /api/import/wordpress with an uploads .zip", () => {
  const zip = { name: "uploads.zip", body: "PK fake" };

  it("hands the .zip to the job, which closes and removes it when done", async () => {
    const res = await upload(fixture, "export.xml", {}, zip);
    expect(res.status).toBe(202);
    expect(archives.opened).toHaveLength(1);
    const control = runWordPressImport.mock.calls[0]![4] as { uploads?: unknown };
    expect(control.uploads).toBeDefined();
    expect(jobs.started[0]!.input).toMatchObject({ options: { uploadsArchive: true } });
    await vi.waitFor(() => expect(archives.opened[0]!.closed).toBe(true));
    await vi.waitFor(() => expect(leftFiles()).toEqual([]));
  });

  it("uses the .zip for a preview, then removes it", async () => {
    const res = await upload(fixture, "export.xml", { dryRun: "true" }, zip);
    expect(res.status).toBe(200);
    expect((runWordPressImport.mock.calls[0]![4] as { uploads?: unknown }).uploads).toBeDefined();
    await vi.waitFor(() => expect(archives.opened[0]!.closed).toBe(true));
    await vi.waitFor(() => expect(leftFiles()).toEqual([]));
  });

  it("ignores the .zip when media import is off", async () => {
    const res = await upload(fixture, "export.xml", { importMedia: "false" }, zip);
    expect(res.status).toBe(202);
    expect(archives.opened).toHaveLength(0);
    await vi.waitFor(() => expect(leftFiles()).toEqual([]));
  });

  it("refuses a file that is not a .zip, or a .zip it cannot read, and keeps nothing", async () => {
    expect((await upload(fixture, "export.xml", {}, { name: "uploads.tar", body: "x" })).status).toBe(400);
    archives.fail = "The uploads file is not a readable .zip";
    const bad = await upload(fixture, "export.xml", {}, zip);
    expect(bad.status).toBe(422);
    expect(((await bad.json()) as { error: string }).error).toMatch(/not a readable \.zip/);
    expect(runWordPressImport).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(leftFiles()).toEqual([]));
  });

  it("removes the uploaded files when an import is already running", async () => {
    jobs.running = { id: "job-0" };
    expect((await upload(fixture, "export.xml", {}, zip)).status).toBe(409);
    await vi.waitFor(() => expect(archives.opened[0]!.closed).toBe(true));
    await vi.waitFor(() => expect(leftFiles()).toEqual([]));
  });
});

describe("POST /api/import/wordpress with a Justflows Export package", () => {
  /** A fresh copy of the routes, so these uploads do not count against the other tests' rate limit. */
  let packageServer: Server;
  let previousBase = "";
  beforeAll(async () => {
    vi.resetModules();
    const { default: routes } = await import("../../../../src/routes/content/import.js");
    packageServer = await listen(routes);
    previousBase = base;
    base = `http://127.0.0.1:${(packageServer.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    base = previousBase;
    await new Promise((resolve) => packageServer.close(() => resolve(null)));
  });

  it("hands the package to the job, which closes and removes it when done", async () => {
    const res = await upload("PK fake", "justflows-export.zip", { importDesign: "true" });
    expect(res.status).toBe(202);
    expect(packages.opened).toHaveLength(1);
    const control = runWordPressImport.mock.calls[0]![4] as { package?: unknown; uploads?: unknown };
    expect(control.package).toBeDefined();
    expect(control.uploads).toBeUndefined();
    expect(runWordPressImport.mock.calls[0]![1]).toMatchObject({ importDesign: true });
    expect(jobs.started[0]!.input).toMatchObject({ options: { package: true, importDesign: true } });
    await vi.waitFor(() => expect(packages.opened[0]!.closed).toBe(true));
    await vi.waitFor(() => expect(leftFiles()).toEqual([]));
  });

  it("takes media from the package's uploads folder and ignores a separate uploads .zip", async () => {
    packages.uploads = true;
    const res = await upload("PK fake", "justflows-export.zip", { dryRun: "true" }, { name: "uploads.zip", body: "PK fake" });
    expect(res.status).toBe(200);
    expect(archives.opened).toHaveLength(0);
    expect((runWordPressImport.mock.calls[0]![4] as { uploads?: unknown }).uploads).toBeDefined();
    await vi.waitFor(() => expect(packages.opened[0]!.closed).toBe(true));
    await vi.waitFor(() => expect(leftFiles()).toEqual([]));
  });

  it("leaves the design off unless asked, and ignores the flag for an .xml file", async () => {
    await upload("PK fake", "justflows-export.zip", { dryRun: "true" });
    expect(runWordPressImport.mock.calls[0]![1]).toMatchObject({ importDesign: false });
    await upload(fixture, "export.xml", { dryRun: "true", importDesign: "true" });
    expect(runWordPressImport.mock.calls[1]![1]).toMatchObject({ importDesign: false });
    expect(runWordPressImport.mock.calls[1]![4]).not.toHaveProperty("package");
  });

  it("refuses the design and menus without Design on the plan", async () => {
    features.off.add("feature.design");
    await upload("PK fake", "justflows-export.zip", { dryRun: "true", importDesign: "true" });
    expect(runWordPressImport.mock.calls[0]![1]).toMatchObject({ importDesign: true, designAllowed: false, importMenus: false });
  });

  it("refuses a .zip that is not a package, and keeps nothing", async () => {
    packages.fail = "The .zip is not a Justflows Export package: it has no site.json";
    const res = await upload("PK fake", "uploads.zip");
    expect(res.status).toBe(422);
    expect(((await res.json()) as { error: string }).error).toMatch(/no site\.json/);
    expect(runWordPressImport).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(leftFiles()).toEqual([]));
  });
});

describe("POST /api/import/wordpress on a web-only process", () => {
  it("queues the import for the jobs process and leaves the files to it", async () => {
    process.env.JF_PROCESS_ROLE = "web";
    const res = await upload(fixture, "export.xml", {}, { name: "uploads.zip", body: "zip" });
    expect(res.status).toBe(202);
    expect(await res.json()).toMatchObject({ ok: true, jobId: "job-1" });
    expect(runWordPressImport).not.toHaveBeenCalled();
    expect(jobs.started).toHaveLength(0);
    expect(queued.stored[0]).toMatchObject({ siteId: "site-1", kind: "wordpress", startedBy: "user-1" });
    const input = queued.enqueued[0]!;
    expect(input).toMatchObject({ importId: "job-1", siteId: "site-1", userId: "user-1", role: "administrator", isPackage: false });
    expect(input["options"]).toMatchObject({ dryRun: false, importMedia: true });
    /** The upload and the uploads .zip stay for the job; the archive opened here is closed. */
    expect(leftFiles().sort()).toEqual([path.basename(String(input["filePath"])), path.basename(String(input["zipPath"]))].sort());
    expect(archives.opened.every((item) => item.closed)).toBe(true);
    for (const file of leftFiles()) rmSync(path.join(testTmp, "justflows-import", file), { force: true });
  });

  it("still answers a dry run itself", async () => {
    process.env.JF_PROCESS_ROLE = "web";
    const res = await upload(fixture, "export.xml", { dryRun: "true" });
    expect(res.status).toBe(200);
    expect(queued.enqueued).toHaveLength(0);
  });
});

