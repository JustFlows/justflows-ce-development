// SPDX-License-Identifier: MIT

import { execFileSync } from "node:child_process";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Updates of a plugin that is not listed in the Marketplace, on a site that has
 * a signed release of it. The installer, the integrity baseline, the kept
 * archives and the signature check are real; the registry is a stand-in that
 * answers "not found" unless the request proves the installed release.
 */
const root = fs.mkdtempSync(path.join(os.tmpdir(), "jf-installed-release-"));
const envKeys = ["JF_ROOT", "PACKAGES_DIR", "JUSTFLOWS_PLATFORM_INSTALL_TOKEN", "JUSTFLOWS_ALLOW_UNSIGNED_PACKAGES"] as const;
const savedEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
for (const key of envKeys) delete process.env[key];
process.env.JF_ROOT = root;
fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "justflows", version: "1.6.0" }));

interface Row {
  id: string;
  name: string;
  version: string;
  status: string;
  manifest: Record<string, unknown>;
}
const state = vi.hoisted(() => ({ rows: new Map<string, unknown>() }));
const rows = state.rows as Map<string, Row>;

vi.mock("../../../../src/lib/settings/site-settings.js", () => ({
  getSiteId: async () => "site-1",
  getSiteSetting: async () => null,
  setSiteSetting: async () => undefined,
}));
vi.mock("../../../../src/lib/security/audit-log.js", () => ({ auditLog: async () => undefined }));
vi.mock("../../../../src/lib/tenancy/registry.js", () => ({ isInstallationRootSite: async () => true }));
vi.mock("../../../../src/lib/extensions/marketplace-beta.js", () => ({ installationAllowsBeta: async () => false }));
vi.mock("../../../../src/lib/themes/themes-db.js", () => ({ listThemes: async () => [] }));
vi.mock("../../../../src/lib/plugins/plugins-db.js", () => ({
  listPlugins: async () => [...state.rows.values()],
  getPlugin: async (_siteId: string, id: string) => state.rows.get(id) ?? null,
  insertPlugin: async (_siteId: string, row: { pluginId: string; version: string; manifest: Record<string, unknown> }) => {
    state.rows.set(row.pluginId, { id: row.pluginId, name: "Tool", version: row.version, status: "installed", manifest: row.manifest });
  },
  markPluginError: async () => undefined,
}));
vi.mock("../../../../src/lib/plugins/plugin-requirements.js", () => ({ pluginRequirementError: async () => null }));
vi.mock("../../../../src/lib/plugins/plugin-permission-approval.js", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  assertPluginPermissionsApproved: async () => [],
}));
vi.mock("../../../../src/lib/plugins/subsite-activation.js", () => ({
  retainSubsiteActivations: async (_id: string, run: () => Promise<unknown>) => run(),
}));
vi.mock("../../../../src/lib/plugins/plugin-runtime.js", () => ({
  runtimeActivatePlugin: async () => undefined,
  runtimeDeactivatePlugin: async () => undefined,
  runtimeUnloadPlugin: async () => undefined,
}));
vi.mock("../../../../src/lib/cache/cache-revalidate.js", () => ({ revalidateOnUpdate: async () => undefined }));

const trust = await import("../../../../src/lib/extensions/package-trust.js");
const { installPackageFromBackup } = await import("../../../../src/lib/backup/package-archives.js");
const { checkExtensionUpdates, clearExtensionUpdatesCache, updateExtension } =
  await import("../../../../src/lib/extensions/extension-updates.js");
const { installMarketplacePackage } = await import("../../../../src/lib/extensions/marketplace-package.js");

const keys = generateKeyPairSync("ec", { namedCurve: "P-256" });
(trust.MARKETPLACE_KEYS as Array<(typeof trust.MARKETPLACE_KEYS)[number]>).push({
  pem: keys.publicKey.export({ type: "spki", format: "pem" }).toString(),
  types: ["plugin"],
});

const ID = "acme.internal";
const LICENSE = "LicenseRef-Acme-Proprietary";
const unlisted = { commercialMarketplace: true, listed: false, free: true, comingSoon: false };

function release(id: string, version: string, license = LICENSE) {
  const dir = fs.mkdtempSync(path.join(root, "pkg-"));
  fs.mkdirSync(path.join(dir, "dist"));
  fs.writeFileSync(path.join(dir, "dist/index.js"), "export default {};\n");
  fs.writeFileSync(
    path.join(dir, "justflows.json"),
    JSON.stringify({
      schemaVersion: 1, type: "plugin", id, name: "Tool", version, publisher: "Acme", license,
      description: "Test plugin", engines: { justflows: ">=0.1.0" }, permissions: [], entrypoints: { server: "dist/index.js" },
    }),
  );
  const out = `${dir}.jfpkg`;
  /** One 512-byte record per block, so the archive stays under the installer's ratio limit. */
  execFileSync("tar", ["--format", "ustar", "-b", "1", "-czf", out, "-C", dir, "justflows.json", "dist"], {
    env: { ...process.env, COPYFILE_DISABLE: "1" },
  });
  const buffer = fs.readFileSync(out);
  const digest = createHash("sha256").update(buffer).digest("hex");
  const signature = sign("sha256", trust.marketplaceSignPayload(id, version, "Acme", digest), {
    key: keys.privateKey,
    dsaEncoding: "ieee-p1363",
  }).toString("base64");
  return { id, version, buffer, digest, signature };
}

