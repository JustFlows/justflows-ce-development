import { randomUUID } from "node:crypto";
import { readFile, rm } from "node:fs/promises";
import { Router } from "express";
import { requireRole } from "../../middleware/auth.js";
import multer from "multer";
import { sendServerError } from "../../lib/http/send-error.js";
import rateLimit from "express-rate-limit";
import { admitUpload, multipartLimits, PACKAGE_UPLOAD_BYTES, withMultipartErrors } from "../../lib/security/upload-admission.js";
import { parseWxr, WxrParseError } from "../../lib/import/wordpress/wxr-parse.js";
import { DEFAULT_IMPORT_OPTIONS, runWordPressImport, type WordPressImportOptions } from "../../lib/import/wordpress/importer.js";
import { createImportStore } from "../../lib/import/wordpress/store.js";
import { siteFeatureEnabled } from "../../lib/tenancy/site-features.js";
import {
  maxUploadsArchiveBytes,
  openUploadsArchive,
  importTempPath,
  prepareImportTempDir,
  UploadsArchiveError,
  type UploadsArchive,
} from "../../lib/import/wordpress/uploads-archive.js";
import { openWordPressPackage, type WordPressPackage } from "../../lib/import/wordpress/package-archive.js";
import { maxUploadBytes } from "../../lib/media/media-quota.js";
import {
  currentImportJob,
  deleteImportJob,
  getImportJob,
  requestImportJobCancel,
  runningImportJob,
  queueImportJob,
  startImportJob,
  type ImportJob,
} from "../../lib/import/import-jobs.js";
import { enqueueWordPressImport, registerQueuedWordPressImport } from "../../lib/import/wordpress/queued-import.js";
import { runsJobs } from "../../lib/jobs/process-role.js";

const router = Router();
/** Queued imports are run by whichever process runs jobs, this one included. */
registerQueuedWordPressImport();
/**
 * The export (`file`) and, optionally, the uploads folder as a .zip
 * (`uploads`) are written to a private temp folder rather than kept in
 * memory: the .zip can be gigabytes, and it has to stay until the background
 * import is done. Multer removes a file whose upload failed; a request cut off
 * mid-stream can leave one behind, which the next import's sweep removes
 * after a day.
 */
const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, done) => {
      prepareImportTempDir().then((dir) => done(null, dir), (err: Error) => done(err, ""));
    },
    filename: (_req, file, done) => done(null, `${randomUUID()}${file.fieldname === "uploads" || file.originalname.toLowerCase().endsWith(".zip") ? ".zip" : ".xml"}`),
  }),
  limits: multipartLimits(Math.max(PACKAGE_UPLOAD_BYTES, maxUploadsArchiveBytes()), 2),
});
const admitImportUpload = admitUpload({ name: "import", maxBytes: PACKAGE_UPLOAD_BYTES + maxUploadsArchiveBytes(), perSite: 1, global: 4 });
// Extension and import uploads unpack archives and touch the filesystem;
// counted per client before anything is buffered.
const packageUploadRequestLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: "draft-8",
  legacyHeaders: false,
});

/** Job status reads: the admin polls every two seconds while an import runs. */
const jobRequestLimit = rateLimit({ windowMs: 60_000, limit: 120, standardHeaders: "draft-8", legacyHeaders: false });

/** A multipart flag: `true`, `1` or `on` is on, `false`, `0` or `off` is off, anything else is the default. */
function flag(raw: unknown, fallback: boolean): boolean {
  if (typeof raw !== "string") return fallback;
  if (/^(?:true|1|on)$/i.test(raw)) return true;
  if (/^(?:false|0|off)$/i.test(raw)) return false;
  return fallback;
}

/** A job as the admin reads it. */
function jobView(job: ImportJob) {
  return {
    id: job.id,
    kind: job.kind,
    status: job.status,
    phase: job.phase,
    done: job.done,
    total: job.total,
    progress: job.progress,
    options: job.options ?? undefined,
    error: job.error ?? undefined,
    report: job.report ?? undefined,
    createdAt: new Date(job.createdAt).toISOString(),
    updatedAt: new Date(job.updatedAt).toISOString(),
  };
}

