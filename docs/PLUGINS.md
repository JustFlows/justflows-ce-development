# Plugin author guide

Start from [`plugins/hello-world`](../plugins/hello-world). That folder is the
supported example: copy it, change the id, and build.
The first-party Consent plugin lives in the separate plugin registry repository,
not in this checkout. It provides a fuller example: a stylesheet, sync and async
filters, HTTP routes, a bundled browser runtime, an admin page, and `plugin_data`
records with `deleteData` cleanup. Local example tests live in
`plugins/hello-world/tests/unit/`; see [local testing](TESTING-EXTENSIONS.md).

```bash
cp -R plugins/hello-world plugins/my-seo
# edit plugins/my-seo/package.json, justflows.json, and src/index.ts
pnpm --filter justflows.my-seo build
```

Every plugin id is **`<namespace>.<name>`** in lowercase letters, digits,
single hyphens, and dots, for example `acme.forms`. The namespace is the
publisher's:

- `justflows` is the official namespace, used only for Justflows plugins.
- A Marketplace publisher gets one namespace, such as `acme`, and can only
  submit ids inside it. The registry assigns it to the publisher account; a
  manifest cannot claim it.
- A few namespaces are reserved for everyone (`jf`, `official`, `marketplace`,
  `core`, and others in `RESERVED_PUBLISHER_NAMESPACES` in the SDK). The
  manifest validator refuses them at install.

The admin URL (`/admin/plugins/<id>`) and the asset mount (`/ext/<id>/…`) are
built from the id. The admin labels plugins outside the `justflows` namespace
as third-party. The namespace alone proves nothing about a package installed
outside the Marketplace, because anyone can build a package with any id. Only a
marketplace signature ties an id to its publisher.

The loader looks for `dist/index.js` or `index.js`. TypeScript in `src/` is not
loaded at runtime.

Do not put plugins under `packages/` — that tree is platform code.

## Install the SDK

`@justflows/sdk` and `@justflows/admin-bridge` are public packages on
npmjs.org. No token or `.npmrc` setup is needed:

```bash
npm install --save-dev @justflows/sdk
npm install --save-dev @justflows/admin-bridge   # only for an admin app
```

List the SDK as a peer and development dependency, at the lowest version whose
features you use:

```json
{
  "peerDependencies": { "@justflows/sdk": "^1.2.0" },
  "devDependencies": { "@justflows/sdk": "^1.2.0" }
}
```