const v1 = release(ID, "1.0.0");
const v2 = release(ID, "1.1.0");
const own = release("site.own", "1.0.0", "MIT");

/** Install a package the way an upload does and register it. */
async function install(pkg: typeof v1, signature: string | undefined): Promise<void> {
  const installedPath = await installPackageFromBackup(
    { digest: pkg.digest, type: "plugin", id: pkg.id, version: pkg.version, source: "upload", signature },
    pkg.buffer,
  );
  rows.set(pkg.id, { id: pkg.id, name: "Tool", version: pkg.version, status: "installed", manifest: { installedPath } });
}

let calls: Array<{ path: string; headers: Record<string, string> }> = [];
let failUpdates = false;

vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
  const url = new URL(input);
  expect(url.origin).toBe("https://api.justflows.com");
  const headers = (init?.headers ?? {}) as Record<string, string>;
  calls.push({ path: url.pathname, headers });
  if (url.pathname === "/v1/marketplace") {
    return Response.json({ items: [{ type: "plugin", id: "acme.listed", version: "2.0.0", registry: { ...unlisted, listed: true } }] });
  }
  if (failUpdates && url.pathname.endsWith("/updates")) return new Response("down", { status: 503 });
  const proven = [v1, v2].some(
    (pkg) => headers["x-justflows-installed-version"] === pkg.version && headers["x-justflows-installed-signature"] === pkg.signature,
  );
  const base = `/v1/marketplace/plugins/${ID}`;
  if (!proven || !url.pathname.startsWith(base)) return Response.json({ error: "Not found" }, { status: 404 });
  const listing = { type: "plugin", id: ID, version: v2.version, registry: unlisted };
  if (url.pathname === `${base}/updates`) {
    return Response.json({ updateAvailable: url.searchParams.get("from") !== v2.version, latest: listing });
  }
  if (url.pathname === `${base}/versions/${v2.version}` || url.pathname === `${base}/versions/latest`) return Response.json(listing);
  if (url.pathname === `${base}/versions/${v2.version}/download`) {
    return new Response(new Uint8Array(v2.buffer), {
      headers: { "x-justflows-digest": v2.digest, "x-justflows-signature": v2.signature },
    });
  }
  return Response.json({ error: "Not found" }, { status: 404 });
});

beforeEach(() => {
  rows.clear();
  calls = [];
  failUpdates = false;
  clearExtensionUpdatesCache();
});

afterAll(() => {
  vi.unstubAllGlobals();
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  fs.rmSync(root, { recursive: true, force: true });
});

describe("updates of an installed plugin that is not listed", () => {
  it("finds and installs the newer release of an uploaded signed plugin", async () => {
    await install(v1, v1.signature);
    const report = await checkExtensionUpdates("site-1", { force: true });
    expect(report.updates).toEqual([
      expect.objectContaining({ type: "plugin", id: ID, installedVersion: "1.0.0", availableVersion: "1.1.0", autoUpdatable: true }),
    ]);

    await expect(updateExtension("site-1", "plugin", ID, { version: "1.1.0" })).resolves.toMatchObject({
      previousVersion: "1.0.0",
      version: "1.1.0",
    });
    expect(rows.get(ID)?.version).toBe("1.1.0");

    /** The update kept its own signature, so the next check proves the new release. */
    calls = [];
    expect((await checkExtensionUpdates("site-1", { force: true })).updates).toEqual([]);
    expect(calls.at(-1)?.headers).toMatchObject({
      "x-justflows-installed-version": "1.1.0",
      "x-justflows-installed-signature": v2.signature,
    });
  });

  it("asks nothing about a plugin installed without a Marketplace signature", async () => {
    process.env.JUSTFLOWS_ALLOW_UNSIGNED_PACKAGES = "1";
    try {
      await install(own, undefined);
    } finally {
      delete process.env.JUSTFLOWS_ALLOW_UNSIGNED_PACKAGES;
    }
    expect((await checkExtensionUpdates("site-1", { force: true })).updates).toEqual([]);
    expect(calls.map((call) => call.path)).toEqual(["/v1/marketplace"]);
  });

  it("still reports other updates when the lookup fails", async () => {
    await install(v1, v1.signature);
    rows.set("acme.listed", { id: "acme.listed", name: "Listed", version: "1.0.0", status: "active", manifest: {} });
    failUpdates = true;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const report = await checkExtensionUpdates("site-1", { force: true });
    expect(report.updates.map((update) => update.id)).toEqual(["acme.listed"]);
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });

  it("does not let a site without the plugin install it", async () => {
    await expect(installMarketplacePackage({ type: "plugin", id: ID, siteId: "site-1" })).rejects.toMatchObject({ status: 404 });
    expect(calls[0]?.headers).toEqual({});
  });
});
