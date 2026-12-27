// SPDX-License-Identifier: MIT

// Fetch, gate, download, and stage a Marketplace package.
//
// Shared by the install route, the manual "Update" action, and the unattended
// extension auto-updater so every path applies the same visibility, beta,
// commercial, digest, and signature checks.

import { ARCHIVE_LIMITS, type InstallResult } from "@justflows/installer";
import { assertPackageIsTrusted } from "./package-trust.js";
import { packagesInstalledDir } from "./packages-dir.js";
import { recordInstalledPackageBaseline } from "../security/extension-integrity.js";
import { retainPackageArchive } from "../backup/package-archives.js";
import {
  marketplaceListingIsBeta,
  marketplaceListingIsComingSoon,
  marketplaceListingIsPaid,
  marketplaceListingIsVisible,
} from "./marketplace-catalog.js";
import { installedReleaseHeaders, type InstalledRelease } from "./installed-release.js";
import { getJustflowsVersion } from "../runtime/version.js";
import { compareCoreVersions, parseCoreVersion } from "../updates/core-release-check.js";
import { readBoundedJson } from "../http/read-bounded.js";

/** One listing record. */
const MAX_LISTING_BYTES = 256 * 1024;

export const JUSTFLOWS_API_BASE = "https://api.justflows.com";

export function marketplaceRequestHeaders(): Record<string, string> {
  const token = process.env.JUSTFLOWS_PLATFORM_INSTALL_TOKEN?.trim();
  if (!token) return {};
  return {
    "x-justflows-site-domain": "justflows.com",
    "x-justflows-platform-token": token,
  };
}

/** Whether this install may install coming-soon and beta listings (the official platform's token is set). */
export function hasOfficialPlatformEarlyAccess(): boolean {
  return Boolean(process.env.JUSTFLOWS_PLATFORM_INSTALL_TOKEN?.trim());
}

/**
 * A registry that hangs or answers forever is still a dependency failure.
 * Without a deadline the request thread stalled indefinitely, and
 * `await download.arrayBuffer()` buffered the whole body before the installer's
 * 50 MB limit could apply — so the ceiling only ever ran after the memory had
 * already been spent.
 */
export const FETCH_TIMEOUT_MS = 30_000;
const DOWNLOAD_TIMEOUT_MS = 120_000;

export type MarketplacePackageType = "plugin" | "theme";

export interface MarketplaceListing {
  id?: string;
  name?: string;
  version?: string;
  channel?: string;
  pricing?: { type?: string };
  registry?: {
    listed?: boolean;
    free?: boolean;
    commercialMarketplace?: boolean;
    comingSoon?: boolean;
    beta?: boolean;
  };
}

/** A refusal with an HTTP status and a body the admin UI already understands. */
export class MarketplaceRequestError extends Error {
  constructor(
    readonly status: number,
    readonly body: Record<string, unknown>,
  ) {
    super(typeof body.error === "string" ? body.error : `Marketplace request failed (${status})`);
    this.name = "MarketplaceRequestError";
  }
}

/** Enforce that the update route cannot be used to reinstall or downgrade code. */
export function assertMarketplaceUpgrade(installedVersion: string, incomingVersion: string): void {
  const installed = parseCoreVersion(installedVersion);
  const incoming = parseCoreVersion(incomingVersion);
  if (!installed || !incoming) {
    throw new MarketplaceRequestError(409, {
      error: "The installed and requested versions must use semantic versioning.",
      code: "invalid_update_version",
    });
  }
  if (compareCoreVersions(incoming, installed) <= 0) {
    throw new MarketplaceRequestError(409, {
      error: `Updates must be newer than the installed version (${installedVersion}).`,
      code: "extension_downgrade_blocked",
    });
  }
}

/**
 * The archive must be the release that was asked for. Its signature binds the
 * version in its own manifest, so a validly signed older release could
 * otherwise be served under a newer listing and roll a site back. When an
 * installed version is given, the archive must also be newer than it, the
 * same guarantee core updates get from `expectedVersion`.
 */
