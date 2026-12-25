# Hooks

Hooks are how you change what Justflows does without changing Justflows itself.

If you have used WordPress, the idea is familiar: core announces that something
is happening, and your code gets a turn. The differences are that Justflows
hooks are typed, asynchronous, cancellable where it matters, and clean up after
themselves.

---

## The three kinds

Everything is one of three things. Pick by asking what you want to _do_.

| I want to…                               | Use a…     | Hook names look like   |
| ---------------------------------------- | ---------- | ---------------------- |
| React to something that already happened | **action** | `content.published`    |
| Stop something before it happens         | **gate**   | `content.beforeCreate` |
| Change a value on its way through        | **filter** | `content.render`       |

The naming tells you which is which. Past tense (`content.created`) is an
action. A `before` prefix (`media.beforeUpload`) is a gate. Everything else is
a filter.

---

## Your first hook

Create the plugin as a folder under `plugins/` (copy `plugins/hello-world`).
A plugin registers hooks in `activate()`. That is the whole setup.

```ts
import type { PluginModule } from "@justflows/sdk";

const plugin: PluginModule = {
  manifest: {
    id: "acme.welcome",
    name: "Acme Welcome",
    version: "1.0.0",
    license: "GPL-2.0-or-later",
    permissions: [],
    main: "index.js",
  },

  activate(ctx) {
    ctx.hooks.action("content.published", (event) => {
      ctx.logger.info("Something was published", { contentId: event.contentId });
    });
  },
  deleteData() {
    // required — drop plugin tables and rows when the plugin is deleted
  },
};

export default plugin;
```

