# Packaging a `.jfpkg`

A `.jfpkg` is a gzipped ustar archive for a plugin, theme, or CSS provider. The
installer extracts it with Node builtins (no native `tar` addon) and requires
`justflows.json` at the **root** of the archive.

Every package type declares the supported host range in `justflows.json` as
`"engines": { "justflows": ">=0.1.8 <0.2.0" }`. The installer rejects a
package outside that range while it is still staged. See
[SDK-COMPATIBILITY.md](SDK-COMPATIBILITY.md).

Development hosts are compared by their base release when necessary. For
example, `0.1.8-dev.1` may install a package requiring `>=0.1.8 <0.2.0`, but it
may not install one requiring `>=0.1.9`. Published stable host and package
versions continue to follow ordinary SemVer ordering.

Minimum plugin layout after extract:

```
justflows.json
dist/index.js
```

If the plugin ships public styles or other runtime assets, include their built
forms below `dist/` too. For a stylesheet registered through `theme.css`, the
usual layout is:

```
justflows.json
dist/index.js
dist/styles/plugin.css
```

The host does not compile or copy assets after install. Resolve packaged files
relative to `import.meta.url`, and make the plugin's `build` script create every
file its runtime reads. Keep source-only files out of the archive when the
compiled `dist/` copy is sufficient. Dedicated `tests/` folders,
`tsconfig.tests.json`, and Vitest configurations are development files and
should not be included in `.jfpkg` archives.

Pack from the plugin folder so the manifest is not nested:

```bash
cd plugins/acme-seo
pnpm build
COPYFILE_DISABLE=1 tar -czf ../../acme-seo.jfpkg justflows.json dist
```

macOS `tar` otherwise adds `._*` AppleDouble files; `COPYFILE_DISABLE=1`
avoids that.

Install by dropping the file on Admin → **Plugins → Manage plugins**. The host does not run
`npm install`, compile TypeScript, or build CSS from a plugin or theme archive —
ship ready-to-run JavaScript and assets.

The one exception is a CSS provider that declares npm `dependencies` (and
optionally a Tailwind `postInstall` build). The host installs them when the
provider is activated, and only from a `package-lock.json` the provider ships
next to its `justflows.json`: lockfile version 2 or later, its root
dependencies equal to the manifest's, and every package a `https` registry
download with a `sha512` integrity hash. The host runs `npm ci --ignore-scripts`,
so each download is checked against the lockfile, and the lockfile is covered by
the package's signature. A provider with dependencies and no valid lockfile is
not built. Generate the lockfile with `node scripts/lock-css-providers.mjs
<provider-dir>`; it installs from the same `package.json` the host writes.

A plugin `justflows.json` must declare `registry` with every listing field
(commercial flag, publisher visibility, coming-soon, beta, free/paid and price,
category, tags, and screenshots). `justflows check` refuses a plugin that leaves
one out. See [MANIFEST.md](MANIFEST.md).

A package signed by the Marketplace can also be uploaded by hand. Select the
`.jfpkg` and its signature file `<package>.jfpkg.sig` together on **Manage
plugins**. The signature file holds the base64 signature the registry sends in
the `x-justflows-signature` header of a download. It covers the package id,
version, publisher and archive digest, so a file from another release is
refused, even if the digest is pinned or unsigned packages are allowed. A plugin
with a closed license can only be uploaded this way. Theme and CSS provider
uploads do not take a signature file.

An uploaded plugin gets updates like one installed from the Marketplace: the
update check compares ids and versions, not how a plugin was installed. A plugin
that is not listed is missing from the catalogue, so for each installed plugin it
does not find there, the site asks the registry about that plugin and sends the
version and the signature of the installed release as proof
(`x-justflows-installed-version` and `x-justflows-installed-signature`). The
registry then offers newer signed releases of that plugin only. This needs the
signature kept at installation: a plugin installed with a pinned digest or as an
unsigned package has none, and the site never sends its id. Treat the
`.jfpkg.sig` of an unlisted plugin as confidential, since anyone who has it can
download that plugin's updates.

Since 0.1.2 the installer refuses an unsigned `.jfpkg` unless you pin its
SHA-256 digest in `JUSTFLOWS_TRUSTED_PACKAGE_DIGESTS`, or you set
`JUSTFLOWS_ALLOW_UNSIGNED_PACKAGES=1` (local development only).

The installer also rejects path traversal, oversized archives, and invalid
manifests. See `packages/installer/src/archive-safety.ts`.