export function assertPackageVersionMatches(
  packageVersion: string,
  requestedVersion: string,
  installedVersion?: string,
): void {
  if (packageVersion !== requestedVersion) {
    throw new MarketplaceRequestError(409, {
      error: `The downloaded package is version ${packageVersion}, not the requested ${requestedVersion}.`,
      code: "package_version_mismatch",
    });
  }
  if (installedVersion) assertMarketplaceUpgrade(installedVersion, packageVersion);
}

/** Read a response body, aborting once it exceeds `maxBytes`. */
async function readBounded(response: Response, maxBytes: number): Promise<Buffer> {
  const declared = Number(response.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new Error(`Package exceeds ${Math.floor(maxBytes / 1024 / 1024)} MB limit`);
  }
  if (!response.body) return Buffer.alloc(0);

  const chunks: Buffer[] = [];
  let total = 0;
  // Streamed rather than trusting Content-Length, which a hostile or broken
  // registry can understate or omit entirely.
  for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
    total += chunk.byteLength;
    if (total > maxBytes) {
      throw new Error(`Package exceeds ${Math.floor(maxBytes / 1024 / 1024)} MB limit`);
    }
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

function kindSegment(type: MarketplacePackageType): "plugins" | "themes" {
  return type === "plugin" ? "plugins" : "themes";
}

/** Look up one listing (a pinned version, or the latest). */
export async function fetchMarketplaceListing(
  type: MarketplacePackageType,
  id: string,
  version?: string,
  installedRelease?: InstalledRelease | null,
): Promise<MarketplaceListing> {
  const versionSegment = version ? `/versions/${encodeURIComponent(version)}` : "/versions/latest";
  const metaUrl = `${JUSTFLOWS_API_BASE}/v1/marketplace/${kindSegment(type)}/${encodeURIComponent(id)}${versionSegment}`;
  const metaRes = await fetch(metaUrl, {
    headers: { ...marketplaceRequestHeaders(), ...installedReleaseHeaders(installedRelease) },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!metaRes.ok) {
    throw new MarketplaceRequestError(metaRes.status, { error: `Listing not found (${id})` });
  }
  return readBoundedJson<MarketplaceListing>(metaRes, MAX_LISTING_BYTES);
}

/**
 * Enforced on the server, not only in the UI: hidden, coming-soon, commercial,
 * and (unless the site opted in) beta listings are never installed. `installed`
 * is set for an update of a plugin this site has a signed release of, which may
 * be unlisted.
 */
export async function assertListingInstallable(
  listing: MarketplaceListing,
  id: string,
  siteId: string | undefined,
  options: { installed?: boolean } = {},
): Promise<void> {
  if (!marketplaceListingIsVisible(listing, options)) {
    throw new MarketplaceRequestError(404, { error: `Listing not found (${id})` });
  }

  const officialEarlyAccess = hasOfficialPlatformEarlyAccess();
  if (marketplaceListingIsComingSoon(listing) && !officialEarlyAccess) {
    throw new MarketplaceRequestError(403, {
      error: "This listing is coming soon and cannot be installed yet.",
    });
  }

  /** Beta builds stay uninstallable until the installation root opts in under Settings. */
  if (marketplaceListingIsBeta(listing) && !officialEarlyAccess) {
    const { installationAllowsBeta } = await import("./marketplace-beta.js");
    const allowBeta = siteId ? await installationAllowsBeta(siteId) : false;
    if (!allowBeta) {
      throw new MarketplaceRequestError(403, {
        error: "This listing is a beta. Allow beta installs in Settings to install it.",
        code: "beta_disabled",
      });
    }
  }

  if (marketplaceListingIsPaid(listing)) {
    throw new MarketplaceRequestError(402, {
      error: "This listing is commercial. Get it on Justflows.",
      checkoutUrl: "https://justflows.com/marketplace",
    });
  }
}

/**
 * Resolve, gate, download, verify, and extract a Marketplace package into
 * `packages-installed/`. Registering it in the database is the caller's job.
 */
/**
 * Download one exact marketplace release with its published digest and
 * signature. Callers still verify both before using the bytes.
 */
export async function downloadMarketplacePackage(
  type: MarketplacePackageType,
  id: string,
  version: string,
  installedRelease?: InstalledRelease | null,
): Promise<{ buffer: Buffer; digest: string; signature: string }> {
  /** Always download via the public API; the registry downloadUrl is an internal path. */
  const downloadUrl = `${JUSTFLOWS_API_BASE}/v1/marketplace/${kindSegment(type)}/${encodeURIComponent(id)}/versions/${encodeURIComponent(version)}/download`;
  const download = await fetch(downloadUrl, {
    headers: { ...marketplaceRequestHeaders(), ...installedReleaseHeaders(installedRelease) },
    signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
  });
  if (!download.ok) {
    throw new MarketplaceRequestError(download.status, { error: "Download failed" });
  }
  const buffer = await readBounded(download, ARCHIVE_LIMITS.maxCompressedBytes);
  return {
    buffer,
    digest: download.headers.get("x-justflows-digest") ?? "",
    signature: download.headers.get("x-justflows-signature") ?? "",
  };
}

export async function installMarketplacePackage(options: {
  type: MarketplacePackageType;
  id: string;
  version?: string;
  siteId: string | undefined;
  /** When set, refuse an equal version or downgrade before downloading the archive. */
  expectedNewerThan?: string;
  /** Permissions an administrator approved for this update. */
  approvedPermissions?: readonly string[];
  /** For an update: the signed release this site has, which opens updates of an unlisted plugin. */
  installedRelease?: InstalledRelease | null;
}): Promise<InstallResult & { approvedPermissions: string[] }> {
  const { type, id, version, siteId, installedRelease } = options;
  let approvedPermissions: string[] = [];
  const listing = await fetchMarketplaceListing(type, id, version, installedRelease);
  await assertListingInstallable(listing, id, siteId, { installed: Boolean(installedRelease) });

  const resolvedVersion = version ?? listing.version;
  if (!resolvedVersion) {
    throw new MarketplaceRequestError(400, { error: "Version is required" });
  }

  if (options.expectedNewerThan) {
    assertMarketplaceUpgrade(options.expectedNewerThan, resolvedVersion);
  }

  const { buffer, digest, signature } = await downloadMarketplacePackage(
    type,
    id,
    resolvedVersion,
    installedRelease,
  );

  const { PackageInstaller } = await import("@justflows/installer");
  const installer = new PackageInstaller();
  // Verified inside the installer, while the package is still staged — see
  // the note on InstallOptions.verify.
  const result = await installer.installFromBuffer(buffer, {
    packagesDir: packagesInstalledDir(),
    justflowsVersion: getJustflowsVersion(),
    source: "marketplace",
    expectedDigest: digest || undefined,
    // Plugins run as code — install each build to its own directory so a
    // reinstall is imported fresh without a process restart.
    revisioned: type === "plugin",
    // Themes are shared between sites: a reinstall must never replace files
    // another site is using.
    immutable: type === "theme",
    verify: async (manifest, resultDigest) => {
      if (manifest.type !== type) {
        throw new Error(`Package type mismatch (expected ${type})`);
      }
      if (manifest.id !== id) {
        throw new Error(`Package id mismatch (expected ${id})`);
      }
      assertPackageVersionMatches(manifest.version, resolvedVersion, options.expectedNewerThan);
      assertPackageIsTrusted(manifest as unknown as Record<string, unknown>, resultDigest, {
        marketplaceSignature: signature || undefined,
      });
      if (type !== "plugin" || !siteId) return;
      const { pluginRequirementError } = await import("../plugins/plugin-requirements.js");
      const requirement = await pluginRequirementError(siteId, manifest, "install");
      if (requirement) throw new Error(requirement);
      const { assertPluginPermissionsApproved } =
        await import("../plugins/plugin-permission-approval.js");
      approvedPermissions = await assertPluginPermissionsApproved(
        siteId,
        manifest,
        options.approvedPermissions,
      );
    },
  });
  await recordInstalledPackageBaseline({
    packageDir: result.installedPath,
    packageId: result.manifest.id,
    packageType: result.manifest.type,
    version: result.manifest.version,
    archiveDigest: result.digest,
  });
  await retainPackageArchive(buffer, {
    digest: result.digest,
    type: result.manifest.type,
    id: result.manifest.id,
    version: result.manifest.version,
    source: "marketplace",
    signature: signature || undefined,
  });
  return { ...result, approvedPermissions };
}