The host supplies the runtime, so the SDK version you build against is a
minimum, not something you ship. Keep `engines.justflows` in step with it; see
[SDK-COMPATIBILITY.md](SDK-COMPATIBILITY.md#installing-the-sdk).

## Lifecycle

A plugin module exports a default `PluginModule`:

```ts
import type { PluginModule } from "@justflows/sdk";

const plugin: PluginModule = {
  manifest: {
    id: "justflows.acme",
    name: "Acme",
    version: "1.0.0",
    license: "GPL-2.0-or-later",
    engines: { justflows: ">=0.1.8 <0.2.0" },
    permissions: [],
    main: "index.js",
  },
  activate(ctx) {
    ctx.hooks.action("content.published", (event) => {
      ctx.logger.info("published", { contentId: event.contentId });
    });
  },
  deactivate() {
    // optional — registered hooks are cleaned up for you
  },
  async deleteData(ctx) {
    // required — called when the plugin is deleted
    await ctx.data.clear();
  },
};

export default plugin;
```

The host exposes its versions as `ctx.runtime.justflows`, `ctx.runtime.sdk`, and
`ctx.runtime.sdkApi`. See [SDK-COMPATIBILITY.md](SDK-COMPATIBILITY.md) before
choosing a compatibility range or deprecating a public integration.

`activate` receives `PluginContext`: hooks, settings (`plugin_data`, not
`site_settings`), logger, cache, HTTP routes, plugin-scoped data, encrypted
`secrets`, short-lived `databases` probes, table `upsert`/`findOne`,
`content.ensureType` / `content.ensurePage` / `content.deleteType`,
`blocks.register`, `patterns.register`, and `cookies.declare` / `cookies.list`. See
[HOOKS.md](HOOKS.md) and [PERMISSIONS.md](PERMISSIONS.md).

### Keep `activate` short

When the site starts, Justflows activates plugins one by one and serves no
request until every plugin has had its turn. Register hooks, routes, blocks and
jobs in `activate`; do slow work, and anything that reads site content, in a job
or on the first request instead.

- **Time limit.** A plugin whose `activate` has not finished after 30 seconds is
  skipped: it is marked as failed, the error is logged, and the site starts
  without it. Anything it registers after that is removed again. Fix the plugin
  and turn it on again, or restart the site. An operator can change the limit
  with `JF_PLUGIN_ACTIVATE_TIMEOUT_SECONDS` (at most 3600).
- **Reading content during `activate`.** Since SDK 1.4.0, `ctx.content.listPublished`
  and `ctx.content.getPublished` return each entry's `path`. Working out that
  path asks every active plugin for its permalink bases and layout targets, so it
  waits until all plugins are active. Called from `activate` while the site
  starts, it does not wait (that would wait on the calling plugin itself; before
  this was fixed it hung the whole site). It answers with the plugins that are active so far:
  paths and visibility rules from plugins that start later are missing, and an
  entry a later plugin's visibility rule would show is left out. The server log
  names the plugin once. Read content in a job or a route handler to get the
  full answer.
- **While the site starts,** `/api/updates/status` answers `503` with
  `{ "error": "starting", "boot": { "phase": "plugins", "pluginId": "…", "seconds": 12 } }`,
  so the update screen can say which plugin the site is waiting on.

## Register blocks

`ctx.blocks.register()` adds a block to the page builder. Its `schema` builds
the inspector: each key is one prop, and the field entry
(`PluginBlockField`) controls how it is edited.

| Field | Effect in the inspector |
| --- | --- |
| `type` | `string`, `textarea`, `number`, `boolean`, `select`, `media` (one image URL), or `images` (a list of `{ src, alt, caption }` added by upload, from the media library, or by URL) |
| `label`, `help` | Field label (defaults to the prop key) and one line of help |
| `default` | Shown while the prop is unset. Blocks start with empty props, so `validateProps` must apply the same default |
| `options`, `optionLabels` | Fixed choices and the text shown for each value |
| `optionsUrl` | Same-origin path the editor GETs for choices. It must answer `{ options: [{ value, label }] }` |
| `multiple` | Pick several choices as a searchable checklist. The prop is saved as a string array, in the order they were ticked |
| `showWhen` | `{ field, equals }`: show the field only while another prop equals that value or one of an array of values |

```ts
ctx.blocks.register({
  type: "acme.featured",
  version: 1,
  title: "Featured items",
  schema: {
    source: { type: "select", label: "Show", options: ["all", "picked"], optionLabels: { all: "Everything", picked: "Pick items" }, default: "all" },
    items: {
      type: "select",
      label: "Items",
      multiple: true,
      optionsUrl: "/ext/acme.featured/blocks/options/items",
      showWhen: { field: "source", equals: "picked" },
    },
  },
  validateProps: (raw) => ({ /* coerce and default every prop */ }),
  render: (props) => "…",
});
```

The options route is an ordinary plugin HTTP route; check the session and a
capability before answering. `render` is synchronous, so load live data in a
`content.blocks` filter and write it into the block props before render.

The builder previews a plugin block with the block's own `render`, sanitized
like an HTML block (no scripts or event handlers), and the active theme's
styles.

### Images

For `media` and `images` fields the host adds a `responsive` prop before
render: a map from each uploaded image URL to its stored derivatives
(`ResponsiveImageProp`). Render images with the SDK helpers so they get the
same `<picture>`, `srcset`, lazy loading, and URL filtering as `core.image`:

```ts
import { applyResponsiveProp, escapeHtml, renderResponsiveImage, type ResponsiveImageProp } from "@justflows/sdk";

render: (props) => {
  const responsive = (props.responsive ?? {}) as Record<string, ResponsiveImageProp>;
  return (props.items as Array<{ src: string; alt: string; caption: string }>)
    .map((item) => `<figure>${renderResponsiveImage(
      applyResponsiveProp({ src: item.src, alt: item.alt, sizes: "(max-width: 700px) 100vw, 33vw" }, responsive[item.src]),
    )}<figcaption>${escapeHtml(item.caption)}</figcaption></figure>`)
    .join("");
},
```

`renderResponsiveImage` drops an unsafe URL and returns an empty string for it,
so pass the stored `src` as is. `validateProps` runs on the props after the
host adds `responsive`, so return that map with the other props.

### Links and languages

Link to site pages with plain root paths such as `/shop` or
`/product/${slug}`. Do not add a locale prefix yourself. On a page rendered
in a non-default language (`/nl-NL/...`), the host prefixes internal
`<a href>` and `<form action>` targets in the rendered HTML. It also loads a
small script that does the same for links your client code adds later. The
host leaves alone paths that already have a locale, app routes (`/api`,
`/ext`, `/login` and the other sign-in pages, the admin path), your registered HTTP routes, files (a dot
in the last segment), and `hreflang` links. If a page has no translation in
that language, `/nl-NL/<path>` shows the default-language entry with Dutch
site chrome. Its canonical URL points at the original.

## Register editor patterns

Plugins can contribute complete page designs or smaller sections to the block
editor with `ctx.patterns.register()`. Registration is synchronous, validated,
scoped to the plugin, and automatically removed when the plugin deactivates:

```ts
ctx.patterns.register({
  id: "feature-grid",
  title: "Product feature grid",
  description: "Three product benefits with an editable call to action.",
  category: "features",
  requiresBlockTypes: ["acme.cards.feature"],
  blocks: [
    {
      id: "features",
      type: "acme.cards.feature",
      version: 1,
      props: { heading: "Why customers choose us" },
    },
  ],
});
```

Pattern ids are local to the plugin; the host exposes the example above as
`acme.plugin:feature-grid`, so another plugin can safely use the same local id.
Every non-core block used anywhere in the tree must appear in
`requiresBlockTypes`. The shared SDK `BlockPatternSchema` validates the complete
tree, and the server sanitizes it before preview or insertion. Use category
`pages` only for a complete design that should replace the editor canvas after
confirmation; every other category appends to the current page.

The returned disposer removes that one registration early when needed. Plugins
can normally ignore it because deactivation removes all their patterns.

## Placeholder images

When an image slot is empty, show the site's placeholder. Don't ship your own
fallback. `ctx.media` is synchronous, so a block's `render()` can call it, and
it needs no permission:

```ts
render(props) {
  const img = props.imageSrc
    ? `<img src="${esc(props.imageSrc)}" alt="${esc(props.alt)}">`
    : ctx.media.placeholderHtml("thumbnail", { className: "acme-card__img" });
  return `<div class="acme-card">${img}</div>`;
}
```

`placeholder(kind)` returns `{ kind, src, width, height, source }`, or `null`
when the site owner switched placeholders off. `placeholderHtml()` returns a
decorative, sized `<img class="jf-placeholder jf-placeholder--<kind>">`, or `""`
when placeholders are off.

A plain `<img src="/uploads/...">` in that markup is upgraded on the public
page to `<picture>` / `srcset` (WebP, and AVIF when it is enabled) whenever
the file has responsive variants. The block does not have to call
`renderMediaImage()` for that. Call it when the image needs a `sizes` value
other than `100vw`. See [Media and responsive images](MEDIA.md).

The core kinds are `generic` (4:3), `featured` (16:9), `thumbnail` (1:1),
`avatar`, and `og` (1200×630 PNG). An unknown kind gets `generic`.

To ship a default for a kind of your own, register it under your plugin id. It
appears in Admin → Settings → Placeholders, where the site owner can replace
it. It is removed on deactivate:

```ts
ctx.media.registerPlaceholder("acme.shop.product", {
  src: "/ext/acme.shop/product-placeholder.svg", // from manifest.assets.dir
  width: 800,
  height: 800,
  label: "Product image",
});
```

For each kind, the first match wins:

1. the site owner's image;
2. the `media.placeholder` filter;
3. your registered image;
4. the shipped default.

The filter is synchronous. Return another image, or `null` to leave the slot
empty:

```ts
ctx.hooks.filter("media.placeholder", (image, { kind }) =>
  kind === "avatar" ? { ...image!, src: "/ext/acme.avatars/face.svg" } : image,
);
```

`src` must be a site-root path or an `https:` URL; the host ignores anything
else. `/ext/<pluginId>/` serves images (`.svg`, `.png`, `.jpg`, `.webp`,
`.avif`, `.gif`) from your `manifest.assets.dir` as well as scripts and
stylesheets. SVGs are served with a sandboxing Content-Security-Policy.

## Declare the cookies you set

Any plugin that writes a cookie that is **not strictly necessary** must declare
it so the site's consent banner can disclose it and expire it when its category
is withdrawn:

```ts
activate(ctx) {
  ctx.cookies.declare({
    name: "_ga_*",                 // exact name, or a prefix ending in "*"
    category: "analytics",         // necessary | preferences | analytics | marketing
    purpose: "Google Analytics session state",
    provider: "Google",
    duration: "13 months",
  });
}
```

Declarations are removed automatically on deactivate. `ctx.cookies.list()`
returns the whole site registry — the host's own cookies plus every active
plugin's — with the operator's category overrides applied
(saved through `GET`/`PUT /api/cookies`, which a consent plugin's admin
screen uses). Before setting a non-essential cookie from your own
client code, check `window.justflowsConsent?.allowed("<name>")`.

## Page templates

A plugin that owns content types ships their page templates itself, so themes
stay plugin-agnostic. Declare a `templates` block and put block documents (the
same shape as a theme's `templates/*.json`) in that folder:

```jsonc
// justflows.json
"templates": { "dir": "templates" }   // default "templates"; relative, no ".."
```

```text
plugins/acme/templates/
  single-product.json
  single-cart.json
  single-checkout.json
```

While the plugin is active, the host checks each template-hierarchy slug in this
order: the site's own override, then the active theme's file, then the plugin's
file. A theme can still restyle a plugin page by shipping the same slug, and a
plugin template beats the generic `single` / `singular` fallbacks. Deactivating
the plugin drops its templates. Ship the folder inside your `.jfpkg`.

## Client-side assets

For a stylesheet folded into `/theme.css`, keep using the `theme.css` filter
(next section). For **JavaScript** — or a standalone stylesheet — that runs on
the public site, declare an `assets` block in the manifest and drop the files in
the package:

```jsonc
// justflows.json
"assets": {
  "dir": "public",              // default "public"; relative, may be "dist/public"
  "scripts": ["widget.js"],     // relative to dir; .js / .mjs
  "styles": ["widget.css"]      // relative to dir; .css
}
```

On activation the host:

- serves `<dir>/**` at `/ext/<pluginId>/**` (path-validated, correct
  `Content-Type`) for direct access, and
- **concatenates every active plugin's `scripts` / `styles` into one
  content-hashed bundle** and adds it to **every public page** right after the
  SEO head:
  `<link rel="stylesheet" href="/jf-plugins.<hash>.css">` +
  `<script src="/jf-plugins.<hash>.js" defer></script>`. One plugin script and
  one plugin stylesheet per page, whatever the plugin count; the hash changes
  when any plugin's files change (`Cache-Control: immutable`). Set
  `PLUGIN_ASSETS_BUNDLE=0` to emit a `<script>` per file instead (debugging).

No `ctx.http` route and no `html.head` filter. Deactivating the plugin drops
its route and rebuilds the bundle without it. The **static-site exporter
downloads the bundle automatically**, so a plugin's front-end works on a
static/CDN deployment with zero extra wiring — see
[STATIC-EXPORT.md](STATIC-EXPORT.md). Pages that must stay live go through
[`staticExport.exclude`](#keep-a-page-out-of-the-static-export).

Each `scripts` entry is wrapped in its own IIFE before concatenation, so a
missing semicolon or a stray top-level `var` in one plugin can't break another;
write them as self-contained enhancement scripts (no `import`/`export` — a file
that needs modules must be pre-bundled).

Rules: paths are relative to `dir`, must be `.js`/`.mjs`/`.css`, and must not
contain `..`; at most 20 of each. Ship the `dir` inside your `.jfpkg`. Write
the scripts as progressive enhancement (the page is already server-rendered) and
load anything heavy on demand. A script that needs server data calls one of your
own `ctx.http` routes with `fetch()` — the same "client calls an API" pattern a
static host requires; server-side hook code (`content.published`, DB writes,
secrets) cannot run in a page and is never bundled.

Working example: `plugins/hello-world` (`public/hello-world.js` +
`assets` in `justflows.json`).

### Per-block assets

A script or stylesheet only one of your blocks needs belongs in
`assets.blocks`, keyed by a block type you register with `ctx.blocks.register`:

```jsonc
"assets": {
  "dir": "public",
  "blocks": {
    "acme.widgets.slider": { "scripts": ["slider.js"], "styles": ["slider.css"] }
  }
}
```

These files are not bundled and not added to every page. The host adds them
only to a page that renders that block, whether from content, the header or
footer, or a widget area: the stylesheet before `/theme.css`, the script deferred at
the end of the body, each file once. Each URL carries a content version
(`/ext/<pluginId>/slider.js?v=<hash>`) that browsers cache for good, and a new
plugin version links a new URL.

The host finds the block through a `<!--jf-block:<type>-->` comment that it adds
after every rendered plugin block, so keep the block's `render` output as is.
Only your own namespace counts (a key for another plugin's or a core block is
ignored); at most 50 block types with 10 scripts and 10 styles each.

### Assets for markup

When the markup a file works on does not come from one of your blocks (a page
your plugin fills through a `core.html` container, a template, or an element
other content can contain), list selectors in `assets.markup`:

```jsonc
"assets": {
  "dir": "public",
  "markup": [
    { "match": ["#acme-cart-page", "[data-acme-buy]"], "scripts": ["cart.js"] },
    { "match": [".acme-store*"], "styles": ["store.css"] }
  ]
}
```

A rule applies when the finished page contains an element matching any of its
`match` selectors: `#id`, `.class`, `.class-prefix*` (any class that starts
with the prefix), or `[attribute]`. Only real markup counts, not text that
mentions it. Files load like per-block assets: stylesheets before the theme
stylesheet, scripts deferred at the end of the body, versioned URLs, each file
once. At most 20 rules, with 20 selectors and 10 scripts and 10 styles each.

**Choosing where an asset goes.** `scripts` / `styles` reach every public page,
so keep them for code every page needs, such as a consent banner or analytics.
Anything that works on one block belongs in `assets.blocks`; anything that works
on known markup belongs in `assets.markup`. The same goes for the `theme.css`
filter: CSS folded into `/theme.css` is downloaded with every page, so ship a
component's stylesheet as a per-block or markup asset instead. Per-page
stylesheets are linked before `/theme.css`, so the theme and the site's
Additional CSS still override them.

## Ship your own admin app

A plugin's admin screens are **its own app**, not React pages compiled into the
host bundle. Declare `adminApp` in the manifest, ship an HTML build in the
package, and the host mounts it in a same-origin `<iframe>` inside the admin
shell — the plugin owns the whole screen and its design; core carries no page,
route, or `if (pluginId === …)` for it.

```jsonc
// justflows.json — paths are relative to /admin/plugins/<your plugin id>;
// omit `path` for that namespace root.
"permissions": ["admin:extend"],
"adminMenu": [
  { "id": "forms", "label": "Forms", "icon": "✉", "domain": "extensions" }
],
"adminApp": {
  "dir": "admin",                       // default "admin"; relative, may be "dist/admin"
  "locales": {                          // required; paths are relative to dir
    "en": "locales/en.json",            // required fallback catalog
    "nl": "locales/nl.json"             // optional extra languages
  },
  "routes": [
    { "entry": "index.html", "title": "Forms" }   // no `path` → the namespace root
  ]
}
```

On activation the host:

- serves `<dir>/**` at `/ext/<pluginId>/admin/**` to staff only: a revoked
  session or one for another site answers `401`, and a role with only member
  capabilities answers `403` (path-validated, correct
  `Content-Type` for `.html/.js/.css/.json/.svg/.png/.woff2/…`). HTML is
  `no-store` and `frame-ancestors 'self'`; other build files get a short TTL.
  `admin/` is a **reserved sub-namespace** under `/ext/<pluginId>/` — a plugin
  that also ships `assets` cannot serve a literal `assets/admin/…` path.
- for every `adminMenu` item whose `path` matches an `adminApp` route, the
  sidebar entry loads `/ext/<pluginId>/admin/<entry>` in a frame instead of the
  generic plugin page. A route `title` overrides the menu label. A route path
  with no matching `adminMenu` item is not reachable — declare both.

**Host ⇄ frame bridge.** The two sides talk only over `postMessage` (use
`@justflows/admin-bridge`), never a shared React runtime:

| Direction     | Message                                           | Purpose                                                                         |
| ------------- | ------------------------------------------------- | ------------------------------------------------------------------------------- |
| plugin → host | `ready`                                           | frame mounted; host replies with `context`                                      |
| plugin → host | `resize { height }`                               | host sizes the iframe to fit                                                    |
| plugin → host | `navigate { path }`                               | host routes to another `/admin/…` page (or opens an `http(s)` URL in a new tab) |
| host → plugin | `context { locale, adminBase, routePath, theme, catalogs }` | sent on `ready`, on load and when the light/dark scheme changes. `theme` is `"light"` or `"dark"`. `catalogs` maps each `adminApp.locales` code to its `/ext/…/admin/…json` URL |
| host → plugin | `route { routePath }`                             | host URL changed under the plugin's path — follow it in the frame's own router  |

The frame is same-origin, so the plugin reads the CSRF cookie itself and calls
its **own** `ctx.http` routes for data — nothing is proxied through core. Server
work (DB, secrets, `content.published`) still lives in the plugin's `activate()`
module, exactly as for any plugin; only the screen moved into the frame.

Rules: `dir` and `entry` are relative, no `..`; `entry` must be `.html`; each
`path` is relative to `/admin/plugins/<your plugin id>` (omit it for the root);
at most 40 routes. Ship the `dir` inside your `.jfpkg`. A route whose `path`
starts with `settings/` (for example `settings/backups`) is a sub-page of the
plugin's Settings page, which links to it when the plugin's `admin.menu` lists
that path (it can be `listed: false` to stay out of the menu).

**Locales are part of the manifest.** An `adminApp` must declare `locales.en`.
That English file is the default catalog: the frame uses it whenever the admin
language has no catalog, and for any string missing from another language. Add
further codes (`nl`, `de`, `fr`, `es`, …) only when you ship those files. Paths
are relative to `dir`. Each file is a flat JSON object of string values, for
example `{ "save": "Save" }`. A minimal English catalog may contain only the
strings the screen shows. CI rejects a plugin manifest that ships `adminApp`
without `locales.en`, and rejects a declared path whose JSON file is missing.

### Look like the admin

`@justflows/admin-bridge` gives an admin app the admin's own look, so your
screens match core in light and dark without copying its stylesheet.

```ts
import { applyAdminStyles, button, card, createAdminBridge, field, pill, syncHostDesign, table, toast } from "@justflows/admin-bridge";

applyAdminStyles();                          // the admin's buttons, fields, pills, tables, cards, toasts
const bridge = createAdminBridge();
bridge.onContext((context) => {
  syncHostDesign(context.theme);             // the admin's colours, typeface and light/dark choice
  const { card: orders, body } = card("Orders", [button({ label: "Add order", variant: "primary", icon: "plus" })]);
  body.append(table({ columns: ["Order", "Status"], rows: [["#1042", pill("Paid", "ok")]], empty: "No orders yet." }));
  document.body.replaceChildren(orders);
});
bridge.ready();
```

| Export | What it gives you |
| --- | --- |
| `syncHostDesign(theme)` | The admin's design tokens (`--jf-bg`, `--jf-surface`, `--jf-text`, `--jf-accent`, …), typeface and light/dark choice. `theme` is always `"light"` or `"dark"`: with System the admin sends the scheme the OS resolves to, and sends the context again when that changes. Keep your page's `body` background transparent so the admin's surface shows through. Call it again when the context changes so you follow the admin's switch. |
| `applyAdminStyles()` | The admin's classes (`jf-btn`, `jf-field`, `jf-input`, `jf-badge`, `jf-card`, `jf-table`) and token defaults for use outside the admin. Opt in: an app that styles these class names itself is left alone. |
| `button`, `field`, `pill`, `card`, `table`, `toast` | The same primitives as DOM elements: one main action per screen (`variant: "primary"`), labelled fields with hints, status pills (`ok`, `warn`, `error`, `info`), and toasts screen readers hear. |
| `pagination({ page, pageSize, total, onPage, labels, locale })` | Numbered pages under a list, as the admin's own lists show them: "51–100 of 1,234", Previous, the first, last and nearby page numbers, and Next. Pass `labels` in the admin's language. It loads its own styles, so an app with its own stylesheet can use it too. `pageItems(page, pages)` gives the numbers alone. (admin-bridge 0.3.1) |
| `table({ …, cards: true })`, `asCards(table)` | A list table that becomes one card per row on phones (below 720px), like the admin's own lists. `asCards` does the same for a table your app builds itself: it labels each cell with its column header (the first column is the card's title). |
| `accordionSection` | The collapsible section the admin's settings use (Disclosure). |
| `icon(name)`, `iconMarkup(name)`, `ADMIN_ICONS` | The admin's line icons, 24×24 and stroked with `currentColor`. |

**Contrast.** The admin's colours meet WCAG 2.2 AA in light and dark. When you
draw your own controls, keep text on `--jf-text`, `--jf-text-2` or
`--jf-text-3`, draw the edges of fields and switches with
`--jf-control-border` (3:1 on every surface), and show keyboard focus as a solid
2px `--jf-accent` ring (`box-shadow: 0 0 0 2px var(--jf-accent)`), not a pale
tint.

**Icons by name.** Wherever a manifest takes an icon (`adminMenu`,
`adminSection`, `adminActions`), name one of the admin's line icons instead of
an emoji, so your plugin's rows look like core's in light and dark:

home, file, folder, box, tag, image, chat, trash, bag, brush, sliders, layout, user, users, key, lock, plug, grid, wrench, pulse, refresh, shield, server, search, gauge, list, puzzle, route, code, login, history, settings, link, phone, redirect, mail, globe, webhook, sparkles, cloud, database, building, scale, forms, calendar, sun, moon, monitor, logout, menu, sidebar, plus, check, chevron, chart, cookie, truck, card, pin, receipt, flask, bolt, play, store, download, percent, inbox, pencil, bell, book, clock, alert, external, fingerprint.

An `adminMenu` icon is at most 8 characters, so use a shorter name there
(`fingerprint` fits `adminActions` and `adminSection`). Common emoji (📅, 🛍,
💬, 📊…) still show as the matching line icon; any other emoji shows as is.

### Show that work is running

When your screen waits on something that takes a while, such as an import or
a long save, tell the admin. It shows its global loader, a bar along the top
of the admin and a short label at the bottom, the same one the admin's own
screens use. Work that ends within a quarter of a second never shows it.

```ts
const result = await bridge.track(api("import", body), "Importing companies…");

/** Or report it yourself. Each call replaces your previous report. */
bridge.busy(true, "Checking the file…");
bridge.busy(false);
```

`track` keeps the loader on while any tracked work runs and ends it however
the work ends. The loader also stops when your frame reloads or closes, so a
screen that fails half way cannot leave it running. Without a label the admin
says "Working…" in the user's language. Needs admin bridge 0.4.0; older hosts
ignore the message.

## Content editor panels

`editorPanels` in the manifest adds sections to the content editor, next to
Content, Discussion, and Advanced, while the plugin is active. It needs
`admin:extend`. Each field is saved in the entry's `fields` under its `key`, so
your hooks read it from `PublicPageContext.fields` or the content API.

```json
"editorPanels": [
  {
    "id": "seo",
    "title": { "en": "SEO", "nl": "SEO" },
    "indexableOnly": true,
    "fields": [
      { "key": "seoTitle", "type": "text", "label": { "en": "SEO title" }, "placeholder": "{title}" },
      { "key": "seoImage", "type": "image", "label": "Social image" }
    ]
  }
]
```

| Field | Effect |
| --- | --- |
| `type` | `text`, `textarea`, `url`, `image` (media library picker), or `checkbox` |
| `label`, `hint`, `placeholder` | One string, or `{ "<locale>": "<text>" }`; the editor picks the admin language, then its base language, then `en` |
| `placeholder` tokens | `{title}`, `{excerpt}`, and `{url}` become the entry's title, excerpt, and public address |
| `indexableOnly` | Show the panel only for content types included in search engines |
| `app` | Relative admin-app path, such as `comments`. The editor embeds that screen and passes the content id. A panel has `fields` or `app`. |

An `app` panel is how a plugin configures one entry without a separate list of every page. The screen reads `contentId` from the admin bridge. At most 5 panels per plugin and 20 fields per panel.

### Workspace panels

`workspacePanels` adds cards to Platform → Workspace on the main site. Each
card embeds one admin-app screen, and the screen reads `workspaceId` from the
admin bridge. Your plugin's own routes decide who may read or change that
workspace's settings.

```json
"workspacePanels": [
  { "id": "server", "title": { "en": "Server", "nl": "Server" }, "app": "workspace" }
]
```

At most 5 workspace panels per plugin. Both panel kinds need `admin:extend`.

### Home cards

`dashboardPanels` adds cards to the admin Home page. Each card embeds one
admin-app screen, like a workspace panel. Keep it to a short summary that links
into your plugin, such as today's orders or the next bookings. A card shows
only to users who may open your plugin's admin pages, and your routes still
check every request.

```json
"dashboardPanels": [
  { "id": "today", "title": { "en": "Today's orders", "nl": "Bestellingen vandaag" }, "app": "dashboard", "size": "small" }
]
```

`size` is `small` (the default, cards share a row) or `wide` (the full width).
At most 3 cards per plugin. Needs `admin:extend`. Small cards form the row of
numbers at the top of Home; wide cards come after the drafts. A card shows only
to users who may open both your plugin and its page at `<app>`, so a card
drawn from a page you limit with `roles` follows those roles.

`placement: "top"` puts the card above every other card, full width, for
something the person has to act on. It stays hidden until your app calls
`bridge.setVisible(true)`; call `bridge.setVisible(false)` to hide it again.
Any card can hide itself the same way.

A card that often has nothing to say can name a `visibility` route, like a
menu item's (see [Sidebar visibility](#sidebar-visibility)). The admin asks
it first and loads the card's app only on `{ visible: true }`, so Home spends
one small request on it instead of a frame, a script, and your app's own
requests. Older cores ignore `visibility` and always load the card.

With `platform:network`, `network: true` also puts the card on Home of every
other site while your plugin is active on the main site, like a `network: true`
admin page. Its app talks to your `{ network: true }` routes. See
[Multisite](MULTISITE.md).

```json
"dashboardPanels": [
  { "id": "verify", "title": { "en": "Verify your workspace" }, "app": "verify", "placement": "top", "network": true }
]
```

The host loads your admin app's `index.html` with `routePath`
`<adminBase>/plugins/<your plugin id>/<app>` and `surface: "card"`. It draws
the card and its title, so show only the summary. Use `homeCard` from
`@justflows/admin-bridge`, so every plugin's card looks the same:

```ts
import { applySurface, createAdminBridge, homeCard, syncHostDesign } from "@justflows/admin-bridge";

const bridge = createAdminBridge();
bridge.onContext(async (context) => {
  applySurface(context.surface);
  syncHostDesign(context.theme);
  const today = await fetch("/api/acme/summary").then((res) => res.json());
  document.body.replaceChildren(
    homeCard({
      value: String(today.orders),
      note: "€214.50 today",
      series: today.last14Days,
      label: "Open Acme",
      onOpen: () => bridge.navigate(`${context.adminBase}/plugins/acme.shop`),
    }),
  );
});
bridge.autoResize();
bridge.ready();
```

Call `bridge.ready()` once your card can show something. Until then the card
says "Loading…"; when it has not been called within 15 seconds, the card says
it could not be loaded and offers **Try again**. Only your card is affected:
the rest of Home keeps working.

Home shows at most 8 plugin cards in all (small ones first), so it loads a
bounded number of frames however many plugins are active.

Older cores ignore `dashboardPanels`, so a plugin can declare cards without
raising its minimum core version.

### Setup steps

`setupSteps` adds up to three steps to "Finish setting up your site" on the
admin Home page, shown to administrators while your plugin is active. Each
step names the admin page that does it (`path`, relative like `adminMenu`
paths) and one of your own GET routes (`status`, relative like `ctx.http`
paths) that answers `{ "done": true }` once the step is finished:

```json
"setupSteps": [
  { "id": "payments", "label": { "en": "Connect payments", "nl": "Betalingen koppelen" }, "path": "settings/payments", "status": "setup/payments" }
]
```

The admin calls `status` with the administrator's session and the admin
language as `?locale=`; when Home is opened directly, the server asks it
before it sends the page, so keep it fast. Until it answers
`done: true`, or when it fails, the step stays open. When every step, core
and plugin, is done, the checklist goes away. Home shows at most 6 plugin
steps in all, so the number of status requests stays bounded. Needs `admin:extend`; older
cores ignore `setupSteps`.

### Sidebar badges

A menu item can show a badge on your plugin's sidebar row, such as "3 new".
Set `badge` to one of your own GET routes, relative like `ctx.http` paths:

```json
"adminMenu": [
  { "id": "orders", "label": "Orders", "path": "orders", "badge": "orders/new-count" }
]
```

```ts
ctx.http.get("orders/new-count", async (req) => {
  if (!req.session?.capabilities?.includes("shop:orders")) return { status: 403, body: {} };
  const count = await countNewOrders();
  const word = req.query.locale === "nl" ? "nieuw" : "new";
  return { body: { count, label: `${count} ${word}` } };
});
```

The admin calls the route with the signed-in user's session on each page
change, so your own checks decide what that user may count; answer 403 to
people who should see none. It adds the admin language as `?locale=` (such as
`nl` or `de`), so you can answer with a `label` in that language. The row shows `label` (at most 20 characters)
or else `count`, and nothing when `count` is 0. A plugin with its own sidebar
section shows the badge of the first page that declares one. Keep the route
fast: it runs on every page, and on a full page load the server asks it
before it sends the admin page, so the badge is there on first paint and a
slow route holds the page up. Older cores ignore `badge`.

### Sidebar visibility

A page a site needs only for a while, such as a verification form that is
done once approved, can list its sidebar row only while it matters. Set
`visibility` to one of your own GET routes, named like `badge`:

```json
"adminMenu": [
  { "id": "verify", "label": "Verification", "path": "verify", "visibility": "owner/menu" }
]
```

```ts
ctx.http.get("owner/menu", async () => ({ body: { visible: await stillToDo() } }));
```

The row stays out of the sidebar until the route answers `{ visible: true }`;
any other answer, an error, or a refused request leaves it out. The same goes
for the page's tab in the plugin's section, the command palette and the phone
menu. A plugin section whose rows are all hidden is left out too. The admin asks with the
signed-in user's session on each page change, with `?locale=` like a badge,
and on a full page load the server asks it first, like a badge.
The page itself stays reachable by its address, so it should still say
something sensible when opened. Older cores ignore `visibility` and always
list the row.

The same route decides a menu item with `contentType`, a plugin screen shown
as a tab in that content type's editor: the tab appears only once the route
answers `{ visible: true }`. A product tab that applies to some sites only
(a network plugin's, say) answers `{ visible: false }` everywhere else.

### Search actions

`adminActions` adds commands to admin search (⌘K / Ctrl+K), such as "Add a
product". Each action opens one of your own admin pages, so its `path` is
relative to `/admin/plugins/<your plugin id>` like `adminMenu` paths. Users who
cannot open that page do not see the action. Your plugin's pages are already
searchable; add actions only for things people do.

```json
"adminActions": [
  { "id": "add-product", "label": { "en": "Add a product", "nl": "Product toevoegen" }, "path": "products/new", "icon": "bag", "keywords": ["item", "sku"] }
]
```

`icon` is an admin line-icon name (`bag`, `calendar`, `forms`, `mail`, `users`
and more) or an emoji. At most 10 actions per plugin, with up to 8 `keywords`
each. Needs `admin:extend`.

## Ship your own stylesheet

Plugins own the CSS for the public components they render. Keep the source in
the plugin (for example `src/styles/plugin.css`), minify or copy it to
`dist/styles/plugin.css` during `pnpm build`, and append it through the async
`theme.css` filter during activation. Do not add plugin-specific rules to the
Default theme and do not inject a second `<link>` with `html.head`.

```ts
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import type { PluginContext } from "@justflows/sdk";

const MARKER = "/* acme.catalog */";
let stylesheet: string | undefined;

async function registerStyles(ctx: PluginContext): Promise<void> {
  stylesheet ??= (
    await readFile(fileURLToPath(new URL("./styles/catalog.css", import.meta.url)), "utf8")
  ).trim();

  ctx.hooks.filter("theme.css", (current) =>
    current.includes(MARKER) ? current : `${current}\n${MARKER}\n${stylesheet}\n`,
  );
}
```

Call `await registerStyles(ctx)` from `activate()`. The filter runs once per
cached `/theme.css` build, not once per page request, and may be async. Reading
and caching the file before registering the filter keeps the filter itself
cheap. The assembled cascade is:

1. Theme styles.
2. Customizer tokens and platform block-animation CSS.
3. Active plugin styles.
4. The site owner's Additional CSS.

Additional CSS therefore remains the final override. Prefer the theme's public
custom properties (`--color-*`, `--space-*`, `--radius-*`, and related tokens)
so plugin UI follows the active design. Use plugin-namespaced classes and a
unique marker to avoid collisions and duplicate insertion.

Deactivation automatically disposes the filter; cache revalidation rebuilds
`/theme.css` without the plugin stylesheet. A plugin may contribute at most
512 KiB of CSS. Plugin CSS is trusted extension code and is not passed through
the editor's Custom CSS sanitizer, so never concatenate site or request data
into it. The stylesheet must be present below `dist/` when packaging a
`.jfpkg`. See the working implementation in `plugins/hello-world` and the complete [`theme.css` hook contract](HOOKS.md#shipping-a-plugin-stylesheet).

Every plugin implements `deleteData`. The host calls it on Admin → Plugins → Manage plugins →
Delete, before deactivation. Drop tables with `ctx.databases.dropSchema()` and
JSON rows with `ctx.data.clear()`. Remove CMS types the plugin created with
`ctx.content.deleteType()` (`content:delete`).

- **Silent:** always clean up inside `deleteData` (Hello World has nothing to drop).
- **Operator choice:** add boolean `deleteDataOnUninstall` and/or
  `deleteContentOnUninstall` fields to `settingsSchema` (SDK constants
  `PLUGIN_DELETE_DATA_SETTING` and `PLUGIN_DELETE_CONTENT_SETTING`) and honour
  them with `pluginShouldDeleteData(ctx)` / `pluginShouldDeleteContent(ctx)`.
  Declare `contentTypes` on `justflows.json` so the
  host can delete those CMS types on uninstall even if the plugin hook fails.
  A choice the site never saved counts as the field's `default`, the value
  the settings screen shows: the host decides with it, and inside
  `deleteData` the setting reads as that default. A declared field without a
  `default` counts as off. Prefer `"default": false` for anything an operator
  cannot rebuild, such as orders or customer records. The host runs
  `deleteData` only when one of the two choices is on, or when the plugin
  declares neither.

## Admin pages

Declare `adminMenu` and request `admin:extend`. The sidebar reads
`GET /api/plugins/admin-menu` while the plugin is active — an installed-but-not-
yet-activated plugin (or a deactivated one) contributes nothing to the menu.
The same response carries your search actions (`adminActions`) and, for
administrators, your `settingsSchema` labels for settings search.

You can also append pages at activation time with the `admin.menu` filter
(same permission). That is the hook the host applies when it builds the sidebar:

```ts
ctx.hooks.filter("admin.menu", (items) => [
  ...items,
  { pluginId: ctx.pluginId, id: "reports", label: "Reports", path: "reports" },
]);
```

Paths that have no dedicated admin SPA page still open: if the plugin declares
an `adminApp` route for the path, the host frames the plugin's own screen (see
[Ship your own admin app](#ship-your-own-admin-app)); otherwise it renders a
generic plugin page for the menu item.

```json
{
  "permissions": ["admin:extend"],
  "adminMenu": [
    {
      "id": "reports",
      "label": "Reports",
      "path": "reports",
      "icon": "chart",
      "domain": "extensions"
    }
  ]
}
```

`domain` decides where the page appears: `content`, `commerce`, `appearance`,
`users`, `plugin`, `extensions` (default), `tools`, `security`, or `system`.
A group this host does not know falls back to `extensions`, so the manifest
still activates. In the admin:

| `domain` | Where the page shows |
| --- | --- |
| `extensions` | Its own row in the sidebar's **Plugins** group, above Manage plugins and Get plugins. |
| `plugin`, `commerce` | One sidebar row for your plugin in **Plugins**, named by `adminSection` (`plugin`) or by your first page (`commerce`). Your pages are the tab row above the page. |
| `content` | The page of the Content section it belongs to. |
| `appearance` | A tab of **Design**. |
| `system`, `users`, `security`, `tools` | A page on the **Settings** page, in General, People & roles, Security, or Backups & updates. |

Settings search finds every page by name, and ⌘K finds every page.

`plugin` gives your plugin its own sidebar section, above Extensions. Name it
with `adminSection` in the manifest; without it the section uses the plugin
`name`.

```json
"adminSection": {
  "label": "Acme",
  "labelKey": "menu.section",
  "icon": "logo.png"
}
```

`labelKey` is looked up in your `adminApp.locales` catalogs. `icon` is an
emoji, or a `.png`, `.svg`, or `.webp` file in your admin app folder, served
from `/ext/<your plugin id>/admin/<file>`.

**`path` is relative to your plugin's namespace `/admin/plugins/<your plugin
id>`.** Omit it (or `""`) for the namespace root; otherwise a lowercase leaf
like `"orders"` or `"orders/refunds"`. Never write a leading `/`, `admin`, your
plugin id, or a `.` — the host prepends `/admin/plugins/<id>/`, and an absolute
path is rejected at install. The id is dot-namespaced, so the resulting URL
always says whether a screen is core or plugin-owned. If the admin SPA has no
dedicated page for it, the host opens a generic plugin page for that menu item.
When your plugin has its own sidebar row (`plugin` or `commerce`), its pages
appear as the tab row above the page. Set `end: true` on the namespace-root
item so a nested page such as `orders` does not keep the parent tab selected.

The host loads `GET /ext/{pluginId}/setup` only on the plugin's `setupPath`.
Other `adminMenu` paths from that plugin get a landing page, not the wizard.
When more than one menu path could match the URL, the longest path wins.
Set `contentType` on a menu item to list that type on the page, one row per
translation group in the site's default language, 50 to a page with page
numbers and the total. Other languages are edited
on the content item. New entries open `/admin/content/new?type=…`; existing rows open
`/admin/content/{id}`. Give a second menu item the same `contentType`,
`listed: false`, and an `adminApp` route on that path, and the content editor
embeds that admin app while the row is open. The host passes `contentId` and
`translationGroupId` on the admin bridge and posts `save` when the editor
saves. The embedded app shows in its own tab in the entry sidebar beside the block
canvas (for example **Product** next to **Settings**), and the bridge context
carries `surface: "sidebar"`. There, show every section as a collapsible row
like the admin's own settings: call `applySurface(ctx.surface)` and
`syncHostDesign(ctx.theme)` from `@justflows/admin-bridge`, build each section
with `accordionSection({ title, open, onToggle })` (keep open state across
re-renders with `createAccordionMemory()`), and publish them with
`reportSections(sections, { inline: true })` so the host shows no tabs. An app
that publishes sections without `inline` gets them as tabs and a `section`
message when the operator picks one. Without sections, the tab uses the menu
label. The plugin reads and writes its own HTTP routes. Creating a content row
fires `content.created`. A plugin that needs a blank translation (empty title,
excerpt, and fields, shared commerce data) filters `content.translationSeed`.
A plugin that wants the page builder for its type filters `content.editor` and
appends the type slug on `content.patternTypes`. Merge-tag previews in the
builder come from `content.mergeTags`, which the editor loads at
`GET /api/content/{id}/merge-tags`.

### Revalidate after a config write

A plugin that persists its settings through its **own** `ctx.http` route (a
bespoke admin screen calling `PUT /ext/<id>/config`, say) bypasses the cache
revalidation that `PUT /api/plugins/<id>/settings` runs. If that config changes
what public pages render — anything injected via `html.head` / `analytics.head`
/ `content.render`, or a block's stored props — return `revalidate: true` from
the mutating handler:

```ts
ctx.http.put(`/ext/${ctx.pluginId}/config`, async (req) => {
  const next = await saveConfig(ctx, req.body);
  return { status: 200, body: next, revalidate: true };
});
```

The host then drops the page/site caches and, when static-export auto-rebuild
is on, regenerates the export — the same effect as a core settings change.
Ignored on `GET` and on a 4xx/5xx response. Leave it off for high-frequency
public routes (a form submission, a beacon) — it is for operator config writes.

A setting that `{ network: true }` hooks inject on every site (see
[Hooks](HOOKS.md#network-handlers)) needs every site's cache dropped. Return
`revalidate: "network"` from the main site's save route. It needs the
`platform:network` permission and a request on the main site; otherwise it
acts as `revalidate: true`.

A **public read** the runtime `fetch()`es from a statically-exported page runs
cross-origin when the export is served from its own host. Return `cors: true`
and the host adds `Access-Control-Allow-Origin` — but only for a vouched-for
origin (`APP_URL`, `STATIC_EXPORT_BASE_URL`, `STATIC_EXPORT_ALLOWED_ORIGINS`, or
`localhost` off production); plugins cannot set `Access-Control-*` themselves. A
plain `<img>` or `navigator.sendBeacon` GET is not CORS-checked and needs
nothing.

A beacon another site fires at yours is a simple cross-origin request, so CORS
does not stop it. `req.trustedOrigin` is `true` when the `Origin` header is this
site or one of those vouched-for origins, `false` for any other origin, and
absent when the request carried no `Origin`. Drop the call when it is `false`.

`req.clientIp` (SDK 1.12.0) is the visitor's address as the host resolved it:
the connecting address, the one a trusted proxy reported (`TRUST_PROXY`), or
the shopper address a frontend client sent. Key per-visitor limits and
de-duplication on it, never on `x-forwarded-for` from `req.headers`, which any
client can set. It is absent on older hosts and when the host could not tell.

### Ask for the password again (SDK 1.13.0)

A signed-in session is not enough for some changes, such as where money is paid
out. Ask for the password first. Your plugin never gets it: the page sends it to
Justflows and passes on the proof.

```js
const headers = { "content-type": "application/json", "x-csrf-token": csrf };
const answer = await fetch("/api/auth/password/confirm", { method: "POST", headers, body: JSON.stringify({ password }) });
if (!answer.ok) throw new Error("Password is incorrect");
const { confirmation } = await answer.json();
await fetch("/api/acme/payout-account", {
  method: "POST",
  headers: { ...headers, "x-justflows-password-confirmation": confirmation },
  body: JSON.stringify(change),
});
```

```ts
ctx.http.post("payout-account", async (req) => {
  if (!req.passwordConfirmed) return { status: 403, body: { error: "Confirm your password." } };
  // ...
});
```

Check it in the route, not only on the page. A proof works for five minutes, in
the same session, and ends when the password changes. Your route never sees the
header. `passwordConfirmed` is absent for API keys, AI agents, calls from
another plugin and older hosts: treat absent as not confirmed. A wrong password
answers 403 with `code: "password_incorrect"`, and ten attempts in fifteen
minutes answer 429. Someone who signs in without a password, for example with
single sign-on, first sets one with **Forgot password**.

### Emails to a headless frontend's shoppers (SDK 1.12.0)

When a frontend client (an API key a headless frontend's server uses, see
[Headless frontends](AUTH.md#headless-frontends-frontend-clients)) makes the
request, `req.frontend.accountUrl` is that frontend's account page. Emails sent
during the request already link there. An email sent later, from a job, does
not: store the address with the record (a price alert, a reminder) and link to
it when the job sends the email. `req.frontend` is absent for other requests and
on older hosts.

### Keep a page out of the static export

A page that differs per visitor (a cart, a checkout, an account page) or must
always show live data should not be frozen into a static export. List it with
the `staticExport.exclude` filter:

```ts
ctx.hooks.filter("staticExport.exclude", (exclusions) => [
  ...exclusions,
  { path: "/shop/checkout" }, // this page and everything below it
  { path: "/account", match: "exact" }, // only this page
]);
```

The exporter never crawls an excluded path, even when a page links to it. It
removes copies from earlier runs, and the generated `.htaccess` / `_nginx.conf`
route the path to the app. With `STATIC_EXPORT_ORIGIN_URL` set, links to it
point at that origin. Paths are literal, so add each locale's copy
(`/nl-NL/shop/checkout`) from `ctx.i18n.locales()`. See
[STATIC-EXPORT.md](STATIC-EXPORT.md#pages-a-plugin-keeps-live) for the path
rules.

### Host policy on a route

Plugin routes are not under `/api`, so the host CSRF middleware does not see
them. The dispatcher requires a session CSRF token on every non-GET route
unless that route opts out. A route is not rate-limited unless it asks. Pass
the policy as the third argument of `ctx.http.get` / `post` / `put` / `patch`
/ `delete`:

```ts
ctx.http.post("payments/hooks/:gateway/:token", handler, {
  csrf: false,
  rawBody: true,
  rateLimit: { limit: 60, windowMs: 60_000, key: "payment-hook" },
});
```

- `csrf: false` skips the session token. Use it only when the handler
  authenticates the call another way (a signed webhook, a public form with
  its own check). GET never requires CSRF.
- `rateLimit` is a per-IP ceiling the host enforces before the handler runs.
  `limit` is 1–10_000 requests per `windowMs` (1_000–3_600_000). `key` shares
  one counter across several routes of this plugin. Deactivating the plugin
  drops the ceiling with the route.
- `rawBody: true` puts the exact request bytes on `req.rawBody` for a
  signature check. The host does not forward those bytes to any other route.
- `publicApi: true` puts a read-only GET route behind the site's
  [public content API](PUBLIC-API.md#plugin-routes) policy: off, public, or
  restricted to read tokens, with the same 404, CORS headers and per-token
  limit as `/api/v1`. A request admitted by a read token reaches the handler
  with `req.session` null. Not with `network` or `mcp`; older hosts ignore it.

The host does not special-case a plugin's URLs. A plugin that needs a public
mutation, a ceiling, or the raw body declares it here.

### Network routes and pages (SDK 1.5.0)

A platform plugin with the `platform:network` permission can serve one route
or admin page on every site, for example an owner-facing form:

```ts
ctx.http.get("verify", handler, { network: true });
```

```jsonc
"adminMenu": [
  { "id": "verify", "label": "Verify", "path": "verify", "network": true },
  { "id": "queue", "label": "Verification", "path": "queue", "domain": "platform" }
]
```

- A network route answers on every site while the plugin is active on the
  main site. The handler runs with the **main site's** storage
  (`ctx.databases`, `ctx.data`, `ctx.settings`, `ctx.secrets`, `ctx.files`).
  `req.site` gives `{ siteId, tenantId, rootSite }` of the site the request
  came in on, and `req.session` is the person signed in there. A network
  route cannot also be an `mcp` tool.
- A `network: true` menu item is listed in every site's admin and its
  `adminApp` route is served there. The plugin's other routes and pages stay
  on the main site.
- `domain: "platform"` lists the item in the main site's Platform group for
  platform operators only. It is the menu, not a guard: check
  `req.session?.platformOperator === true` in the route.

### Calling a plugin on another site (SDK 1.12.0)

`ctx.plugins.call(pluginId, { method, path, siteId })` runs another plugin's
route inside the site `siteId`, for a plugin with `platform:tenancy`. A site
of the caller's own workspace is always allowed. From the main site, an
active site of **any** workspace is allowed too, unless an AI agent, API key
or connected app is behind the work; each such call writes
`plugin.cross_workspace_call` to the main site's audit log. The called route
sees the header `x-jf-plugin-caller` (set only on in-process calls; the host
strips it from HTTP requests) and still decides who may read what. See
[Multisite](MULTISITE.md) for the full rules.

When the target site needs its own database and that database is not ready
or cannot be opened, the call answers `503` with code `site_unavailable`, and
`ctx.databases.forSite(siteId)` throws: the work never runs on the caller's
database or the installation database instead. Treat it as a temporary
failure and retry later.

```ts
const response = await ctx.plugins?.call("justflows.shop", {
  method: "GET",
  path: "feed/products",
  siteId: merchantSiteId,
});
```

**Your own route on the main site.** With `mainSite: true` and the caller's
own plugin id, the host runs that route as the installation's main site, from
any site. The handler receives `req.site` (`siteId`, `tenantId`, `rootSite`):
the calling site as the host knows it, so the main site can act for that
workspace only. It needs `platform:tenancy`, cannot be combined with
`siteId`, and is refused when an AI agent, API key or connected app is behind
the work. Check `x-jf-plugin-caller` in the route, so a browser request to the
same path is turned away. Without `mainSite`, a plugin calling itself is
refused.

```ts
/** On a workspace site: ask the main site, which reads req.site. */
const status = await ctx.plugins?.call("acme.billing", { method: "GET", path: "workspace/status", mainSite: true });
```

### Workspace holds and the audit log (SDK 1.5.0)

`ctx.holds` keeps a plugin off in a workspace until it is lifted. It needs
`platform:tenancy`, runs only on the main site, and is refused for agents and
API keys. See [Multisite](MULTISITE.md#workspace-plugin-holds) for what a hold
does.

```ts
import { EVERY_WORKSPACE } from "@justflows/sdk";

await ctx.holds?.set({
  tenantId: EVERY_WORKSPACE,
  pluginId: "justflows.store",
  reason: "Verify your account to use Shop.",
  actionPath: "/admin/plugins/acme.verify/start",
});
await ctx.holds?.set({ tenantId: workspaceId, pluginId: "justflows.store", effect: "release" });
await ctx.holds?.set({ tenantId: workspaceId, pluginId: "justflows.store", startsAt: inFourteenDays });
await ctx.holds?.clear(workspaceId, "justflows.store");
const rows = await ctx.holds?.list({ pluginId: "justflows.store" });
const using = await ctx.holds?.workspacesUsing("justflows.store");
const usedHere = await ctx.holds?.usedInWorkspace?.(workspaceId, "justflows.store");
```

`workspacesUsing` opens every site of the installation, so keep it for jobs.
`usedInWorkspace` (SDK 1.6.0) reads only one workspace's sites and is cheap
enough for a route that runs on every page, such as a menu item's
`visibility`.

- A workspace's own row (`hold` or `release`) wins over the `EVERY_WORKSPACE`
  row. A release needs one workspace.
- `startsAt` in the future delays the hold, for a grace period.
- `actionPath` must be a path on the same site. The host sends people there
  when they try to use the held plugin.
- The main site's workspace is never held.

#### Feature holds (SDK 1.12.0)

`ctx.holds.setFeature` holds a website feature off for every site of a
workspace, sites created later included. Use it when a plugin's policy needs a
feature gone whatever the workspace's plan allows, such as the public website
of a workspace that sells through a marketplace instead:

```ts
await ctx.holds?.setFeature?.({ tenantId: workspaceId, feature: "feature.publicTheme", reason: "Sells through the marketplace." });
await ctx.holds?.clearFeature?.(workspaceId, "feature.publicTheme");
const mine = await ctx.holds?.featureHolds?.({ tenantId: workspaceId });
```

- `feature` is a `feature.*` switch listed by `ctx.quotas.meters()` (with its
  label, so a plugin can offer the switches as a setting) or a content type's
  switch, `feature.contentType.<slug>` (`feature.pages` and `feature.posts`
  for Pages and Posts). Anything else is refused.
- A held feature is off everywhere a switched-off one is: the menu, the admin
  and management APIs, MCP and, for `feature.publicTheme`, the public website.
- A hold never changes the limits a plan stored. Lifting it gives the plan's
  value back. Each plugin's hold is its own: lifting yours leaves another
  plugin's hold on the same feature in place.
- The main site's workspace is never held, and holds need multisite. Operators
  see them under Platform → Workspaces with the plugin that set each.

#### Activating plugins in a workspace (SDK 1.12.0)

`ctx.holds.activateIn` activates another plugin on every active site of a
workspace where it is not active yet, as the workspace's administrator would.
Use it when every workspace your plugin manages needs a plugin, such as a
marketplace giving each merchant workspace its shop:

```ts
const offered = await ctx.holds?.availablePlugins?.();
const run = await ctx.holds?.activateIn?.({ tenantId: workspaceId, pluginId: "acme.store", exceptSiteIds: done });
/** run.activated, run.alreadyActive: site ids; run.refused: [{ siteId, reason }] */
```

- Only a plugin from `availablePlugins()`: installed on the main site with
  **Allow on other sites** on. Never your own plugin.
- Each site goes through the same checks as an administrator's activation, run
  as that site: the site's plugin quota, the plugin's own switch, workspace
  holds and requirements. A site that refuses is reported in `refused`, never
  thrown.
- `exceptSiteIds` (at most 500) leaves sites alone, such as ones where a
  workspace administrator already turned the plugin off once. The host does
  not remember anything for you.
- Sites created later are not covered: call it again, such as from an hourly
  job. At most 200 sites of one workspace per call.
- The main site's workspace is refused. Each activation is in that site's
  audit log (`plugin.activated`, "activated by plugin <id>"), and the call in
  the main site's (`plugin.hold_changed`).

`ctx.audit.log` writes a `plugin.event` row to the host audit log. It never
throws into the plugin:

```ts
await ctx.audit?.log({ event: "case.approved", target: caseId, actorId: req.session?.userId, outcome: "success" });
```

`event` is lowercase dotted (`case.approved`), and `actorId` must be a user id
or is dropped. The row records the plugin as the actor role.

## First-run setup

A plugin that needs configuration before it is usable (database topology,
credentials, store identity) can declare `setupPath` — relative to the plugin
namespace like `adminMenu` paths. `""` is the namespace root; omit `setupPath`
entirely for "no setup wizard".

```json
{
  "permissions": ["admin:extend"],
  "setupPath": ""
}
```

Activating the plugin returns that path so Admin → Plugins → Manage plugins can open it. The
generic plugin host then loads `GET /ext/{pluginId}/setup` **on that path
only**. If the JSON body is
`{ "kind": "setup", ... }`, the host renders a step guide from that payload
instead of the empty placeholder. Mutations go to `POST /ext/{pluginId}/setup`
with `{ "action": "next" | "back" | "probe" | "complete", "values": { ... } }`.
When `complete` is true, the host shows the plugin overview on `setupPath`;
plugin options stay on `/admin/plugins/{id}/settings`. Topology stays a
migration, not a later toggle.

Store passwords with `ctx.secrets` (encrypted, never returned on GET — use
`has()`). Probe the current Justflows database with `ctx.databases.probeShared()`,
or a separate database with `ctx.databases.probe(...)`. Remote hosts require
`network:outbound`. Create plugin-owned tables with `ctx.databases.ensureSchema()`;
names are prefixed with the plugin slug (`acme.forms` → `forms_entries`) so
an extension cannot create core tables. Drop them from `deleteData()` with
`ctx.databases.dropSchema()`. On a site other than the main site that call
deletes only that site's rows. `ctx.databases.clear()` does the same on
purpose. Changing topology after setup is a
migration, not a later settings toggle.

A plugin's own database keeps its data apart from the core data. On a
multisite installation the main site chooses it once, by passing `target` to
`ensureSchema()`, and it then holds the plugin's rows of **every** site, also
of workspaces with their own database. Each row keeps its `site_id`, and a site
still reads and writes only its own rows. There is never a database per site
for a plugin unless a site passes a `target` of its own. Two limits protect
existing data:

- Sites that already have rows for the plugin in the installation or workspace
  databases keep them there, and `ensureSchema()` keeps those tables up to
  date. This is decided again on each activation, so the rule applies once
  those rows are gone.
- `ensureSchema()` answers `ok: false` when the main site names another
  database (or none) while other sites have rows in the current one. Move the
  rows first.

A site backup carries that site's rows from the plugin's database. Deleting
the plugin on the main site drops the tables there only when no other site has
rows in them, or when the operator chose to delete the other sites' data too.

Connections to a plugin's own database are pooled: at most 10 per database in
each server process (`PLUGIN_DATABASE_POOL_MAX`, 1 to 100). Calls beyond that
wait for a free connection. A pool nobody used for 5 minutes is closed.

Call `ensureSchema()` again on every activation. For tables that already
exist it adds the declared columns and indexes they lack, so a new column in
your declaration reaches existing installations; the result lists them in
`columnsAdded` (`forms_entries.source`) and `indexesAdded`. An added column is
nullable and has no `UNIQUE` constraint, because existing rows have no value
for it: handle `NULL` for older rows and declare a unique index instead. The
host never changes a column's type and never drops columns or indexes. A
unique index that existing rows violate fails the call (`ok: false`) instead
of being skipped. Backfills and other data changes are the plugin's own
ordered migrations. A common approach records each one in a plugin table and
uses a unique row as its lock.

Set `"requires": ["justflows.acme"]` when this plugin cannot stand alone. Install is refused until each listed plugin is already installed on this site. Activation is refused until each one is active. The other way round, a required plugin cannot be deactivated while an active plugin on the same site requires it, nor deleted while an active plugin on any site does: the admin and the management API answer 409 and name the plugins to deactivate first. A plugin cannot list itself.

A plugin that only works better with another one does not list it: it calls the other plugin with `ctx.plugins.call`, which answers 404 while that plugin is not active on the site, and treats that as the feature being off. Routes meant only for another plugin check the caller in the `x-jf-plugin-caller` header, which the host sets on plugin calls and strips from browser requests.

Set `"allowMultisite": true` in `justflows.json` when every row is stored with
`site_id` and another site can run the plugin without touching anyone else's
data. The plugin is still installed on the main site. That site turns on
**Allow on other sites** for each plugin. Another site can then activate or
deactivate it. It is not turned on there until that site does so. It shows the
version the main site installed, including after an update. It cannot
upload the package or remove the plugin.

`site_settings` is only for the site (title, timezone, mail, and other core
options). Plugin key-value rows go in `plugin_data`. Activation is
`plugins.status`. Domain records (a store, a catalog sidecar) go in the
plugin's own tables. Use `ctx.databases.upsert()` / `findOne()` / `find()` /
`delete()` for those tables, and `ctx.settings` only for small plugin keys such
as setup progress. `find()` is site-scoped and capped; `delete()` requires a
column match so a plugin cannot empty a table in one call. A `null` filter
value matches `IS NULL`, and an invalid column name is an error rather than
being ignored.

For work that must not race or half-finish (stock, orders, balances), use the
row primitives and `transaction()`. They run on PostgreSQL, MySQL, and MariaDB,
on the shared database or the plugin's separate one:

- `insert()` returns `false` instead of writing when a unique key already holds
  the value. Use it to claim an idempotency key or a provider event once.
- `update(table, where, values)` returns the number of matched rows, so a status
  in `where` works as compare-and-set.
- `increment(table, where, deltas, { min, set })` adds integer deltas in one
  statement and skips a row that would fall below `min`.
- `find()` / `findOne()` accept `orderBy` and `lock` (`SELECT … FOR UPDATE`).

```ts
await ctx.databases.transaction(async (tx) => {
  await tx.findOne("inventory", { id }, { lock: true });
  const moved = await tx.increment("inventory", { id }, { available: -qty }, { min: { available: 0 } });
  if (moved !== 1) throw new Error("Not enough stock");
  await tx.insert("stock_movements", { id: newId(), inventory_id: id, delta: -qty });
});
```

The transaction commits when the callback resolves and rolls back when it
throws. Any `ctx.databases` row call made while it runs joins it, including a
nested `transaction()`. A deadlock is retried up to three times, so keep
network calls and other side effects out of the callback.

`find()` reads at most 500 rows. To read a date range, or more rows than
that, add `range` and page with `after`: pass the `orderBy` values of the last
row you got, and every page starts after it. Order by a unique column last
(`id`) so no row is skipped or read twice.

```ts
let after;
for (;;) {
  const page = await ctx.databases.find("orders", {}, {
    range: { created_at: { gte: "2026-10-01 00:00:00", lt: "2026-11-01 00:00:00" } },
    orderBy: [{ column: "created_at" }, { column: "id" }],
    limit: 500,
    ...(after ? { after } : {}),
  });
  handle(page);
  if (page.length < 500) break;
  const last = page[page.length - 1];
  after = { created_at: last.created_at, id: last.id };
}
```

A range bound or an `after` value cannot be `null`, and `after` needs
`orderBy`. Older hosts ignore both options, so check rows yourself when your
plugin may run on one.

### Numbered pages, totals and search (SDK 1.11.0)

An admin list with page numbers needs the total and a way to open page 7.
`ctx.databases.count(table, where, { range, contains, in })` returns how many
rows match, and `offset` on `find` skips to a page (at most 100,000 rows in;
it needs `orderBy`). `contains` searches text columns: every word of `text`
must appear in one of the `columns`, ignoring case and anywhere in the
value. Show the result with the admin's pagination control (see
[Look like the admin](#look-like-the-admin)).

```ts
const size = 50;
const where = { archived: 0 };
const contains = { columns: ["search_text"], text: query };
const total = await ctx.databases.count?.("contacts", where, { contains }) ?? 0;
const rows = await ctx.databases.find("contacts", where, {
  contains,
  orderBy: [{ column: "sort_name" }, { column: "id" }],
  limit: size,
  offset: (page - 1) * size,
});
```

`count` is optional, because older hosts do not have it. Keep `after` for
jobs that walk a whole table: a deep `offset` makes the database read and
skip every row before the page.

To read the rows that belong to a page (its lines, payments, addresses) in one
statement instead of one per row, pass `in`: each column matches any value in
its list.

```ts
const ids = rows.map((row) => String(row.id));
const lines = await ctx.databases.find("order_lines", {}, {
  in: { order_id: ids },
  orderBy: [{ column: "id" }],
  limit: 500,
});
```

`in` takes up to 4 columns with up to 500 values each; an empty list matches
no rows, and `null` is not allowed (match it in `where`). `count` takes `in`
too. Older hosts ignore `in` and return every row the rest of the query
matches, so only rely on it when `ctx.databases.count` exists and fall back to
one `find` per value otherwise.

## Outbound requests

`ctx.outbound.fetch(url, request?)` (permission `network:outbound`) reaches
addresses on the public internet over ports 80 and 443. The host checks the
URL and every redirect hop, pins DNS to the checked address, and refuses
private, loopback and link-local addresses, so a plugin cannot be used to reach
the server's own network. A redirect from https to http is refused, and a
redirect to another origin keeps only `accept`, `accept-encoding`,
`accept-language`, `cache-control`, `if-modified-since`, `if-none-match` and
`user-agent`: authorization, cookies and any other header stay with the origin
they were sent to. Failures come back as values (`blocked`,
`too_large`, `timeout`, `failed`) instead of thrown errors. A response body is
read up to `maxBytes`: 1 MB unless the plugin asks for more, at most 40 MB
(SDK 1.12.0; 10 MB before), and a request times out after `timeoutMs`, at most
30 seconds.

### Private servers the operator allows

A plugin that talks to a server of its own, such as a search engine on the same
machine or private network, cannot reach it through that guard. The
installation's operator can allow one plugin to reach one exact origin with
`PLUGIN_PRIVATE_ENDPOINTS`:

```sh
PLUGIN_PRIVATE_ENDPOINTS=acme.catalog=http://127.0.0.1:8108,acme.search=https://10.0.0.5:9200
```

- Each entry is a plugin id and an origin: scheme, host and port. Only that
  plugin reaches only that origin, on any path, with any method.
- The host does not follow redirects from an allowed origin; the plugin gets
  the 3xx answer as it is.
- The timeout and size limit still apply.
- It lives in the environment, so neither a plugin nor a site administrator can
  change it. Malformed entries are ignored.

## Background jobs

With the `jobs:register` permission, `ctx.jobs.register()` runs a handler on a
five-part cron schedule (minute precision), and `ctx.jobs.enqueue()` runs a
registered job once, optionally after `delayMs`.

```ts
ctx.jobs.register({
  name: "reconcile",
  schedule: "*/5 * * * *",
  perSite: true,
  handler: async () => {
    await repairOpenWork(ctx);
    return { success: true };
  },
});
```

A plugin module is activated once per process, not once per site, so a job
without `perSite` runs once with no site context. With `perSite: true` the
host runs the handler once for each site where the plugin is active, inside
that site's context: `ctx.databases`, `ctx.settings`, `ctx.secrets`, and
`ctx.content` act on that site, on its own database when it has one. One
site's failure does not stop the others; `handler` receives the site in
`siteId`.

Cron runs are planned in every process that runs jobs and simply run again
on their next slot after a restart. Each slot is claimed in the control
database first, so it runs on one process only; a `web` process
(`JF_PROCESS_ROLE`) runs no jobs at all (see
[Background jobs](BACKGROUND-JOBS.md)). Enqueued runs are durable: `enqueue()` stores the
run in the control database's `job_queue` table (migration `0048_job_queue`)
and resolves once it is stored, so it survives a restart. Each call is its
own run with its own `payload` (JSON, up to 1 MB). Every process that runs jobs polls
for due runs of the jobs it has registered, claims one with a conditional
update, and holds a 5-minute lease that a heartbeat extends while the handler
runs; when a process dies, its run is queued again after the lease ends and
that counts as an attempt. A handler that throws or returns
`success: false` is retried after 1, 5, 25 and then every 60 minutes until
`maxAttempts` (default 3), then stays failed. Administrators on the main site
see waiting, running, and failed runs (never payloads) under Diagnostics →
Job queue and can retry a failed one. Done runs are deleted after 7 days,
failed ones after 30.

A `perSite` job enqueued while handling a site's request or job runs only for
that site; enqueued outside any site, it runs for every site as before. A run
can happen more than once (a retry, or a lease lost during a long pause), so
make handlers safe to repeat and keep the work state in your tables. Before
the migration has run, `enqueue()` falls back to the in-memory scheduler,
which loses runs on restart.

## Private files

With the `files:private` permission, `ctx.files` keeps files for the current
site that are never public, such as products sold as downloads. Keys are
relative paths (`downloads/<productId>/manual.pdf`); every file lives in the
site's and the plugin's own folder.

```ts
await ctx.files.put(`downloads/${productId}/manual.pdf`, buffer, { contentType: "application/pdf" });
const info = await ctx.files.get(`downloads/${productId}/manual.pdf`); // size, type, sha256, or null
await ctx.files.delete(`downloads/${productId}/manual.pdf`);
const all = await ctx.files.list("downloads/");
```

To send a file, answer a route with `file` after your own checks. The host
streams it from storage, honours `Range` (resumable downloads), and never
reveals where it is stored. A route can only send its own plugin's files on
the current site.

```ts
ctx.http.get("downloads/:token", async (req) => {
  const grant = await findGrant(req.params.token);
  if (!grant) return { status: 404, body: { error: "Not found" } };
  return { file: { key: grant.fileKey, filename: grant.name } };
});
```

To accept an upload, register the route with `binaryBody`: the request body
arrives as a `Buffer` (up to `maxBytes`, at most 1 GiB) instead of JSON, with
CSRF and rate limits as usual.

```ts
ctx.http.post("products/:id/files", async (req) => {
  const data = req.body as Buffer;
  await ctx.files.put(`downloads/${req.params.id}/${newId()}`, data, { contentType: req.headers["content-type"] });
  return { body: { ok: true } };
}, { binaryBody: { maxBytes: 512 * 1024 * 1024 } });
```

`put` checks the site's `files.count` and `files.bytes` limits and throws a
409 quota error when a file would pass them. Where the bytes go is the
operator's choice (Settings → Storage): the site's own S3-compatible
connection when its plan has `feature.ownStorage`, otherwise the root site's,
then the installation's `STORAGE_DRIVER=s3` bucket under `.private/` (unless
`STORAGE_S3_PUBLIC_URL` makes it public), then `PRIVATE_STORAGE_PATH` on the
server's disk. When the storage changes, a background job copies existing
files; until then they are read from where they were. `ctx.files` is optional
on the SDK type: older hosts do not have it.

## Content types and pages

A plugin that needs CMS types or pages can create them from `activate()` with
`ctx.content`. When the type+slug already exists, `ensurePage` updates title
and excerpt. Pass `aliases` to rename a previous slug, and `create: false` to
repair without inserting a new page.

```ts
await ctx.content.ensureType({
  slug: "product",
  label: "Product",
  description: "Product detail pages",
});
await ctx.content.ensurePage({
  type: "shop",
  title: "Cart",
  slug: "cart",
  status: "published",
});
```

A page a visitor only reaches through a form or a link in email (a "request
sent" or "manage your booking" screen) should not show up in search results.
Pass `indexing: "noindex"`: the page gets a robots `noindex` tag and stays out
of the sitemap. The choice is stored on insert, and on an existing page whose
owner has not picked Index or Don't index under **Advanced**, so a site that
already had the page gets it too and an owner's own choice wins.

`ensureType` and `ensurePage` require `content:create`. Publishing a page
(`status: "published"`, the default is `draft`) also requires `content:publish`.
Built-in slugs `post` and `page` cannot be recreated.

`deleteType` requires `content:delete`. It removes every CMS entry of that type
(all locales) and then the type. Built-in slugs cannot be deleted. Offer a `deleteContentOnUninstall` setting so
an operator decides whether uninstall also clears those entries.

`getPublished({ type, slug, locale })` returns one published entry with its
blocks, or `null` when none is published (or it is scheduled or expired). Look
it up by the default-locale slug; with `locale`, the published translation in
that language is returned when there is one. It requires `content:read`, and
older hosts do not have it, so call it as `ctx.content.getPublished?.(…)`. A plugin can use it to render each of its
entries in a shared layout kept on one page:

```ts
const page = await ctx.content.getPublished?.({ type: "shop", slug: "product", locale: context.locale });
const blocks = page?.blocks ?? [];
```

`listTypes()` returns the site's content types as `{ slug, label, pluralLabel, labels }`,
for headings such as one section per type. `labels` holds the names per site
language the owner set (`{ en: { label, pluralLabel } }`); a language without
one uses `label` and `pluralLabel`. It requires `content:read`, and older
hosts do not have it, so call it as `ctx.content.listTypes?.()` and fall back to
the slug.

`deleteCreatedBy(userId)` also requires `content:delete`. It permanently
deletes content that user authored, media they uploaded, and comments they
wrote, and it drops their unpublished working revisions on other entries. It
does not delete the user. It refuses when that user is an administrator, and
it does not remove anyone else's rows.

Admin → Plugins → Manage plugins → Settings reads `settingsSchema` from the loaded module, then
`justflows.json`, then the stored row. `plugin.settings.schema` can drop fields
or fill `select` options for the current site, and `plugin.settings` /
`plugin.settings.write` overlay values on the plugin runtime. Saving returns the same schema and values
as loading, so the form does not go blank after Save.

Admin search finds each field by its `label` and `description`, as
"Plugins › <your plugin name>", and opens your Settings page with that field
focused. Write labels the way site owners would search for them ("Product
reviews", not "enableReviews"). Only administrators get the labels, the role
that may open the page, and no values or defaults are sent.

Field `type` is `string`, `text`, `number`, `boolean`, or `select`. A `select`
lists `options` (`{ value, label }`) and/or names an `optionsSource` the host
fills in from the same lists core uses, so a plugin never ships its own copy:

| `optionsSource` | Choices | Stored value |
| --------------- | ------- | ------------ |
| `timezones` | Every IANA time zone, as Settings → General | `Europe/Amsterdam` |
| `countries` | Every ISO 3166-1 country, named in the site's language | `NL` |

Fixed `options` come first, which suits a blank "use the site's setting"
choice. Saving refuses a value that is not one of the choices.

```json
"timeZone": {
  "type": "select",
  "label": "Store time zone",
  "default": "",
  "options": [{ "value": "", "label": "Same as the site" }],
  "optionsSource": "timezones"
}
```

Plugin code reads the same data through `ctx.i18n`: `timeZone()` returns the
site's time zone (`UTC` when unset) and `countries(locale?)` the country list
with names, both for the site of the current request.

### Linking the privacy policy

A site owner marks one page as the privacy policy: open the page and choose
**Use as privacy policy page** under Publishing, next to **Set as home page**.
`ctx.i18n.privacyPolicy(locale?)` returns `{ url, path, title, locale }` for
that page in the visitor's language (its published translation, or the
published original), or `null` when no page is marked or it is not public.
Link it next to a consent checkbox instead of asking for the address in your
own settings, so every plugin on the site points to the same page. It is
optional on the SDK type: hosts before SDK 1.4.0 do not have it.

```ts
const policy = await ctx.i18n.privacyPolicy?.(locale);
const label = policy
  ? `I agree to the <a href="${escapeHtml(policy.url)}">${escapeHtml(policy.title)}</a>`
  : "I agree to the privacy policy";
```

### Pages built from plugin data (SDK 1.12.0)

A product, profile or listing page often has no content row behind it: the
plugin builds it from its own records. Register a route at a site-root path
(start it with `/`) and answer with `page`. The host renders the blocks through
the active theme, inside the site header, footer and widgets, at the URL the
visitor asked for.

```ts
ctx.http.get("/p/:slug/:id", async (req) => {
  const product = await findProduct(req.params.id);
  if (!product) {
    return { page: { title: "Product not found", status: 404, blocks: [notFoundBlock()] } };
  }
  return {
    page: {
      title: product.title,
      description: product.summary,
      template: "acme-product",
      canonicalPath: `/p/${product.slug}/${product.id}`,
      blocks: [{ id: "body", type: "core.html", version: 1, props: { html: productHtml(product) } }],
    },
  };
});
```

- **Blocks** are sanitized like stored content, so `core.html` markup loses
  scripts and unsafe attributes. Any registered block type works, including your
  own. The host keeps the first 500 top-level blocks.
- **Template:** the host renders through the theme's `page-<template>` template
  when it has one (`templates/page-acme-product.json`), else the theme's `page`
  template. Prefix the name with your plugin's name so it cannot match a real
  page slug.
- **Status:** `200` (default), `404` or `410`. A 404 or 410 page, and a page with
  `noindex: true`, is marked noindex.
- **Caching:** the response is never stored in the page cache, so it always
  shows live data.
- **Sitemap:** the host does not know these URLs. Add them with the
  `seo.sitemapPaths` filter if they should be indexed.
- **Languages:** on a site with more than one language, a GET route also
  answers under each active language's prefix: `/nl-NL/p/...` reaches the route
  registered at `/p/...`. `req.path` keeps the prefix and `req.locale` is that
  language, so build your links with the same prefix. Routes under `/api/` and
  `/ext/` never get a prefix.
- `redirect` and `renderPage` win when either is set.

### Sending a visitor to another website (SDK 1.12.0)

`redirect` only goes to a path on the same site. A route that sends a visitor
on to another website, such as a price comparison's "Go to shop" link that is
counted first, answers with `externalRedirect`:

```ts
ctx.http.get("/out/:id", async (req) => {
  const offer = await findOffer(req.params.id);
  if (!offer) return { status: 404, body: { error: "not_found" } };
  await countClick(offer);
  return { externalRedirect: offer.url };
});
```

- The host accepts an absolute `https:` URL (`http:` only for `localhost`,
  `*.localhost` and loopback addresses) without a user name or password, at most
  2,048 characters. It answers 302, or the `status` you set when that is 301,
  302, 303, 307 or 308, with `Cache-Control: private, no-store`.
- Anything else is refused: the visitor gets a 404 and the host logs a warning.
- Build the URL from your own records. Taking it from the query string would
  turn the route into an open redirect that anyone can use for phishing links.
- `redirect`, `renderPage` and `page` win when one of them is set.

## Two install paths

| Audience              | How                                                                      |
| --------------------- | ------------------------------------------------------------------------ |
| You, in this checkout | Folder under `plugins/`, build `dist/`, activate in Admin                |
| Site owners           | A `.jfpkg` dropped on Admin → Plugins → Manage plugins — see [PACKAGING.md](PACKAGING.md) |

Marketplace listings use a GPL-compatible license. A closed license
(`LicenseRef-<name>`) is for plugins and themes, free or paid, under a
closed-source contract with Justflows, and installs only from the Marketplace, or
for a plugin by uploading the `.jfpkg` with its Marketplace signature
(`.jfpkg.sig`, see [PACKAGING.md](PACKAGING.md)). See `LICENSING.md`.

Declare `registry` on `justflows.json` so the plugin registry can control the
listing without mixing it into site settings:

```json
{
  "registry": {
    "commercialMarketplace": false,
    "listed": true,
    "free": true,
    "comingSoon": false,
    "beta": false,
    "category": "E-commerce",
    "tags": ["shop", "ecommerce", "stripe", "paypal"],
    "screenshots": []
  }
}
```

Write every key. `justflows check` fails (JF-M012) when a plugin omits one, so a
listing cannot ship with a field left out. `tags` and `screenshots` may be empty
arrays. `screenshots` entries are package-relative image paths (`png`, `jpg`,
`webp`, or `gif`), never a URL or a path that leaves the package. `price` is not
one of those keys: add it only when `free` is false.

- `commercialMarketplace` — internal: this plugin is live on the commercial Justflows marketplace.
- `listed` — publisher visibility. Internal approval does not show the plugin in Admin → Plugins → Get plugins unless this is also true.
- `comingSoon` — the listing is visible so administrators know it is coming, but Install is disabled and `POST /api/marketplace/install` returns 403.
- `beta` — a pre-release build. The listing shows a Beta badge. Install stays disabled, and `POST /api/marketplace/install` returns 403 (`code: "beta_disabled"`), until an administrator of the installation's main site turns on **Settings → Marketplace → Allow installing beta plugins and themes**. That choice applies to every site of the installation; other sites have no such setting. With that on, each install asks for confirmation with a warning first.
- `free` — set `false` and add `price`: `{ "amount": 49, "currency": "EUR", "interval": "year" }` for a paid listing.
- `category` — the Marketplace group, such as `E-commerce` or `Developer tools`.
- `tags` — search words for the listing.
- `screenshots` — images shown on the listing. Use `[]` when there are none yet.

Paid, coming-soon, or unlisted catalogue rows cannot be installed from the in-app Marketplace, and neither can beta rows unless the site allows them; paid listings send the administrator to justflows.com. An unlisted plugin that is already installed with its Marketplace signature does get updates, see [PACKAGING.md](PACKAGING.md).


## Neutral API namespaces

Declare `apiNamespace` in both the exported plugin manifest and `justflows.json`
to expose relative HTTP routes without `/ext/<plugin-id>/` in frontend API URLs:

```ts
manifest: {
  id: "justflows.acme",
  apiNamespace: "acme",
  // ...the other manifest fields
}

// In activate(ctx):
ctx.http.get("checkout", async (request) => {
  // Apply your usual session/ownership checks here.
  return { body: await ownCheckout(request.session) };
});
const checkoutUrl = ctx.http.url("checkout"); // /api/acme/checkout
```

Browser bundles can import `pluginApiUrl("acme", "checkout")` from the SDK.
A plain browser script may use the same stable `/api/acme` base. Paths passed to
the helper are relative; query strings are preserved and traversal is refused.
The namespace is a lowercase slug of at most 40 characters. Core API namespaces
are reserved, and two plugins cannot claim the same namespace. A plugin outside
the official `justflows` namespace must use its publisher namespace as the API
namespace or as its prefix: `acme.forms` may use `acme` or `acme-forms`, never
`forms`. Keep it stable
across upgrades; it is part of your plugin's public URL contract.

The host maps the neutral URL directly to the registered handler. It does not
redirect to `/ext/…` or make a second HTTP request. Legacy `/ext/<id>/…` routes
remain aliases, and a plugin without `apiNamespace` keeps its previous behavior.
Absolute well-known routes and plugin static assets keep their existing routing.
Frontend code must use the neutral URL; adding a manifest field alone cannot
change a URL hardcoded in an already installed browser script.

Both aliases preserve plugin activation/site allowlists, handler authorization,
CSRF policy, rate-limit counters, raw signed webhook bytes, and binary upload
limits. Ordinary mutations remain CSRF protected; registered `csrf: false`
webhooks keep their explicit exemption. Neutral plugin account routes at
`/api/<namespace>/account` and below also receive the host's mandatory private,
no-store policy. Sensitive handlers must still validate ownership on every call.

Hello World's `status`
route is available at `/api/hello-world/status`. Updating source requires building
and installing the updated plugin package before an installed site uses its
new manifest and browser assets.

### Durable outbound plugin events

A plugin with its own persisted event outbox can call
`ctx.hooks.emit(name, payload, { durable: true })` to persist core webhook
deliveries before dispatching action listeners. Queue failures reject that
call, so the plugin can retain and retry its pending event. The runtime
marks the action context `webhookQueued` to prevent the core observer from
queuing it again. Ordinary `emit(name, payload)` retains isolated-listener
semantics. A runtime without a durable publisher rejects durable dispatch.
Declare event names with `webhook.eventTypes`, document versioned JSON
payloads, and require receivers to deduplicate on a stable event key.

#### On another site (SDK 1.12.0)

From the installation's main site, a plugin with `platform:tenancy` can emit
a durable event on another active site, of any workspace, with
`ctx.hooks.emit(name, payload, { durable: true, siteId })`. That site's
webhook endpoints get it, with their own signing, retries and delivery log,
and that site's listeners run. Use it for events a site's own owners
subscribe to, such as alerts about their own data. Each emit to another
workspace is written to the main site's audit log
(`plugin.cross_workspace_call`). It throws without `durable: true` or
`platform:tenancy`, from any other site, for a missing or suspended site, and
on older hosts. So that site's owners can pick the event on their Webhooks
screen, register the type with a network filter:
`ctx.hooks.filter("webhook.eventTypes", add, { network: true })`
(`platform:network`).