function param(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/**
 * Import a WordPress WXR export. Multipart fields next to `file`:
 * `dryRun` (report only), `keepStatus` (publish what is published in
 * WordPress; off by default, so everything arrives as a draft),
 * `importMedia` (on by default), `createRedirects` (off by default) and
 * `homePage` (the WordPress post id of the page to make the home page).
 * `uploads` may hold the old site's `wp-content/uploads` folder as a .zip:
 * media then comes from it instead of being downloaded.
 *
 * `file` may also be a Justflows Export plugin package (.zip): its
 * `export.xml` is the export, and `site.json` adds menus, reading settings,
 * theme files and, with `importDesign`, the design.
 *
 * A dry run answers with the report straight away. A real import runs as a
 * background job: the answer is `202 { jobId, job }`, and the job is read at
 * `GET /api/import/jobs/:id`. One import runs per site at a time.
 */
router.post(
  "/wordpress",
  packageUploadRequestLimit,
  requireRole("administrator"),
  admitImportUpload,
  withMultipartErrors(upload.fields([{ name: "file", maxCount: 1 }, { name: "uploads", maxCount: 1 }])),
  async (req, res) => {
    const session = req.session!;
    const files = (req.files ?? {}) as Record<string, Express.Multer.File[] | undefined>;
    const file = files["file"]?.[0];
    const zip = files["uploads"]?.[0];
    /** Temp files to remove when this request ends; the job takes the ones it still reads. */
    const filePath = importTempPath(file?.path);
    const zipPath = importTempPath(zip?.path);
    const leftovers = [filePath, zipPath].filter((item): item is string => !!item);
    let archive: UploadsArchive | null = null;
    let pkg: WordPressPackage | null = null;

    try {
      if (!file || !filePath) {
        res.status(400).json({ error: "No file provided" });
        return;
      }
      const name = file.originalname.toLowerCase();
      const isPackage = name.endsWith(".zip");
      if (!isPackage && !name.endsWith(".xml")) {
        res.status(400).json({ error: "Please upload a WordPress .xml export or a Justflows Export .zip" });
        return;
      }
      const fileLimit = isPackage ? maxUploadsArchiveBytes() : PACKAGE_UPLOAD_BYTES;
      if (file.size > fileLimit) {
        res.status(413).json({ error: `File is too large (limit ${Math.round(fileLimit / 1024 / 1024)} MB).` });
        return;
      }
      if (zip && (!zipPath || !zip.originalname.toLowerCase().endsWith(".zip"))) {
        res.status(400).json({ error: "Please upload the uploads folder as a .zip file" });
        return;
      }

      let xml: Buffer;
      if (isPackage) {
        try {
          pkg = await openWordPressPackage(filePath, { maxFileBytes: maxUploadBytes() });
        } catch (err) {
          if (err instanceof UploadsArchiveError) {
            res.status(422).json({ error: err.message });
            return;
          }
          throw err;
        }
        xml = pkg.xml;
      } else {
        xml = await readFile(filePath);
      }
      let parsed;
      try {
        parsed = parseWxr(xml);
      } catch (err) {
        if (err instanceof WxrParseError) {
          res.status(422).json({ error: err.message });
          return;
        }
        throw err;
      }

      const body = (req.body ?? {}) as Record<string, unknown>;
      const options: WordPressImportOptions = {
        dryRun: flag(body["dryRun"], DEFAULT_IMPORT_OPTIONS.dryRun),
        keepStatus: flag(body["keepStatus"], DEFAULT_IMPORT_OPTIONS.keepStatus),
        importMedia: flag(body["importMedia"], DEFAULT_IMPORT_OPTIONS.importMedia),
        createRedirects: flag(body["createRedirects"], DEFAULT_IMPORT_OPTIONS.createRedirects),
        /** Only a package carries a design; an `.xml` file ignores the flag. */
        importDesign: !!pkg && flag(body["importDesign"], false),
      };
      /** A plan without Redirects would store rules the site never serves. */
      if (options.createRedirects && !(await siteFeatureEnabled("feature.redirects", session.siteId))) options.createRedirects = false;
      /** Menus and the design are part of Design; a plan without it gets neither. */
      if (!(await siteFeatureEnabled("feature.design", session.siteId))) {
        options.importMenus = false;
        options.designAllowed = false;
      }
      /** A WordPress post id from the preview's `homeCandidates`; anything else keeps the home page. */
      const homePage = param(body["homePage"]).trim();
      if (/^\d{1,20}$/.test(homePage)) options.homePage = homePage;
      /** A package with its own uploads folder ignores a separate uploads .zip. */
      if (options.importMedia && !pkg?.uploads && zipPath) {
        try {
          archive = await openUploadsArchive(zipPath, { maxFileBytes: maxUploadBytes() });
        } catch (err) {
          if (err instanceof UploadsArchiveError) {
            res.status(422).json({ error: err.message });
            return;
          }
          throw err;
        }
      }
      const uploads = options.importMedia ? (pkg?.uploads ?? archive ?? undefined) : undefined;
      const control = { ...(uploads ? { uploads } : {}), ...(pkg ? { package: pkg } : {}) };
      const store = createImportStore({ siteId: session.siteId, userId: session.userId, role: session.role });
      if (options.dryRun) {
        const report = await runWordPressImport(xml, options, store, parsed, control);
        /** Kept for callers of the first importer, which only reported these counts. */
        const imported = { posts: report.created.posts, pages: report.created.pages, skipped: report.found.skipped + report.alreadyImported };
        res.json({ ok: true, imported, ...report });
        return;
      }

      const running = await runningImportJob(session.siteId);
      if (running) {
        res.status(409).json({ error: "An import is already running", jobId: running.id });
        return;
      }
      /**
       * A web-only process (`JF_PROCESS_ROLE=web`) hands the import to the
       * jobs process: the files stay in the temp folder and the job owns them.
       */
      if (!runsJobs()) {
        const jobOptions = { ...options, uploadsArchive: !!uploads, package: !!pkg };
        const importId = await queueImportJob({ siteId: session.siteId, kind: "wordpress", startedBy: session.userId ?? null, options: jobOptions });
        const usesZip = !!archive;
        archive?.close();
        pkg?.close();
        archive = null;
        pkg = null;
        await enqueueWordPressImport({
          importId,
          siteId: session.siteId,
          userId: session.userId,
          role: session.role,
          filePath,
          isPackage,
          zipPath: usesZip ? zipPath : null,
          options,
        });
        for (const path of [filePath, usesZip ? zipPath : null]) if (path && leftovers.includes(path)) leftovers.splice(leftovers.indexOf(path), 1);
        const job = await getImportJob(importId, session.siteId);
        res.status(202).json({ ok: true, jobId: importId, job: job ? jobView(job) : undefined });
        return;
      }
      /** The files the job still reads, removed when it ends. */
      const owned = [archive ? zipPath : null, pkg ? filePath : null].filter((item): item is string => !!item);
      const ownedArchive = archive;
      const ownedPackage = pkg;
      const jobId = await startImportJob(
        {
          siteId: session.siteId,
          kind: "wordpress",
          startedBy: session.userId ?? null,
          options: { ...options, uploadsArchive: !!uploads, package: !!pkg },
        },
        async (job) => {
          try {
            return await runWordPressImport(xml, options, store, parsed, { ...control, progress: job.progress, signal: job.signal });
          } finally {
            ownedArchive?.close();
            ownedPackage?.close();
            for (const path of owned) await rm(path, { force: true }).catch(() => undefined);
          }
        },
      );
      /** The job owns the archive, the package and their files now. */
      archive = null;
      pkg = null;
      for (const path of owned) leftovers.splice(leftovers.indexOf(path), 1);
      const job = await getImportJob(jobId, session.siteId);
      res.status(202).json({ ok: true, jobId, job: job ? jobView(job) : undefined });
    } catch (err) {
      sendServerError(res, "import", err);
    } finally {
      archive?.close();
      pkg?.close();
      for (const leftover of leftovers) await rm(leftover, { force: true }).catch(() => undefined);
    }
  },
);

/** The site's running import, or its latest finished one; `{ job: null }` when there is none. */
router.get("/jobs/current", jobRequestLimit, requireRole("administrator"), async (req, res) => {
  try {
    const job = await currentImportJob(req.session!.siteId);
    res.json({ job: job ? jobView(job) : null });
  } catch (err) {
    sendServerError(res, "import", err);
  }
});

router.get("/jobs/:id", jobRequestLimit, requireRole("administrator"), async (req, res) => {
  try {
    const job = await getImportJob(param(req.params.id), req.session!.siteId);
    if (!job) {
      res.status(404).json({ error: "Import not found" });
      return;
    }
    res.json({ job: jobView(job) });
  } catch (err) {
    sendServerError(res, "import", err);
  }
});

/** Ask a running import to stop. What it created so far stays. */
router.post("/jobs/:id/cancel", jobRequestLimit, requireRole("administrator"), async (req, res) => {
  try {
    const cancelled = await requestImportJobCancel(param(req.params.id), req.session!.siteId);
    if (!cancelled) {
      res.status(409).json({ error: "This import is not running" });
      return;
    }
    res.json({ ok: true });
  } catch (err) {
    sendServerError(res, "import", err);
  }
});

/** Dismiss a finished import and its report. */
router.delete("/jobs/:id", jobRequestLimit, requireRole("administrator"), async (req, res) => {
  try {
    const deleted = await deleteImportJob(param(req.params.id), req.session!.siteId);
    if (!deleted) {
      res.status(409).json({ error: "This import is still running or no longer exists" });
      return;
    }
    res.json({ ok: true });
  } catch (err) {
    sendServerError(res, "import", err);
  }
});

export default router;
