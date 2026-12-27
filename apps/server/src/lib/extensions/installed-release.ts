// SPDX-License-Identifier: MIT

import { readRetainedPackageMeta } from "../backup/package-archives.js";
import { readInstalledPackageIdentity } from "../security/extension-integrity.js";

/** An installed release and the Marketplace signature it was installed with. */
export interface InstalledRelease {
  version: string;
  signature: string;
}

const SIGNATURE = /^[A-Za-z0-9+/_-]{16,1024}={0,2}$/;

/**
 * The signed release behind an installed plugin, or null when it was installed
 * without a Marketplace signature. The signature was verified at install and is
 * kept with the package archive, whether the package came from the Marketplace
 * or was uploaded with its `.jfpkg.sig`.
 */
export async function installedPluginRelease(
  id: string,
  manifest: Record<string, unknown> | null | undefined,
): Promise<InstalledRelease | null> {
  const installedPath = typeof manifest?.installedPath === "string" ? manifest.installedPath : "";
  if (!installedPath) return null;
  const identity = await readInstalledPackageIdentity(installedPath);
  if (!identity || identity.packageType !== "plugin" || identity.packageId !== id) return null;
  const meta = await readRetainedPackageMeta(identity.archiveDigest);
  const signature = meta?.signature?.trim() ?? "";
  if (!meta || meta.id !== id || meta.version !== identity.version || !SIGNATURE.test(signature)) return null;
  return { version: identity.version, signature };
}

/**
 * Proves to the registry that this site has a release of the plugin, which
 * opens updates of that plugin when it is not listed in the Marketplace.
 */
export function installedReleaseHeaders(release: InstalledRelease | null | undefined): Record<string, string> {
  if (!release) return {};
  return {
    "x-justflows-installed-version": release.version,
    "x-justflows-installed-signature": release.signature,
  };
}
