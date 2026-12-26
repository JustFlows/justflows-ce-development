// SPDX-License-Identifier: MIT

import { mkdir, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import yauzl from "yauzl";
import { mimeTypeForPath } from "./media-urls.js";

/**
 * A `.zip` of a WordPress `wp-content/uploads` folder, read in place. The
 * importer takes files from it instead of downloading them, for when the old
 * site is offline or blocks downloads.
 *
 * Nothing is extracted to disk. The central directory is read once to build
 * an index; each file the import needs is then inflated into memory on its
 * own, capped at the upload size limit. yauzl refuses absolute paths and
 * `..`, and checks that each file's real size matches its declared size, so
 * an archive cannot claim a small file and inflate a huge one.
 */
export interface UploadsArchive {
  /** How many files it holds. */
  readonly files: number;
  /** Whether it holds this path below `uploads/`, such as `2024/01/photo.jpg`. */
  has(uploadPath: string): boolean;
  read(uploadPath: string): Promise<{ data: Buffer; mimeType: string }>;
  close(): void;
}

export class UploadsArchiveError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "UploadsArchiveError";
  }
}

/** More entries than this is not an uploads folder anyone exports. */
export const MAX_ARCHIVE_ENTRIES = 500_000;

/**
 * Where an entry sits below the uploads folder: what follows the last
 * `uploads/` folder in its path, or the whole path when there is none (the
 * zip holds the folder's contents, such as `2024/01/photo.jpg`).
 */
export function archiveUploadPath(entryName: string): string | null {
  const name = entryName.replace(/\\/g, "/");
  if (name.endsWith("/")) return null;
  const parts = name.split("/");
  /** Finder's resource forks and dot files are not uploads. */
  if (parts[0] === "__MACOSX" || parts.some((part) => part.startsWith("."))) return null;
  const at = parts.lastIndexOf("uploads");
  const rest = at >= 0 ? parts.slice(at + 1) : parts;
  return rest.length ? rest.join("/") : null;
}

/** A zip read in place: its entries by name, read one at a time. */
export interface ZipIndex {
  readonly entries: yauzl.Entry[];
  /** Inflate one entry into memory, refusing encrypted entries and anything over `maxBytes`. */
  read(entry: yauzl.Entry, maxBytes: number): Promise<Buffer>;
  close(): void;
}

/**
 * Open a zip and read its central directory. `what` names the file in error
 * messages ("The uploads .zip", "The package").
 */
export async function openZipIndex(zipPath: string, what: string): Promise<ZipIndex> {
  let zip: yauzl.ZipFile;
  try {
    zip = await yauzl.openPromise(zipPath, { lazyEntries: true, autoClose: false, decodeStrings: true, validateEntrySizes: true, strictFileNames: false });
  } catch (err) {
    throw new UploadsArchiveError(`${what} is not a readable .zip (${err instanceof Error ? err.message : String(err)})`, { cause: err });
  }
  if (zip.entryCount > MAX_ARCHIVE_ENTRIES) {
    zip.close();
    throw new UploadsArchiveError(`${what} holds more than ${MAX_ARCHIVE_ENTRIES.toLocaleString("en")} entries`);
  }
  const entries: yauzl.Entry[] = [];
  try {
    await new Promise<void>((resolve, reject) => {
      zip.on("entry", (entry: yauzl.Entry) => {
        entries.push(entry);
        zip.readEntry();
      });
      zip.once("end", () => resolve());
      zip.once("error", reject);
      zip.readEntry();
    });
  } catch (err) {
    zip.close();
    throw new UploadsArchiveError(`${what} could not be read (${err instanceof Error ? err.message : String(err)})`);
  }
  return {
    entries,
    async read(entry, maxBytes) {
      if (entry.isEncrypted()) throw new UploadsArchiveError(`Encrypted in ${what.replace(/^The /, "the ")}`);
      const tooLarge = () => new UploadsArchiveError(`Larger than the upload limit (${Math.round(maxBytes / 1024 / 1024)} MB)`);
      if (entry.uncompressedSize > maxBytes) throw tooLarge();
      const stream = await zip.openReadStreamPromise(entry);
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of stream as AsyncIterable<Buffer>) {
        size += chunk.length;
        if (size > maxBytes) {
          stream.destroy();
          throw tooLarge();
        }
        chunks.push(chunk);
      }
      return Buffer.concat(chunks, size);
    },
    close: () => zip.close(),
  };
}

