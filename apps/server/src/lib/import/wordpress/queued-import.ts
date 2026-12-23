// SPDX-License-Identifier: MIT

import { readFile, rm, stat } from "node:fs/promises";
import { getDurableJobQueue, siteJobContext } from "../../plugins/plugin-jobs.js";
import { eachActiveSite } from "../../tenancy/connections.js";
import { runWithTenant } from "../../tenancy/context.js";
import { runImportJob, type ImportJobContext } from "../import-jobs.js";
import { DEFAULT_IMPORT_OPTIONS, runWordPressImport, type WordPressImportOptions } from "./importer.js";
import { openWordPressPackage, type WordPressPackage } from "./package-archive.js";
import { createImportStore } from "./store.js";
import { importTempPath, openUploadsArchive, type UploadsArchive } from "./uploads-archive.js";
import { parseWxr } from "./wxr-parse.js";
import { maxUploadBytes } from "../../media/media-quota.js";

/**
 * A WordPress import handed from a `web` process to a `jobs` process
 * (`JF_PROCESS_ROLE`), so a large import never slows the processes that serve
 * the site. The web process keeps the upload in the import temp folder and
 * queues this job; the jobs process opens the files again, runs the import in
 * the site's context, and removes the files. Both processes must share that
 * temp folder: run them on the same machine with the same `TMPDIR`.
 */

export const WORDPRESS_IMPORT_JOB = "core:wordpress-import";
/** Longest a queued import may run. */
export const QUEUED_IMPORT_TIMEOUT_MS = 12 * 60 * 60 * 1000;

export interface QueuedWordPressImport {
  importId: string;
  siteId: string;
  userId: string;
  role: string;
  /** The export (.xml) or package (.zip) in the import temp folder. */
  filePath: string;
  isPackage: boolean;
  /** A separate uploads .zip, or null. */
  zipPath: string | null;
  options: WordPressImportOptions;
}

function payloadOf(value: unknown): QueuedWordPressImport | null {
  const raw = value && typeof value === "object" ? (value as Record<string, unknown>) : null;
  if (!raw) return null;
  const text = (key: string) => (typeof raw[key] === "string" ? (raw[key] as string) : "");
  const filePath = importTempPath(text("filePath") || undefined);
  const zipPath = importTempPath(text("zipPath") || undefined);
  if (!text("importId") || !text("siteId") || !filePath) return null;
  return {
    importId: text("importId"),
    siteId: text("siteId"),
    userId: text("userId"),
    role: text("role") || "administrator",
    filePath,
    isPackage: raw["isPackage"] === true,
    zipPath,
    options: { ...DEFAULT_IMPORT_OPTIONS, ...(raw["options"] && typeof raw["options"] === "object" ? (raw["options"] as Partial<WordPressImportOptions>) : {}), dryRun: false },
  };
}

/** Open the queued files, run the import and remove the files, whatever happens. */
export async function runQueuedWordPressImport(input: QueuedWordPressImport, job: ImportJobContext): Promise<unknown> {
  let pkg: WordPressPackage | null = null;
  let archive: UploadsArchive | null = null;
  try {
    if (!(await stat(input.filePath).catch(() => null))) {
      throw new Error("The uploaded file is not on this server. Run the jobs process on the same machine as the web processes, with the same temp folder.");
    }
    let xml: Buffer;
    if (input.isPackage) {
      pkg = await openWordPressPackage(input.filePath, { maxFileBytes: maxUploadBytes() });
      xml = pkg.xml;
    } else {
      xml = await readFile(input.filePath);
    }
    const parsed = parseWxr(xml);
    if (input.options.importMedia && !pkg?.uploads && input.zipPath) {
      archive = await openUploadsArchive(input.zipPath, { maxFileBytes: maxUploadBytes() });
    }
    const uploads = input.options.importMedia ? (pkg?.uploads ?? archive ?? undefined) : undefined;
    const store = createImportStore({ siteId: input.siteId, userId: input.userId, role: input.role });
    return await runWordPressImport(xml, input.options, store, parsed, {
      ...(uploads ? { uploads } : {}),
      ...(pkg ? { package: pkg } : {}),
      progress: job.progress,
      signal: job.signal,
    });
  } finally {
    archive?.close();
    pkg?.close();
    for (const path of [input.filePath, input.zipPath]) if (path) await rm(path, { force: true }).catch(() => undefined);
  }
}

let registered = false;

/** Register the job in this process. A `web` process queues it; a process that runs jobs runs it. */
export function registerQueuedWordPressImport(): void {
  if (registered) return;
  registered = true;
  getDurableJobQueue().register(WORDPRESS_IMPORT_JOB, {
    maxAttempts: 1,
    timeoutMs: QUEUED_IMPORT_TIMEOUT_MS,
    async run(row) {
      const input = payloadOf(row.payload);
      if (!input) return { success: false, final: true, message: "The import job is incomplete." };
      let ran = false;
      await eachActiveSite(async (siteId) => {
        const context = await siteJobContext(siteId);
        if (!context) return;
        ran = true;
        await runWithTenant(context, () => runImportJob(input.importId, (job) => runQueuedWordPressImport(input, job)));
      }, { siteId: input.siteId });
      if (!ran) {
        for (const path of [input.filePath, input.zipPath]) if (path) await rm(path, { force: true }).catch(() => undefined);
        return { success: false, final: true, message: "The site of this import is not active." };
      }
      return { success: true };
    },
  });
}

/** Queue an import stored with `queueImportJob`; the files now belong to the job. */
export async function enqueueWordPressImport(input: QueuedWordPressImport): Promise<void> {
  registerQueuedWordPressImport();
  await getDurableJobQueue().enqueue(WORDPRESS_IMPORT_JOB, { siteId: input.siteId, payload: input });
}