That is a complete, working plugin. You do not need to unregister anything —
see [Cleanup](#cleanup).

---

## Actions

Actions observe. They cannot change the outcome and cannot stop anything.

```ts
ctx.hooks.action("content.published", async (event) => {
  await searchIndex.add(event.contentId);
});
```

Your handler can be synchronous or `async`. Core waits for async handlers
before running the next one, so ordering is predictable.

**Actions cannot fail the operation.** If your handler throws, Justflows logs
it against your plugin and carries on with the next handler. The content stays
published. This is deliberate: a broken analytics plugin must not break
publishing.

**Treat the payload as read-only.** Mutating the event object to influence core
does not work. If you want to change a value, you want a filter.

---

## Gates

Gates run _before_ an operation commits, and can stop it.

```ts
ctx.hooks.gate("media.beforeUpload", (event) => {
  if (event.sizeBytes > 10_000_000) {
    event.cancel("Files must be under 10 MB on your current plan.");
  }
});
```

Calling `event.cancel(reason)` aborts the operation. The upload never happens,
and the caller gets a `HookAbortError` carrying your reason and your plugin ID.

**Write the reason for a human.** It is shown to the end user, so
`"Files must be under 10 MB"` is right and `"ERR_SIZE_LIMIT"` is not.

**Gates fail closed.** If your gate handler throws instead of cancelling, the
operation is _also_ aborted, attributed to your plugin. A validation plugin
that crashes must never let bad data through — so a crash is treated as a
rejection, not as permission.

Gates run in priority order and stop at the first cancellation, so later gates
do not run once one has rejected.

Async gates work as you would expect:

```ts
ctx.hooks.gate("content.beforePublish", async (event) => {
  const approved = await legalReview.check(event.contentId);
  if (!approved) event.cancel("Awaiting legal approval.");
});
```

---

## Filters

Filters transform a value. Each handler receives the previous handler's output
and returns the next value.

```ts
ctx.hooks.filter("content.render", (html, context) => {
  return html.replace(/\bJustflows\b/g, `<strong>Justflows</strong>`);
});
```

**You must return a value.** Forgetting the `return` is the classic filter bug,
and it is caught twice.

On a core hook, TypeScript rejects it outright:

```ts
ctx.hooks.filter("content.render", (html) => {
  html.trim();
});
//                                 ^ Type 'void' is not assignable to 'string | Promise<string>'
```

On a hook that is _not_ in `FilterValueMap` — your own namespaced hooks, or a
plugin written in plain JavaScript — the compiler cannot help, so the runtime
catches it instead: returning `undefined` where the incoming value was defined
keeps the previous value and logs a warning naming your plugin. Your filter is
skipped rather than blanking the page.

If your handler throws, the last good value continues down the pipeline and the
error is logged against you.

Filters receive three arguments:

```ts
ctx.hooks.filter("content.render", (value, filterContext, hookContext) => {
  filterContext.contentId; // what is being filtered
  hookContext.siteId; // who/where — see below
  return value;
});
```

---

## Priority and ordering

Handlers run in ascending priority. Default is `100`. Lower runs earlier.

```ts
ctx.hooks.filter("content.render", sanitize, { priority: 10 }); // first
ctx.hooks.filter("content.render", addLinks, { priority: 100 }); // default
ctx.hooks.filter("content.render", minify, { priority: 900 }); // last
```

Handlers with equal priority run in registration order, so the result is
deterministic across restarts.

Two ordering rules worth knowing:

- **Registering during a dispatch does not affect the run in progress.** Your
  new handler starts participating from the next dispatch.
- **Unregistering during a dispatch takes effect immediately.** If a handler
  disposes another handler that has not run yet, the disposed one is skipped.

---

## The context argument

Every handler gets a `HookContext` as its last argument:

```ts
interface HookContext {
  siteId?: string; // which site this concerns
  requestId?: string; // correlate with logs
  source?: "http" | "job" | "cli" | "system";
  actor?: { userId?: string; role?: string };
}
```

Use it to tell apart a human editing in the admin (`source: "http"`) from a
scheduled job (`source: "job"`):

```ts
ctx.hooks.action("content.published", (event, hookContext) => {
  if (hookContext.source === "job") return; // don't email for scheduled posts
  notifySubscribers(event.contentId);
});
```

The context is correlation data only. It never carries secrets, database
handles, or the raw request object. Capabilities come from `ctx` — your
`PluginContext` — and are gated by your manifest permissions.

---

## Typed hooks

Hook names autocomplete and payloads infer. This is a compile error, not a
runtime surprise:

```ts
ctx.hooks.action("content.published", (event) => {
  event.contentId; // ✅ string
  event.postId; // ❌ Property 'postId' does not exist
});
```

The contracts live in `@justflows/sdk` as `ActionEventMap`, `GateEventMap` and
`FilterValueMap`. Names that are not in those maps still work — the payload is
just `unknown` — so you can hook something you have no types for.

---

## Publishing your own hooks

For outbound HTTP delivery, use the host webhook service instead of making a
request inside a lifecycle handler. Plugins extend `webhook.eventTypes` with a
namespaced action and emit that action; the host signs, persists, retries, and
logs the delivery. See [Webhooks](WEBHOOKS.md#plugin-defined-events).

Your plugin can expose extension points for _other_ plugins. Use `emit` for
actions and `apply` for filters:

```ts
// Let other plugins react
await ctx.hooks.emit("acme.seo.scoreCalculated", { contentId, score });

// Let other plugins adjust a value
const tags = await ctx.hooks.apply("acme.seo.metaTags", defaultTags, { contentId });
```

**You may only emit hooks inside your own namespace.** `acme.seo` can emit
`acme.seo.anything`, but trying to emit `content.published` throws. That keeps
the core namespace impossible to spoof and makes ownership readable from the
name alone.

Publish types for your hooks so consumers get the same inference core gives:

```ts
declare module "@justflows/sdk" {
  interface ActionEventMap {
    "acme.seo.scoreCalculated": { contentId: string; score: number };
  }
  interface FilterValueMap {
    "acme.seo.metaTags": [Record<string, string>, { contentId: string }];
  }
}
```

---

## Permissions

Most hooks are open to any plugin. A few require a declared permission:

| Hook namespace | Required manifest permission |
| -------------- | ---------------------------- |
| `auth.*`       | `auth:hook`                  |
| `user.*`       | `users:read`                 |
| `account.*`    | `users:read`                 |
| `search.*`     | `content:read`               |

```json
{
  "id": "acme.audit",
  "permissions": ["auth:hook"]
}
```

Registering without the permission **fails at activation** with a message
telling you which permission to add. It does not silently do nothing at
runtime — a mis-declared plugin never half-works in production.

---

## Network handlers

On a multisite install, a handler normally runs only on the sites that
activated the plugin. Register it with `{ network: true }` to run it on every
site while the plugin is active on the main site. That needs the
`platform:network` permission; without it, registering throws.

Use it for behaviour the main site applies to the whole network, such as a
tag on every site's pages or admin. Only the handlers you mark run there:
routes, jobs, and every other handler stay limited to the sites that activated
the plugin. Inside a network handler, `ctx.settings` and `ctx.data` still
belong to the request's site. Read the main site's choices with
`ctx.network.mainSiteSettings.get(key)`, and list the sites from the main
site with `ctx.network.sites()` (see [Multisite](MULTISITE.md#network-wide-plugin-behaviour)).

```ts
ctx.hooks.filter("admin.body", async (html) => {
  const tag = await ctx.network?.mainSiteSettings.get<string>("adminTag");
  if (!tag || !/^[A-Z0-9-]+$/.test(tag)) return html;
  return `${html}<script src="/ext/acme.tags/tag.js" data-tag="${tag}"></script>`;
}, { network: true });
```

Files a network handler's markup loads, like `/ext/<plugin id>/tag.js`
above, are served on every site too.

---

## Cleanup

Every registration you make through `ctx.hooks` is owned by your plugin and
removed automatically when your plugin deactivates. You do not need to track
anything.

```ts
activate(ctx) {
  ctx.hooks.action("content.published", handler); // cleaned up for you
}
```

If you want to remove a handler _earlier_ than deactivation, every registration
returns a dispose function:

```ts
const stop = ctx.hooks.action("content.published", handler);
stop(); // handler is gone; calling stop() again is safe
```

There is also `once`, for handlers that should run one time:

```ts
ctx.hooks.action("app.started", warmCaches, { once: true });

// Shared jf-cache (namespaced):
ctx.cache.remember("expensive", 300, async () => compute());
ctx.hooks.action("cache.revalidated", (event) => {
  // event.trigger, event.objects
});
```

For cache APIs and revalidation configuration see [CACHE.md](./CACHE.md).

---

## When your handler breaks

Justflows assumes extensions have bugs and contains the damage.

| Where                  | What happens                                              |
| ---------------------- | --------------------------------------------------------- |
| Action throws          | Logged against your plugin, remaining handlers still run  |
| Gate throws            | Operation is aborted and attributed to you (fails closed) |
| Filter throws          | Logged, last good value continues down the pipeline       |
| Filter returns nothing | Previous value kept, warning logged                       |

Three more safety nets run automatically:

- **Circuit breaker.** A handler that throws on 10 consecutive dispatches is
  disabled for the rest of the process and reported. A consistently broken
  plugin stops costing every request.
- **Recursion guard.** Re-entering the same hook more than 32 deep is refused
  and logged instead of blowing the stack.
- **Slow-handler reporting.** A handler taking longer than 250 ms is logged
  with its duration and your plugin ID. A slow site always has a named cause.

Every log line carries `hook`, `pluginId` and `handlerId`, so "which plugin did
this" is never a guess. Give your handlers an `id` to make that even clearer:

```ts
ctx.hooks.action("content.published", reindex, { id: "search-reindex" });
```

---

## Synchronous hooks

Most hooks are async. A few run on render paths that cannot wait — currently
`http.responseHeaders`, `analytics.head`, `analytics.consentGate`, and
`site.underConstruction.render` (see `SYNC_FILTERS` in the SDK). Public pages
await `html.head`, so that handler may read settings. `admin.body` is also
awaited, at the end of an administration screen.

**On a synchronous hook, your handler must be synchronous.** An `async` handler
there gets skipped and logged, because there is no safe way to wait for it and
substituting a pending promise for the value would be worse.

```ts
// ✅ on a sync filter
ctx.hooks.filter("analytics.head", (html) => html);

// ❌ skipped with an error — this filter is applied synchronously
ctx.hooks.filter("analytics.head", async (html) => await rewrite(html));
```

`content.blocks` runs on the stored block tree before HTML render, and `content.render` runs on the public body HTML afterwards. Both **may be async**. A plugin fills `{{tags}}` here. `html.head` and `admin.body` are awaited too. If you need async work on a remaining sync filter, do it earlier — on `content.output`, or in a job — and [cache the result](./CACHE.md).

---

## Shipping a plugin stylesheet

`theme.css` bakes your CSS into the site stylesheet at `/theme.css`, behind the
same browser cache as the theme, with no second request. It runs once per
stylesheet build, not per page, so the handler can do real work:

```ts
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

let css: string | null = null;

export async function registerStyles(ctx: PluginContext) {
  if (css === null) {
    // Ship the file in your plugin and minify it at build time.
    css = await readFile(fileURLToPath(new URL("./styles/shop.css", import.meta.url)), "utf8");
  }
  ctx.hooks.filter("theme.css", (current) =>
    current.includes("/* my-plugin */") ? current : `${current}\n/* my-plugin */\n${css}\n`,
  );
}
```

Lean on the theme's custom properties (`--color-*`, `--space-*`, `--radius-*`)
so your components inherit the active theme. Deactivating the plugin removes the
handler and the next build drops the CSS — nothing to clean up.

Build and package the stylesheet below `dist/`; installed plugins do not run a
CSS toolchain. Plugin CSS lands after theme styles, Customizer tokens, and block
animations, but before the site owner's Additional CSS. The combined plugin
contribution is capped at 512 KiB. It is trusted extension output and is not run
through the editor Custom CSS sanitizer, so keep values static and never splice
request or site data into CSS. See [PLUGINS.md](PLUGINS.md#ship-your-own-stylesheet)
for the complete author workflow.

---

## Contributing a header design

A plugin can add its own headers to the picker without the site owner touching
the customizer. Register templates on `header.templates`; each `build()` runs at
render time (cached per ref + locale) so it can read your plugin's data and vary
by language.

```ts
import type { PluginContext, HeaderConfig } from "@justflows/sdk";

const HEADER_BASE: HeaderConfig = {
  visible: true,
  menuMode: "menu",
  menuSlug: "primary",
  showLogo: true,
  showTitle: true,
  layout: "logo-left",
  sticky: true,
  background: "",
  showLanguageSwitcher: true,
  languageSwitcherStyle: "locale-short",
  showColorScheme: false,
  showColorSchemeSystem: false,
  showAuthLinks: false,
  blocks: [],
};

export function registerHeaders(ctx: PluginContext) {
  ctx.hooks.filter("header.templates", (list, { locale }) => [
    ...list,
    {
      id: "acme.shop:mega-menu", // must be "<yourPluginId>:<slug>"
      name: "Catalog mega menu",
      description: "Header driven by your catalog categories",
      async build({ siteId }) {
        const categories = await loadCategories(siteId);
        return {
          ...HEADER_BASE,
          blocks: [buildMegaMenuBlock(categories, locale)],
        };
      },
    },
  ]);
}
```

The site owner then picks **Catalog mega menu** from the page's Header dropdown
(under _From plugins_). Selecting it stores the ref `"acme.shop:mega-menu"` on
the page. The host re-sanitises every `HeaderConfig` you return — blocks are
capped at 40, `background` must be a safe CSS colour, enum fields are clamped —
so a bad value degrades, it does not break the page. Deactivate the plugin and
any page still on that ref falls back to the site default.

Two related filters:

- **`header.resolve`** — return a `HeaderConfig` (or `null` to pass) to own a
  page's header entirely, decided per request. Use when the choice depends on
  the visitor, the path, or live data rather than a stored selection.
- **`header.config`** — receives the header the host resolved (from any source)
  and returns an adjusted one. Use to inject a banner block or flip the auth
  links on without replacing the whole design.

If a site owner wants to keep and edit one of your designs, they _instantiate_
it: the customizer copies the `build()` output into their header library as a
normal entry, and the plugin link is dropped.

---

## Contributing a menu design preset

A plugin or theme can add one-click starting points to the menu designer's
design panel — a layout + activation/breakpoint/alignment combination an author
picks instead of configuring a menu from scratch. Unlike a header template, a
preset is static data (no `build()`): picking it just fills in the menu's
`design` (the `MenuDesignSeed` shape), the site owner then edits it like
anything else. The host re-parses whatever you return — numbers are clamped and
unknown enum values dropped — so a preset can never widen what the designer
itself allows.

```ts
import type { PluginContext, MenuDesignPreset } from "@justflows/sdk";

export function registerMenuPresets(ctx: PluginContext) {
  ctx.hooks.filter("menu.design.presets", (list) => [
    ...list,
    {
      id: "acme.shop:catalog-mega", // must be "<yourPluginId>:<slug>"
      name: "Catalog mega menu",
      description: "Wide activation, suited to a category-heavy nav",
      design: {
        layout: "mega",
        activation: "click",
        breakpoint: 900,
        mobilePattern: "drawer-right", // "dropdown" | "accordion" | "drawer-right" | "drawer-left" | "fullscreen"
        mobileMotion: "slide", // optional — "slide" | "fade" | "none"
        mobileMotionMs: 240, // optional — clamped 120–800
        alignment: "start",
        maxDepth: 2,
        maxItemsPerLevel: 12,
      },
    } satisfies MenuDesignPreset,
  ]);
}
```

A plugin-provided menu **item type** beyond the built-in set (page, post,
custom URL, category, search, account, ...) is not a registry in this release
— append plain link-shaped items instead through `navigation.items`
(`{ siteId, location }`, `location` is the menu slug), which runs after the
host's own resolution so your items sit alongside the author's.

For an item-level condition your plugin alone understands (e.g. "visible to
subscribers of tier X"), the author sets `visibility.condition.id` on the item
in the designer and your plugin answers `menu.visibility.evaluate`:

```ts
ctx.hooks.filter("menu.visibility.evaluate", (allowed, { condition, context }) => {
  if (condition.id !== "acme.shop:tier") return allowed; // not yours — leave it
  return hasTier(context, condition.params?.tier);
});
```

An unrecognized condition id — including one from a plugin that has since
been deactivated — hides the item; the filter is seeded with `false`; return
`allowed` unchanged for a condition id you do not own so another handler (or
the deny-by-default) still applies to it.

Content visibility is not a hook. A rule has exactly one owner and a failure
must deny, so plugins register rules through `ctx.visibility.registerRule`. See
[Content visibility](CONTENT_VISIBILITY.md).

---

## Performance

Hooks are cheap enough that you should not think about them:

| Operation                      | Cost     |
| ------------------------------ | -------- |
| Dispatch with no handlers      | 0.011 µs |
| Dispatch with one sync handler | 0.093 µs |
| Ten-handler synchronous filter | 0.471 µs |

A hook nobody listens to costs a map lookup. Synchronous handlers never add a
microtask — the dispatcher only awaits when a handler actually returns a
promise.

The one thing that _is_ expensive is work you do inside a handler. If building
the payload for your own hook is costly, check whether anyone is listening
first:

```ts
if (ctx.hooks.has("acme.seo.metaTags")) {
  const tags = await buildExpensiveTags();
  await ctx.hooks.apply("acme.seo.metaTags", tags, { contentId });
}
```

---

## Debugging

From core (or an admin screen), you can inspect what is registered:

```ts
app.hooks.inspect("content.published");
// [{ hook, kind, pluginId, handlerId, priority, runs, errors, totalMs, disabled }]

app.hooks.count("content.published"); // live handlers
app.hooks.didAction("content.published"); // dispatches so far this process
app.hooks.has("content.published");
```

`inspect()` reports per-handler run counts, error counts and total time, which
makes both correctness and performance attributable to a specific extension.

---

## Core hook reference

### Actions

| Hook                                                                            | Payload                                                                                                                                                                                                                                     |
| ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `app.starting` / `app.started`                                                  | `{ version }`                                                                                                                                                                                                                               |
| `app.stopping`                                                                  | `{}`                                                                                                                                                                                                                                        |
| `content.created` / `deleted`                                                   | `{ contentId, siteId, type?, translationGroupId? }` — `content.deleted` also has `lastInTranslationGroup?` when the host knows whether other locales remain                                                                                 |
| `content.updated`                                                               | `{ contentId, siteId }` — fires when the **canonical live row** changes (first publish, republish of a working revision, or an unpublished draft save). Saving a working revision of published content does **not** fire `content.updated`. |
| `content.published` / `unpublished`                                             | `{ contentId, siteId }` — `content.published` runs after the live snapshot is committed                                                                                                                                                     |
| `content.revisionSaved` / `revisionDiscarded` / `revisionRestored`              | `{ contentId, siteId, revisionId }`                                                                                                                                                                                                         |
| `comments.created`                                                              | `{ siteId, contentId, commentId, parentId, status }` — a visitor or moderator comment was stored as `pending` or `approved`. Spam and trash do not fire it. No email, IP address, or comment text.                                          |
| `contentType.created` / `updated` / `deleted`                                   | `{ siteId, slug }` — after a content type is stored or removed. `updated` covers its label, names per language, fields and settings. Use it to drop anything built from type names, such as llms.txt sections. |
| `menu.created` / `updated` / `deleted`                                          | `{ siteId, slug }` — after a menu is added (or restored from the trash), its live name, items or design change, or it moves to the trash. Saving a draft fires nothing. Also webhook events.                   |
| `media.uploaded`                                                                | `{ siteId, mediaId, url }`                                                                                                                                                                                                                  |
| `media.deleted`                                                                 | `{ siteId, mediaId }`                                                                                                                                                                                                                       |
| `user.created` / `updated` / `deleted`                                          | `{ userId }`                                                                                                                                                                                                                                |
| `user.accessChanged`                                                            | `{ userId, roleId }` — after a role, grant, deny, or scope change                                                                                                                                                                           |
| `access.roleCreated` / `roleUpdated` / `roleDeleted`                            | `{ roleId }`                                                                                                                                                                                                                                |
| `auth.login` / `auth.logout`                                                    | `{ userId, email }` — after every sign-in (password, passkey, OpenID Connect, SAML) and every sign-out that ends a live session on that site. Needs `auth:hook`                                                                                                            |
| `auth.loginFailed`                                                              | `{ email, reason }`                                                                                                                                                                                                                         |
| `workspace.created`                                                             | `{ tenantId, siteId, hostname, userMode, databaseMode }` — after a workspace and its first site are usable. No database password.                                                                                                           |
| `tenancy.workspaceCreated`                                                             | `{ tenantId, siteId, hostname, userMode, databaseMode, adminEmail }` — the same moment as `workspace.created`, plus the first administrator's email. Listening requires `platform:tenancy`.                                                                                                           |
| `workspace.suspended` / `reactivated`                                           | `{ tenantId }`                                                                                                                                                                                                                              |
| `workspace.deleted`                                                             | `{ tenantId, dropDatabase }`                                                                                                                                                                                                                |
| `site.created`                                                                  | `{ tenantId, siteId, hostname, databaseChoice }`                                                                                                                                                                                            |
| `quota.updated`                                                                 | `{ scope, scopeId, limits }` — after a quota save. `limits` maps each meter to a number or `null` (unlimited). Requires `platform:tenancy` to listen.                                                                                        |
| `domain.added` / `activated` / `failed` / `removed`                             | `{ siteId, domainId, hostname, mode, provider }` — a website's custom domain was added, verified and served, stopped after failed checks, or removed (by the site, or released unverified). `mode` is `records` or `nameservers`. Requires `platform:tenancy` to listen. |
| `plugin.installed` / `activated` / `deactivated` / `deleteData` / `uninstalled` | `{ pluginId, version, siteId? }` — `plugin.deleteData` runs after that plugin's `deleteData()` hook                                                                                                                                         |
| `theme.installed` / `theme.activated`                                           | `{ themeId, version, siteId? }`                                                                                                                                                                                                             |
| `request.before`                                                                | `{ method, path }`                                                                                                                                                                                                                          |
| `request.after`                                                                 | `{ method, path, statusCode, durationMs }`                                                                                                                                                                                                  |
| `page.viewed`                                                                   | `{ siteId, path, locale?, contentId?, userAgent, referrer?, host }` — a visitor received a public page: status below 400, not a preview, not the static exporter's crawl. Fired after the response is sent. A static export has no server render, so a plugin that counts views there ships its own beacon. |
| `cache.revalidated`                                                             | `{ trigger, objects, siteId? }` — after selective cache revalidation                                                                                                                                                                        |
| `language.contentMoved`                                                         | `{ siteId, from, to, sourceRemoved }` — an administrator moved a language's content to another language (Settings → Languages → Move content), for example `en` to `en-US`. Core has already moved its own data; move your plugin's per-language data from `from` to `to` here. |
| `staticExport.completed`                                                        | `{ ok, mode, outDir, publicUrl, pages, assets, bytes, pruned, durationMs, errors }` — a static-site export run finished (manual, CLI, or `STATIC_EXPORT_AUTO`)                                                                              |
| `staticExport.deploy`                                                           | `{ outDir, publicUrl, manifest, summary }` — fires right after `staticExport.completed`; use it to push the generated directory to object storage / a CDN and invalidate the changed paths. See [Static export](STATIC-EXPORT.md).          |

### Gates

| Hook                                     | Payload                                                                                                                                                                                                                  |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `content.beforeCreate`                   | `{ input: ContentDraft }`                                                                                                                                                                                                |
| `content.beforeUpdate` / `beforePublish` | `{ contentId, siteId, revision?, revisionId? }` — `revision` is the proposed snapshot. Gates run before the live row is committed. If a publish fails after a working revision was saved, that pending revision is kept. |
| `content.beforeDelete`                   | `{ contentId, siteId, type?, translationGroupId? }` — cancel with a sentence to refuse the delete. The editor disables its delete button when `content.deleteReason` returns that sentence.                                                                                            |
| `media.beforeUpload`                     | `{ siteId, filename, mimeType, sizeBytes }`                                                                                                                                                                              |
| `media.beforeDelete`                     | `{ siteId, mediaId }`                                                                                                                                                                                                    |
| `workspace.beforeCreate` | `{ name, slug, userMode, databaseMode, siteName, hostname }` — cancel to refuse a new workspace. No database password is included. |
| `workspace.beforeSuspend` / `beforeReactivate` | `{ tenantId }` |
| `workspace.beforeDelete` | `{ tenantId, dropDatabase }` |
| `site.beforeCreate` | `{ tenantId, name, hostname, databaseChoice, userMode, databaseMode }` |
| `domain.beforeAdd` | `{ siteId, hostname, mode }` — cancel to refuse a custom domain, for example until a plan is paid. Requires `platform:tenancy`. |

### Filters

| Hook                       | Value                                   | Context                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| -------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `content.deleteReason`     | `string`                                | `{ contentId, siteId, type?, translationGroupId? }` — seeded with `""`. Return a sentence to disable delete in the editor. Cancel `content.beforeDelete` with the same sentence so the API refuses it.                                                                                                                                                                                                                                                                                                                                                |
| `content.input`            | `Record<string, unknown>`               | `{ siteId }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `content.output`           | `Record<string, unknown>`               | `{ siteId }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `content.blocks`           | block tree                              | `{ siteId, contentId, type?, title?, excerpt?, translationGroupId? }` — applied on stored blocks before HTML render. Handlers may be async so a plugin can fill `{{tags}}` before `esc()`.                                                                                                                                                                                                                                                                                                                              |
| `content.render`           | `string` (HTML)                         | `{ siteId, contentId, type?, title?, excerpt?, translationGroupId? }` — applied on public body HTML after blocks render. Handlers may be async (a store plugin can fill `{{price}}` and other product tags).                                                                                                                                                                                                                                                                                                                                            |
| `comments.render`          | `string` (HTML)                         | `CommentsBlockRenderContext` — the rendered `justflows.comments.thread` block. Return replacement HTML for full markup control (the context carries the threaded `PublicComment[]`, counts, form/policy state, `basePath`, `locale`, `currentUser`, `captchaProvider`), or the value unchanged to keep the default. Handlers may be async. Deactivating the plugin restores the default markup. The submission endpoint (`POST /justflows-comments/submit`), `comments` table, and moderation API are unchanged — only the rendering is yours.         |
| `comments.spamBackend`     | `SpamCheckBackend \| null`              | `{ siteId }` — seeded with `null`. Return an Akismet-style backend implementing `check(input)`, or the incoming value unchanged. Requires `network:outbound`. The host always applies its own configured thresholds on top of the verdict and never requires a handler to be registered — see [Comment spam backend filter](#comment-spam-backend-filter).                                                                                                                                                                                             |
| `content.revision`         | proposed snapshot                       | `{ siteId, contentId }` — filters the working revision before it is stored. Committed history is immutable.                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `media.metadata`           | `Record<string, unknown>`               | `{ siteId, mediaId }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `navigation.items`         | `NavigationItem[]`                      | `{ siteId, location }` — `location` is the menu slug. Runs after the host resolves a menu's own items (visibility rules already applied), so appended items render alongside the author's. See [Contributing a menu design preset](#contributing-a-menu-design-preset).                                                                                                                                                                                                                                                                                |
| `menu.design.presets`      | `MenuDesignPreset[]`                    | `{ siteId }` — seeded with `[]`; append one-click layout presets your plugin/theme ships (static data, no `build()`). Ids must be `"<pluginId>:<slug>"`.                                                                                                                                                                                                                                                                                                                                                                                               |
| `menu.visibility.evaluate` | `boolean`                               | `{ item, condition: { id, params? }, context: { siteId, authState, role?, locale } }` — seeded with `false`. Answer only when `condition.id` is yours; return the incoming value unchanged otherwise so another handler (or the deny-by-default) still applies.                                                                                                                                                                                                                                                                                        |
| `header.templates`         | `HeaderTemplate[]`                      | `{ siteId, locale, defaultLocale }` — seeded with `[]`; append header designs your plugin ships. Metadata only here; the host calls `build()` at render time (cached per ref + locale). Ids must be `"<pluginId>:<slug>"`. A page that referenced an uninstalled template falls back to the site default.                                                                                                                                                                                                                                              |
| `header.resolve`           | `HeaderConfig \| null`                  | `{ siteId, locale, defaultLocale, ref, contentId?, contentType? }` — return a `HeaderConfig` to take over which header a page renders, or `null` to let the host resolve the stored ref. For headers computed per request.                                                                                                                                                                                                                                                                                                                             |
| `header.config`            | `HeaderConfig`                          | `{ siteId, locale, defaultLocale, ref, contentId?, contentType? }` — adjust the resolved header just before render (inject a block, flip a widget). Runs for every header whatever its source. The host re-sanitises whatever you return.                                                                                                                                                                                                                                                                                                              |
| `admin.menu`               | `AdminNavItem[]`                        | `{ siteId }` — extra admin sidebar pages. Set `domain` to a known group (`content`, `commerce`, `appearance`, `extensions`, `security`, `system`); unknown values fall back to `extensions`. Set `end` on a parent path so nested pages do not keep it selected. Optional `setupPath` tells the host which URL mounts `GET /ext/{pluginId}/setup`. Optional `contentType` tells the host to list that type, one row per translation group in the site default language. Requires `admin:extend`. Returning an invalid item is dropped. Deactivating the plugin removes the handler. |
| `plugin.settings`          | `Record<string, unknown>`               | `{ pluginId, siteId }` — overlay Admin → Plugins → Manage plugins → Settings values. The host applies this on the plugin runtime registry.                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `plugin.settings.schema`   | `Record<string, PluginSettingsField>`   | `{ pluginId, siteId }` — adjust this site's settings form: drop fields or fill a `select`'s `options`. A dropped key is neither shown nor saved; fields the manifest does not declare are ignored.                                                                                                                                                                                                                                                                                                                                                     |
| `plugin.settings.write`    | `Record<string, unknown>`               | `{ pluginId, siteId }` — intercept a settings save. Return only the keys that should be stored in plugin settings KV.                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `http.responseHeaders`     | `Record<string, string>`                | `{ method, path }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `security.cspSources`      | `CspSourceContribution`                 | `{ siteId, area }` — seeded with `{}`. Append the `https://` hosts your public pages load (`script-src`, `frame-src`, `connect-src`, `img-src`, and the other listed directives). The host ignores `'unsafe-inline'`, `*`, paths, and `http:`. `frame-ancestors` cannot be changed here. Deactivating the plugin removes the hosts. |
| `html.head`                | `string` (extra `<head>` HTML)          | `PublicPageContext`: `{ siteId, path, locale, title, contentId?, contentType?, fields?, description?, canonical?, image?, origin?, indexable?, noindex? }` — `locale` is the page's content locale (`""` outside a localized render). `noindex` is true when the entry, or its content type, is set to **Don't index**: the host then prints `<meta name="robots" content="noindex, follow">` and no hreflang links. Public pages await this filter, so a handler may be async.                                                                                                                                                                                                                                                                  |
| `html.title`               | `string` (the `<title>`)                | `PublicPageContext` — seeded with the page title. Not applied when `indexable` is false. May be async.                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `html.canonical`           | `string` (absolute URL)                 | `PublicPageContext` — seeded with `canonical`; return `""` to drop the link. Not applied when `indexable` is false. May be async.                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `html.alternates`          | `HtmlAlternate[]` (`{ locale, href }`)  | `PublicPageContext` — seeded with the page's hreflang links as absolute URLs, one per active language plus `x-default`, built from each translation's permalink (`[]` on single-language sites and on an untranslated entry shown under another language). Return `[]` to drop them all. The host keeps entries with a valid language tag and an http(s) URL (a site-root path gets the site origin), and only the first per language. Not applied on 404 pages or when search engines are discouraged. May be async. |
| `site.identity`            | `{ siteTitle, tagline }`                | `{ siteId, locale }` — the site title and tagline themes show, seeded from the identity settings. May be async.                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `site.publicRedirect`      | `string \| null` (absolute http(s) URL) | `PublicRedirectContext` (`{ siteId, tenantId, rootSite, path }`) — seeded with `null`. Return an address to send the site's visitors there with a 301 (`Cache-Control: public, max-age=300`) before any public page, the sitemap or the PWA files are served. Never for non-GET/HEAD requests, `/api`, `/ext`, the admin (also on a moved path), `/.well-known`, uploads, theme and plugin assets, account pages or a `?preview` request, and signed-in administrators and editors still see the site. Only absolute http(s) without credentials is used. Register it as `{ network: true }` from the main site to decide for every site; it runs on every public page, so answer from a cache (SDK 1.12.0, #419). |
| `admin.body`               | `string` (HTML before `</body>`)        | `{ siteId, rootSite? }` — seeded with `""`. Inserted at the end of an administration screen. `rootSite` is true on the installation's own admin while other sites exist. Handlers may be async. A thrown handler is logged and the page still renders. Deactivating the plugin removes the markup.                                                                                                                                                                                     |
| `analytics.consentGate`    | `boolean`                               | `{ siteId }` — seeded with `false`. Return `true` when this site will rewrite `analytics.head` (the analytics category is actually gated). Return the incoming value otherwise, so another plugin's `true` stays. The host copies the result onto `analytics.head` as `gated`. **Synchronous.** A tag plugin reads `gated`; it does not look up a consent plugin by id.                                                                                                                                                                                                                                                    |
| `analytics.head`           | `string` (tracking `<head>` markup)     | `{ siteId, path, gated? }` — seeded with `""`. `gated` is `true` when `analytics.consentGate` said this site will rewrite the markup. A plugin that adds a measurement tag appends it with a `priority` below 100. A consent plugin filters at the default priority and rewrites what it finds — e.g. to `type="text/plain" data-jf-consent="analytics"` — so the tag does not run until the visitor grants that category. **Synchronous.** The host adds no CSP hashes, so load any setup code from a same-origin script.                                                                                                                                                                                                                                                    |
| `theme.css`                | `string` (CSS appended to `/theme.css`) | `{ siteId, preview }` — seeded with `""`; append your plugin's stylesheet. Lands after the theme and Customizer tokens, before the site owner's Additional CSS. Runs once per stylesheet build (cached, not per page), so handlers **may be async** — read a file and minify once, then memoise. Deactivating the plugin drops the handler and the next build omits the CSS. `preview` is true while the Customizer previews an unpublished draft.                                                                                                     |
| `account.sections` | `AccountSection[]` | `AccountSectionContext` — server-rendered sections for the authenticated site user; requires `users:read`. See [Frontend user account](#frontend-user-account). |
| `theme.layoutScopes`       | `ThemeLayoutScope[]`                    | `{ siteId }` — seeded with `[]`. Append `{ id, label, base, index? }` so the customizer can set content width for that public prefix and every page under it. `index` is the CMS row published at `/{base}`. Core ships none. Deactivating the plugin removes the target. |
| `widgets.areas`            | `WidgetAreaDefinition[]`                | `{ siteId }` — seeded with the core `sidebar` and the active theme's areas. Append `{ key, label, description?, defaultBlocks?, defaultLayout? }` to add an area. `defaultBlocks` show until the owner saves the area; `defaultLayout: { contentTypes, position }` shows the area on those types until the owner assigns them. Give widget-style blocks `category: "widgets"`. Handlers may be async. Deactivating the plugin removes the area from the public site; saved blocks stay. See [Widget areas](THEMES.md#widget-areas). |
| `permalinks.typeBases`     | `Record<string, string>`                | `{ siteId }` — seeded with the stored bases. Fill a missing base for a type your plugin owns. Stored keys win. Deactivating the plugin drops the default. |
| `seo.sitemapPaths`         | `string[]` (URL paths)                  | `{ siteId }` — the paths `/sitemap.xml` lists, seeded with the home page, every published entry search engines may index (not **Don't index**, not a type with SEO off) and the term archives. Append a path to list it, drop one to leave it out. A seeded path keeps its `lastmod` and hreflang links; an added one has none (use `seo.sitemapEntries` for those). A path whose entry is set to **Don't index** is dropped even when a plugin lists it. May be async. |
| `seo.sitemapEntries`       | `SitemapEntry[]` (`{ path, lastmod?, alternates?, locale?, type? }`) | `{ siteId, defaultLocale }` — every URL of the sitemap after `seo.sitemapPaths`. `lastmod` is an ISO 8601 date or date-time, `alternates` are `HtmlAlternate[]` written as `<xhtml:link rel="alternate" hreflang>` (`x-default` included), `locale` and `type` choose the file when the sitemap is split. The host drops entries without a site-root `path`, an unreadable `lastmod`, alternates without a valid language tag or http(s) URL, and private account pages. May be async. |
| `seo.sitemapSplit`         | `"none" \| "locale" \| "type"`       | `{ siteId }` — seeded with `"none"` (one file, or numbered `/sitemap-<n>.xml` files above 50,000 URLs). `"locale"` or `"type"` makes `/sitemap.xml` an index of `/sitemap-<language>.xml` or `/sitemap-<type>.xml` files (term archives are `taxonomy-<name>`). Any other value counts as `"none"`. |
| `seo.robotsTxt`            | `string` (the body of `/robots.txt`)    | `{ siteId, origin }` — seeded with `User-agent: *`, `Allow: /` and a `Sitemap:` line. Append extra `Sitemap:` lines, `Disallow` lines, or a group per crawler (for example `User-agent: GPTBot`). Not applied while the site discourages search engines; `/robots.txt` then blocks every crawler. Control characters are removed and the body is cut at 256 KB. A failing handler leaves the host's rules. May be async. |
| `staticExport.routes`      | `string[]` (URL paths)                  | `{ siteId }` — the seed paths the static-site exporter crawls, before link discovery. Seeded from `sitemap.xml` plus every published entry. Add paths a plugin renders dynamically. Dropping a seed does not keep a linked page out of the export; use `staticExport.exclude` for that.                                                                                                                                                                                                                                                                                                                           |
| `staticExport.exclude`     | `StaticExportExclusion[]` (`{ path, match? }`) | `{ siteId }` — paths the static-site exporter leaves to the live app. Seeded empty. Excluded paths are never crawled (even when linked), old copies are removed, excluded asset URLs are skipped, the generated `.htaccess` / `_nginx.conf` route them to the app, and with `STATIC_EXPORT_ORIGIN_URL` set their links are rewritten to that origin. `match` is `prefix` (default, on a `/` boundary) or `exact`. Invalid paths, `/`, and core dynamic prefixes are ignored. See [Static export](STATIC-EXPORT.md#pages-a-plugin-keeps-live). |
| `staticExport.assets`      | `string[]` (same-origin asset URLs)     | `{ siteId }` — seeded with every asset the exporter found by scanning `<script>` / `<link>` / `<img>` / `srcset` / CSS. Append assets a plugin or custom theme loads in a way the scanner cannot see (a dynamically-imported chunk, a Web Worker, a JSON config fetched at runtime).                                                                                                                                                                                                                                                                   |
| `staticExport.formAction`  | `string` (a `<form action>` URL)        | `{ siteId, endpoint: "comments", defaultAction }` — the action written into exported HTML for a dynamic endpoint a static host cannot serve. Seeded with the origin-absolute URL when `STATIC_EXPORT_ORIGIN_URL` is set, else the relative default. Return a serverless / third-party endpoint.                                                                                                                                                                                                                                             |
| `quota.effectiveLimit`     | `number \| null`                        | `{ key, scope, scopeId, storedLimit }` — seeded with the stored limit (`null` is unlimited). Return a lower number to tighten it. A higher number or `null` cannot raise what the operator stored. Requires `platform:tenancy`. |

---

## Common mistakes

**Forgetting to return from a filter.** TypeScript catches this on core hooks.
On your own hooks it slips through to runtime, where the previous value is kept
and a warning is logged — nothing breaks, but your filter silently does nothing.

```ts
ctx.hooks.filter("content.render", (html) => {
  html.trim();
}); // ❌
ctx.hooks.filter("content.render", (html) => html.trim()); // ✅
```

**Using an action where you meant a gate.** `content.created` fires after the
content exists. Throwing there does not undo it — use `content.beforeCreate`.

**Mutating the event payload.** Action events are read-only; changing them does
not influence core. Use a filter, which has an actual return value.

**Doing slow work inline.** A handler on `request.before` runs on every request.
Queue a job instead of making a network call.

**Assuming your handler runs last.** Another plugin can register at a higher
priority. If order matters, set an explicit `priority`.

---

## For core developers

Plugins get the scoped facade above. Core dispatches directly through
`HooksRegistry` from `@justflows/core`:

```ts
// Registration
hooks.action(name, handler, { priority?, pluginId?, once?, id? });
hooks.gate(name, handler, options?);
hooks.filter(name, handler, options?);

// Dispatch
await hooks.dispatchAction(name, event, context?);   // never rejects
hooks.dispatchActionSync(name, event, context?);
await hooks.dispatchGate(name, event, context?);     // throws HookAbortError
await hooks.applyFilter(name, value, filterContext, context?);
hooks.applyFilterSync(name, value, filterContext, context?);

// Introspection and lifecycle
hooks.has(name); hooks.count(name); hooks.didAction(name);
hooks.inspect(name?);
hooks.removePlugin(pluginId);
```

Call `dispatchGate` **before** the operation commits and let `HookAbortError`
propagate to the caller — services translate it into a `409`/`422` carrying
`error.reason`. Call `dispatchAction` **after** it commits, and never `await`
it in a way that can fail the request.

Registry behaviour is configurable at construction:

```ts
new HooksRegistry({
  logger, // attributed structured logging
  slowHandlerMs: 250, // 0 disables per-handler timing
  failureThreshold: 10, // 0 disables the circuit breaker
  maxDepth: 32, // re-entrancy limit per hook name
  freezeEvents: false, // freeze action payloads (on outside production)
});
```

Adding a hook to core means adding it to the maps in
`packages/sdk/src/hooks.ts`. Published hook names and payloads are public API
under semantic versioning — see `HOOKS_SPEC.md` for the compatibility rules.

---

## Under-construction page

When a site is unpublished, visitors see the default under-construction page.
Plugins can change that HTML with a **filter** — the same pattern as
`content.render`.

```ts
activate(ctx) {
  ctx.hooks.filter("site.underConstruction.render", (html, { siteTitle, tagline }) => {
    return html.replace(
      "We&rsquo;re building something great",
      `Thanks for your patience — ${siteTitle} launches soon.`,
    );
  }, { id: "custom-headline" });
}
```

The filter receives the rendered HTML and a context object:

| Field       | Type     | Description              |
| ----------- | -------- | ------------------------ |
| `siteId`    | `string` | Current site             |
| `siteTitle` | `string` | From theme identity mods |
| `tagline`   | `string` | From theme identity mods |

Handlers must be **synchronous** — this runs on the HTTP render path. Return
the full HTML string; you can replace the entire page if you want.

To react after the page is shown (analytics, logging), listen on the action:

```ts
ctx.hooks.action("site.underConstruction.viewed", (event) => {
  ctx.logger.info("Under-construction page viewed", { siteId: event.siteId });
});
```

**Theme vs plugin:** themes customize presentation through Customizer mods
(`siteTitle`, `tagline`, colors). Plugins customize markup and behavior through
hooks. Keep server logic in plugins, presentation defaults in themes.

---

## See also

- [Plugin author guide](PLUGINS.md)
- [Manifest reference](MANIFEST.md)
- [Permissions](PERMISSIONS.md)
- `packages/sdk/src/hooks.ts` — typed hook contracts
- `packages/core/src/hooks/registry.ts` — the implementation
- `packages/core/tests/unit/hooks.test.ts` — behaviour, exhaustively

## Search backend filter

`search.backend` receives `SearchBackend | null` and `{ siteId }`. Return an
engine implementing `search`, `upsert`, and `remove`, or preserve the existing
value. The hook requires `content:read`, is removed on deactivation, and cannot
override host publication/access checks. See [Search](SEARCH.md) for lifecycle,
candidate limits, privacy, and the canonical plugin example.

## Plugin search results filter

`search.results` receives `SearchResultGroup[]` and `{ siteId, q, locale, limit }`
(SDK 1.12.0). Append one group of results that are not pages, such as products,
and return the list. Public searches only, first page, without filters, within
3 seconds. The host keeps plain text and same-site links. Requires
`content:read`. See [Search](SEARCH.md#plugin-results-next-to-pages-sdk-1120).

## Comment spam backend filter

`comments.spamBackend` receives `SpamCheckBackend | null` and `{ siteId }`.
Return an object implementing `check(input): Promise<SpamCheckResult>` — given
the IP, user agent, author fields, body, and extracted links of a public
comment submission — or preserve the existing value. `input` deliberately
excludes revision history, session data, and secrets; a backend should not
persist more of it than its own scoring needs. The hook requires
`network:outbound`, is removed on deactivation, and never replaces the host's
own rate limiting, honeypot, CAPTCHA, or configured score thresholds — a
`"spam"` verdict marks the comment spam, a `"review"` verdict nudges the local
heuristic score up, and an `"allow"` verdict is informational only. A
throwing or slow backend is swallowed and treated as absent, so it is never a
hard dependency for comments to keep working.

## Scheduled content transitions

Scheduling metadata does not emit `content.published` or `content.unpublished`.
The due transition runs the publish gates and emits the matching action after
commit, with context `source: "job"` and stable `eventId` / `scheduleEventId`
fields. Durable event replay is at least once; deduplicate external side effects
by `eventId`. Existing action failure isolation still applies. See
[Scheduled publishing](SCHEDULING.md).


## Personal data requests

Data requests (GDPR Art. 15 access and Art. 17 erasure) are handled in one place: Admin → Settings → People & roles → Users → a user's **Personal data**, or **Settings → People & roles → Data requests** for an email address without an account. Core gathers its own data (content, comments, audit trail) and asks every plugin active on the site through the `privacy.providers` filter. A plugin never builds its own data-request page.

```ts
ctx.hooks.filter("privacy.providers", (providers) => [...providers, {
  id: "acme.crm",
  label: "CRM",
  async export(subject, context) {
    // subject: { userId: string | null, email: string }; match on both.
    return { count: 1, records: { contacts: [/* plain JSON */] } };
  },
  async erase(subject, context) {
    // Remove every personal detail the law does not require. Keep financial
    // records for context.retention.financialRecordsYears (set by the owner on
    // Settings → People & roles → Data requests), reduced to what they legally need, and remove
    // them once that period has passed.
    return { counts: { contacts: 1 }, kept: [{ kind: "invoices", count: 2, until: "2034-01-01T00:00:00.000Z", reason: "Kept for bookkeeping." }] };
  },
}]);
```

- Listening needs `users:read`. Only plugins active on the site are asked; each call has 30 seconds.
- `export` returns plain JSON; core puts every part into one download for the administrator.
- `erase` must be safe to repeat and must not break records other things still need: anonymise instead. Report kept records in `kept` with their removal date. A plugin that throws is reported and the others still run; erasing again retries it.
- Core audits every request as `privacy.exported` or `privacy.erased`, with the account id or a hash of a guest's address, never the address.
- Members reach the same providers from their own **Your data** account page: a summary of each provider's `count`, a download of their own export, and a removal request an administrator completes (see [Frontend account pages](ACCOUNT.md#your-data)). The `context.actor` is then the member, not an administrator. Return only the member's own records; never another person's, even when they share a booking or an order.

## Frontend user account

`/account` is the default signed-in account page on each site. Its layout is an editable
core `account` content record; see [Frontend account pages](ACCOUNT.md). Core profile details
and root-site workspace management are its initial sections. `/platform-account`
redirects to `/account`; the old workspace API remains a compatibility alias.
Workspace owners and users without administration capabilities land on `/account`;
other administrators keep their administration landing page. Members sign in on the
site's themed `/login`; staff sign in under the admin path (see [AUTH.md](AUTH.md)).

The async **`account.sections`** filter receives `AccountSection[]` and
`AccountSectionContext` (`siteId`, `userId`, `email`, `role`, `installationRoot`).
Listening requires the plugin's `users:read` permission. The hook context also
contains the authenticated actor and current site, so only plugins active for
that site run. Core and plugins use the same filter pipeline; preserve existing
sections when appending contributions. The `workspaces` ID is the core workspace
renderer and is displayed only when the signed-in root user owns workspaces.

```ts
ctx.hooks.filter("account.sections", async (sections, account) => {
  const records = await loadOwnOrders(account.siteId, account.userId);
  return [...sections, {
    id: "example.shop.orders",
    title: "Your orders",
    cards: records.map(order => ({
      title: order.number,
      fields: [{ label: "Total", value: order.formattedTotal }],
      links: [{ label: "View order", href: `/orders/${order.id}` }],
    })),
  }];
});
```

The host server-renders escaped text, bounded cards/fields, safe links and optional
POST actions. Actions provide `label`, `endpoint`, and optional `confirm`; their
endpoint must be under `/api/account/…`, `/api/<namespace>/account/…`, or the legacy `/ext/<plugin-id>/account/…`. The browser
sends the session cookie and CSRF header, then reloads the account after success.
Each endpoint must independently validate authentication, ownership and allowed
state transitions. Never authorize by an unverified email, request query, or
previously rendered card. Other forms and detailed plugin screens can be linked
from a card. See `registerAccountExample` in `plugins/hello-world/src/index.ts` for a working
example.

Account data is request-scoped and **must never enter a shared cache**. Hook
handlers should use bounded local reads and avoid slow external provider calls.
The host dispatches this filter afresh for each page/API request. It validates
contributions and uses the existing hook error isolation for failed handlers.

### Cache exclusions

`/account`, `/account/…`, `/api/account`, `/api/account/…`, legacy
`/platform-account` and `/api/platform-account` paths, and every plugin's
`/api/<namespace>/account` and legacy `/ext/<id>/account` namespaces receive `Cache-Control: private, no-store`,
`CDN-Cache-Control: no-store`, and `Surrogate-Control: no-store` before authentication,
including redirects, errors and writes. The same content-type policy applies after changing a page’s slug, including prior
URLs and pagination. Account pages bypass the public page
cache, export discovery/crawling and asset copying, generated static hosting
fallbacks, and PWA navigation caching. The shipped nginx example bypasses
inherited proxy caches for these paths. Account API routes remain live.

External CDNs/proxies configured to override origin cache headers must also
exclude these paths; Justflows cannot enforce policy inside an independently
configured external cache. Never configure a cache-everything override for an
account namespace. If a private page was cached before these exclusions, purge
that existing entry when deploying the change.

### Workspace suspension and removal

Suspending a customer workspace records `deletion_requested_at`. Suspended and deleted
workspaces are eligible for the configured purge retention period (zero disables automatic
purging). Reactivation clears that marker; it does not restart cancelled subscriptions.
Repeated suspension, deletion and ordinary workspace edits do not reset the retention clock.

Plugins must stop renewals, provisioned services and other activity through
`workspace.beforeSuspend` / `workspace.beforeDelete`; these required gates fail closed.
`workspace.suspended` / `workspace.deleted` are notifications after the status change.
Handlers must be idempotent and must not suspend the same workspace recursively or assign
a replacement plan. Per-site plugin jobs, outgoing mail and webhook deliveries skip inactive
workspaces. Work already submitted to an external provider cannot be recalled by the host.

`workspace.beforePurge` receives `{ tenantId }` while workspace/site records still exist.
Plugins must use this gate to remove external services and operational workspace links
stored on the root site. Historical references in financial records may remain. Throw or cancel if cleanup fails: the workspace remains for a later retry.
The host removes recorded plugin table rows (including remote targets), site records with
cascading related data, durable site job payloads, files, domains and unshared databases.
`workspace.purged` receives `{ tenantId }` after permanent removal; it is a notification,
not a place for required cleanup. Shared root accounts and unrelated workspaces remain.
A subscription plugin should cancel linked subscriptions and keep them, their events, and
existing orders and payments in its own transaction history. Workspace lifecycle hooks must not
delete financial records; financial retention is independent of workspace cleanup.