/**
 * An {@link UploadsArchive} over some of a zip's entries, keyed by their path
 * below `uploads/`. `close` is what closing the view does: the whole zip for
 * an uploads .zip, nothing for a package that owns the zip.
 */
export function uploadsView(
  index: ZipIndex,
  entries: Iterable<[string, yauzl.Entry]>,
  options: { maxFileBytes: number; what: string; close: () => void },
): UploadsArchive {
  const byPath = new Map<string, yauzl.Entry>();
  const byLowerPath = new Map<string, yauzl.Entry>();
  for (const [at, entry] of entries) {
    if (!byPath.has(at)) byPath.set(at, entry);
    const lower = at.toLowerCase();
    if (!byLowerPath.has(lower)) byLowerPath.set(lower, entry);
  }
  const find = (uploadPath: string) => byPath.get(uploadPath) ?? byLowerPath.get(uploadPath.toLowerCase());
  return {
    files: byPath.size,
    has: (uploadPath) => find(uploadPath) !== undefined,
    async read(uploadPath) {
      const entry = find(uploadPath);
      if (!entry) throw new UploadsArchiveError(`Not in ${options.what}`);
      const data = await index.read(entry, options.maxFileBytes);
      return { data, mimeType: mimeTypeForPath(uploadPath) ?? "application/octet-stream" };
    },
    close: options.close,
  };
}

export async function openUploadsArchive(zipPath: string, options: { maxFileBytes: number }): Promise<UploadsArchive> {
  const index = await openZipIndex(zipPath, "The uploads .zip");
  const entries: [string, yauzl.Entry][] = [];
  for (const entry of index.entries) {
    const at = archiveUploadPath(entry.fileName);
    if (at) entries.push([at, entry]);
  }
  return uploadsView(index, entries, { maxFileBytes: options.maxFileBytes, what: "the uploads .zip", close: () => index.close() });
}

/** Uploaded archives wait here while their import runs. */
export function importTempDir(): string {
  return path.join(tmpdir(), "justflows-import");
}

/** A file left behind by a process that stopped mid-import is removed after this long. */
const TEMP_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/**
 * An upload's temp path, only when it is a file directly inside the import
 * temp folder. Multer writes uploads there under a random name; any other
 * path is refused, so the route never opens or removes a file outside it.
 */
export function importTempPath(file: string | undefined, dir = importTempDir()): string | null {
  if (!file) return null;
  const base = path.resolve(dir);
  const resolved = path.resolve(file);
  if (!resolved.startsWith(base + path.sep) || path.dirname(resolved) !== base) return null;
  return resolved;
}

/** Create the temp folder, and remove archives a stopped process left there. */
export async function prepareImportTempDir(now = Date.now(), dir = importTempDir()): Promise<string> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  for (const name of await readdir(dir).catch(() => [] as string[])) {
    const file = path.join(dir, name);
    const info = await stat(file).catch(() => null);
    if (info && now - info.mtimeMs > TEMP_MAX_AGE_MS) await rm(file, { force: true, recursive: true }).catch(() => undefined);
  }
  return dir;
}

/** Largest uploads .zip the importer accepts: `JF_IMPORT_UPLOADS_MAX_MB`, 2 GB by default. */
export function maxUploadsArchiveBytes(): number {
  const raw = Number(process.env.JF_IMPORT_UPLOADS_MAX_MB);
  return (Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 2048) * 1024 * 1024;
}
