# SDK compatibility and deprecation policy

`@justflows/sdk` and the package manifest are the public contract for plugins,
themes, and CSS providers. Public exports, manifest fields, hook names and
payloads, permission names, and runtime context shapes follow Semantic
Versioning.

## Installing the SDK

`@justflows/sdk` and `@justflows/admin-bridge` are public packages on
npmjs.org, so `npm install @justflows/sdk` works without a token. Each release
carries an npm provenance statement that links it to the commit and workflow
run that built it. The source stays in this repo,
in `packages/sdk` and `packages/admin-bridge`, because most SDK additions ship
together with the host code that implements them. Each package has its own
version, separate from the Justflows version. See
[Plugins](PLUGINS.md#install-the-sdk) for the dependency setup.

| SDK    | Admin bridge | First Justflows release                                            |
| ------ | ------------ | ------------------------------------------------------------------ |
| —      | 0.4.0        | 1.5.0 (bridge: `busy`, `track` for the admin's global loader) |
| 1.13.0 | —            | 1.6.0 (first and last name on accounts: `firstName` and `lastName` in `ctx.users`; `users.findMany`; `users.search` matches word by word; `PluginHttpRequest.passwordConfirmed`: the password was typed again just now) |
| 1.12.0 | —            | 1.5.0 (`PluginHttpResponse.page`: pages built from plugin data, rendered in the theme; `PluginHttpResponse.externalRedirect`: send a visitor to another website; `search.results`: plugin results in site search; `PluginDiagnosticCheck.allSites`: a health check run on every site; `ctx.outbound.fetch` reads up to 40 MB; `holds.restrict`, `unrestrict`, `restrictions` and `tenancy.current().restricted`: workspace restrictions; `PluginCallRequest.mainSite`: a plugin calls its own route on the main site; `UserCapabilityDefinition.member`: a capability for ordinary accounts that never makes an account staff; `site.publicRedirect`: send a site's visitors to another address; `PluginHttpRequest.clientIp`: the visitor address the host resolved) |
| 1.11.0 | 0.3.1        | 1.5.0 (`users.ensureGuest`, `users.updateAccount`, `users:guests`, `email.received` `automated`, `databases.count`, `offset`, `contains`, `in`; bridge: frames shrink, `pagination`) |
| 1.10.0 | —            | 1.3.0 (mailbox status and import)                                  |
| 1.9.0  | —            | 1.3.0 (mail thread headers)                                        |
| 1.8.0  | —            | 1.3.0 (design per email send)                                      |
| 1.7.0  | —            | 1.3.0 (mail list headers)                                          |
| 1.6.0  | —            | 1.3.0 (`content.listTypes`, `holds.usedInWorkspace`)               |
| 1.5.0  | 0.3.0        | 1.3.0 (holds, network routes, pages and Home cards)                |
| 1.4.1  | —            | 1.3.0 (`tenancy.current().primaryHostname`)                        |
| 1.4.0  | —            | 1.3.0 (sitemap and robots.txt hooks, `after`)                      |
| 1.3.0  | —            | 1.2.0 (`content.deleteReason`)                                     |
| 1.2.1  | 0.2.1        | 1.2.0 (READMEs on npm only; no API change)                         |
| 1.2.0  | 0.2.0        | 1.2.0                                                              |
| 1.1.0  | —            | 1.1.0 (never published; hosts report `ctx.runtime.sdk` as `1.0.0`) |
| 1.0.0  | 0.1.0        | 1.0.0                                                              |

1.2.0 is the first published version. It covers every SDK addition up to and
including the next Justflows release, such as `ctx.mail.sendTemplate` and
`adminActions` (1.1.0) and `language.contentMoved` (after 1.1.0). Justflows
1.0.0 and 1.1.0 report `1.0.0` in `ctx.runtime.sdk` because the version was not
bumped then; use `ctx.runtime.justflows` to tell them apart.

Inside this repo the packages stay linked with `workspace:*` or `file:`, so a
host change and the SDK change it needs land in one commit.

## Releasing the SDK

1. In the change that adds to the SDK, bump `packages/sdk/package.json` and
   `SDK_VERSION` in `packages/sdk/src/version.ts` (a minor version for
   additions, a patch for fixes, a major version, with `SDK_API_VERSION`, only
   after the deprecation cycle below). `pnpm test:scripts` fails when the two
   disagree. Bump `packages/admin-bridge/package.json` the same way for bridge
   changes.
2. Add the row to the table above and the **SDK** bullet to `CHANGELOG.md`.
3. Once the change is on `develop`, tag that commit `sdk-v<version>` or
   `admin-bridge-v<version>` and push the tag. The **Publish packages**
   workflow checks that the tag matches the package version, builds and tests
   the package, and publishes it with npm trusted publishing: no npm token is
   stored in GitHub. The job runs in the `npm-publish` environment, so it waits
   for that environment's required reviewers, and installs dependencies with
   `--ignore-scripts`.
4. A published version cannot be replaced. Publish a fix as the next patch.

Trusted publishing ([npm docs](https://docs.npmjs.com/trusted-publishers)) is
set per package on npmjs.com, under package **Settings** → **Trusted
publishing** → GitHub Actions: organization `JustFlows`, repository
`justflows-ce-development`, workflow filename `publish-packages.yml`,
environment `npm-publish`, and **npm publish** ticked under allowed actions (otherwise only
`npm stage publish` is allowed). It needs a GitHub-hosted runner, npm 11.5.1 or
later and `id-token: write`, which the workflow has. A new trusted publisher
expires unless a publish succeeds through it within two days, so push the
release tag soon after adding it.

In the repository settings, give the `npm-publish` environment required
reviewers and limit it to `sdk-v*` and `admin-bridge-v*` tags, and protect
those tag patterns with a ruleset so only maintainers can create them. Every
action in the workflows is pinned to a commit SHA; update a pin by replacing
the SHA and its version comment together.

The settings page belongs to a package that already exists, so the very first
version of a new package is published once by hand from its folder after
`pnpm --filter <name> build`, by an owner of the `justflows` npm organization:
`npm publish --provenance=false` (provenance needs CI). After the first
workflow publish succeeds, set **Publishing access** to require two-factor
authentication and disallow tokens, so only the workflow can publish.

Only `justflows-ce-development` publishes; the workflow does nothing on the
public `justflows-ce` mirror.

## Compatibility guarantees

SDK 1.0.0 ships with Justflows 1.0.0 and makes these rules a promise: nothing
in the 1.x line removes or incompatibly changes a public contract. The sections
below list what each release added.

- Patch releases fix behavior without intentionally breaking supported extensions.
- Minor releases are additive. New fields are optional unless a new manifest
  schema version explicitly opts in to them.
- A public contract is removed or changed incompatibly only in a major release.
- Runtime behavior that cannot be expressed in TypeScript receives the same
  compatibility treatment as exported types.

Every plugin, theme, and CSS-provider package declares its supported host range
as a semver range:

```json
{
  "engines": {
    "justflows": ">=0.1.8 <0.2.0"
  }
}
```

The installer checks this range against the running CE version before moving a
package out of staging. An incompatible package is not installed. The legacy
top-level `justflows` field remains readable for existing packages, but new and
updated packages must use `engines.justflows`.

A development host prerelease is treated as implementing its base release for
this host-compatibility check: `0.1.8-dev.1` satisfies a package range beginning
at `0.1.8`, while it does not satisfy one beginning at `0.1.9`. This exception
applies only to the running host compatibility check; extension versions and
stable releases retain standard SemVer precedence.

The same `ExtensionEngines` type and `ExtensionEnginesSchema` exported by
`@justflows/sdk` describe this field for every extension type.

Plugins additionally receive executable runtime context and can inspect
`ctx.runtime.justflows`, `ctx.runtime.sdk`, and
`ctx.runtime.sdkApi`. Authors can also import `SDK_VERSION` and
`SDK_API_VERSION` from `@justflows/sdk`. `ctx.version` continues to mean the
plugin's own version.

### admin-bridge 0.4.0 — the admin's global loader

`bridge.busy(busy, label?)` and `bridge.track(work, label?)` are additive:
they post a `busy` message, and the admin shows its global loader while the
frame reports work. Hosts that do not know the message ignore it, so a plugin
can call them on any host. See [Plugins](PLUGINS.md#show-that-work-is-running).

### admin-bridge — primitives and icons

`@justflows/admin-bridge` adds `applyAdminStyles`, `button`, `field`, `pill`,
`card`, `table`, `toast`, `icon`, `iconMarkup`, `ADMIN_ICONS`,
`isAdminIconName` and `lineIconFor`. All additive; the primitive styles load
only when an app calls `applyAdminStyles()`, so existing apps look the same.
See [Plugins](PLUGINS.md#look-like-the-admin).

### SDK 1.0.0 — setup steps

`setupSteps` in the plugin manifest is additive and optional: up to three Home
checklist steps, each with a `status` route the admin calls for `{ done }`.
Hosts that do not know it ignore it. See [Plugins](PLUGINS.md#setup-steps).

### SDK 1.0.0 — sidebar badges

`badge` on an `adminMenu` item is additive and optional: a relative route path
the admin calls for `{ count, label? }`. Hosts that do not know it ignore it.
See [Plugins](PLUGINS.md#sidebar-badges).

### SDK 1.0.0 — admin Home cards and search actions

`dashboardPanels` and `adminActions` in the plugin manifest are additive and
optional (`DashboardPanelSchema`, `AdminActionSchema`, and the
`PluginDashboardPanel` and `PluginAdminAction` types are exported). Hosts that
do not know them ignore them. See [Plugins](PLUGINS.md#home-cards).

### SDK 1.13.0 — asking for the password again

Additive and optional. `PluginHttpRequest` gains `passwordConfirmed?: true`.
Older hosts have no `/api/auth/password/confirm` and never set it, so a plugin
that needs it refuses the change there instead of skipping the check. See
[Plugins](PLUGINS.md#ask-for-the-password-again-sdk-1130).

### SDK 1.13.0 — first and last name on accounts

Additive and optional. An account holds a person's real first and last name,
next to the display name other people see. Plugins read it from there instead
of keeping a copy that goes stale:

- `ctx.users.find`, `findMany`, `get` and `search` return `firstName` and
  `lastName`. An account that only has a display name answers with that name
  split at the first space.
- `ctx.users.findMany?.(userIds)` (permission `users:read`) reads up to 200
  accounts in one call, for lists. Fall back to `find` when it is absent.
- `ctx.users.updateProfile` takes `firstName` and `lastName`, for the acting
  member's own account or an account whose every role the plugin registered.
  `updateAccount` takes them for a staff member, and `create` and
  `ensureGuest` for a new account. Older hosts ignore them.
- The display name follows a changed name, unless the person shows a different
  one. A guest's always follows.
- `ctx.users.search` matches every word of the query on its own, also in the
  first and last name; it used to look for the whole query in one field.

A changed name fires `user.updated`, and the audit log records
`user.name_changed` without the name.

### SDK 1.12.0 — calling your own route on the main site

Additive and optional. `PluginCallRequest` gains `mainSite?: true`: a plugin
with `platform:tenancy` calls one of its own routes as the installation's main
site, and the handler reads the calling site from `req.site`. Older hosts
refuse a plugin calling itself (404), so treat that answer as "not available"
and fail closed. See [Plugins](PLUGINS.md#calling-a-plugin-on-another-site-sdk-1120).

### SDK 1.12.0 — sending a site's visitors elsewhere

Additive and optional. The filter `site.publicRedirect` takes an absolute
http(s) address for the request's site, and the host answers its public pages
with a 301 there. Older hosts never apply the filter, so the site's pages stay
open: do not rely on it to hide anything. See [Hooks](HOOKS.md#filters).

### SDK 1.12.0 — the visitor address

Additive and optional. `PluginHttpRequest` gains `clientIp?`: the address the
host's own rate limits use. Older hosts leave it out; a plugin that needs a
per-visitor key then has no reliable address, so skip the per-visitor part
rather than trusting `x-forwarded-for`. See
[Plugins](PLUGINS.md#revalidate-after-a-config-write).

### SDK 1.12.0 — workspace restrictions

Additive and optional. `ctx.holds` gains `restrict?`, `unrestrict?` and
`restrictions?` (`PluginWorkspaceRestriction`,
`PluginWorkspaceRestrictionInput`): a platform plugin lets a workspace prepare
but not publish, open its site or sell until a step on one of its screens is
done. `PluginWorkspaceContext` gains `restricted?`, so any plugin can stop
orders or listings there. Older hosts leave them out, so call
`ctx.holds?.restrict?.(...)`, refuse a setting that needs it when it is
absent, and treat a missing `restricted` as false. See
[Workspace restrictions](MULTISITE.md#workspace-restrictions).

### SDK 1.12.0 — larger outbound responses

`ctx.outbound.fetch` accepts `maxBytes` up to 40 MB (10 MB before), for a
product feed of tens of thousands of items. The default stays 1 MB. An older
host caps a larger ask at 10 MB and answers `too_large` above it.

### SDK 1.12.0 — health checks for every site

Additive and optional. `PluginDiagnosticCheck.allSites: true` asks the main
site's Diagnostics to run the check on every site where the plugin is active
and show one combined result that names the sites with a warning or error.
Older hosts ignore the field and run the check for the main site only, so a
plugin built against an older SDK can still set it (pass the check as a
variable typed `PluginDiagnosticCheck & { allSites: boolean }`). See
[Diagnostics](DIAGNOSTICS.md#publish-a-plugin-health-check).

### SDK 1.12.0 — member capabilities

Additive and optional. `UserCapabilityDefinition.member: true` marks a plugin
capability that ordinary accounts hold for their own use. It never makes an
account staff, so its holders keep the member sign-in, land on their account
page, and can be signed in by frontend clients. Older hosts ignore the field
and count the capability as staff, as before. See
[Permissions](PERMISSIONS.md#member-capabilities-sdk-1120).

### SDK 1.12.0 — pages built from plugin data

Additive and optional. A plugin HTTP route can answer with
`page: { title, blocks, description?, status?, template?, noindex?, canonicalPath? }`
(`PluginHttpPage`, `PluginPageBlock`). The host sanitizes the blocks, renders
them through the active theme's `page-<template>` or `page` template, and never
caches the response. Older hosts ignore the field and answer with an empty
body, so a plugin that relies on it should declare an engines range that needs
a host with SDK 1.12.0. See
[Plugins](PLUGINS.md#pages-built-from-plugin-data-sdk-1120).

A plugin HTTP route can also answer with `externalRedirect: "https://…"` to
send the visitor to another website. The host accepts only an absolute https
URL (http for loopback) without credentials, answers 302 with `no-store`, and
answers 404 for anything else. Older hosts ignore the field. See
[Plugins](PLUGINS.md#sending-a-visitor-to-another-website-sdk-1120).

The filter `search.results` (types `SearchResultGroup`, `SearchResultItem`,
`SearchResultsQuery`) lets a plugin with `content:read` add its own results,
such as products, to public site search, as a group above the page results.
Older hosts never call it. See
[Search](SEARCH.md#plugin-results-next-to-pages-sdk-1120).

### SDK 1.11.0 — guest accounts

Additive and optional. `ctx.users.ensureGuest({ email, name }, actor)` returns
the site account for that email, or makes a guest account (role `guest`, no
password, no access) for someone who booked, bought, or asked for help without
signing up (`PluginGuestInput`, `PluginGuestResult`). It needs the new manifest
permission `users:guests`, or `users:manage`. Older hosts do not have it, so
call it as `ctx.users.ensureGuest?.(…)`; older hosts also refuse a manifest
that lists `users:guests`, so declare it only together with an engines range
that needs a host with SDK 1.11.0. See [Permissions](PERMISSIONS.md).

Also additive: `ctx.users.updateAccount(target, { displayName, email, username }, actor)`
changes an account for a staff member, from a plugin screen that shows the
account (a CRM contact, say), under the same rules as **Users**: the host reads
the actor from the database and requires that they hold `users:manage` on the
site, only an administrator changes another administrator's email, nobody
changes the email or username of someone holding access they lack, and an
email or username another account uses is refused with `409` and `field`
(`PluginAccountFields`, `PluginUpdateAccountResult`). It needs the
`users:manage` manifest permission. Call it as `ctx.users.updateAccount?.(…)`.

Also additive: `email.received` (and `ctx.mail.importInbound` messages) carry
`automated: true` when a machine sent the message: an out-of-office reply, a
bounce, a mailing list, newsletter or notification. Older hosts leave it out,
so treat a missing value as mail from a person.

Also additive: numbered pages. `ctx.databases.count(table, where, { range,
contains })` returns how many rows match; `find` takes `offset` (with
`orderBy`, at most 100,000) and `contains` (every word of `text` in one of up
to 8 text `columns`, ignoring case), and `find` and `count` take `in` (up to
4 columns, each matching any of up to 500 values; an empty list matches
nothing). Older hosts have no `count` and ignore `offset`, `contains` and
`in`, so call `ctx.databases.count?.(…)` and keep a cursor
list for them. `@justflows/admin-bridge` 0.3.1 adds `pagination()` and
`pageItems()`, the admin's numbered-pages control. See
[Plugins](PLUGINS.md#numbered-pages-totals-and-search-sdk-1110).

### SDK 1.10.0 — mailbox status and import

Additive and optional. Both need `mail:hook`, and older hosts do not have
them, so call them as `ctx.mail.inboundStatus?.()` and
`ctx.mail.importInbound?.()`:

- `ctx.mail.inboundStatus()` says whether the site's mail is read from its own
  mailbox, the main site's mailbox, or not at all, and when the mailbox was
  last checked, with the error if it could not be read
  (`PluginInboundMailStatus`).
- `ctx.mail.importInbound({ before, limit })` reads mail that is already in
  the site's own mailbox, newest first, 25 at most per call, without marking
  anything read and without `email.received` (`PluginInboundMailImport`,
  `PluginImportedInboundMail`). See [Email](EMAIL.md#reading-the-mailbox-from-a-plugin).

### SDK 1.9.0 — mail thread headers

Additive and optional:

- `ctx.mail.send` and `ctx.mail.sendTemplate` take `Message-ID`,
  `In-Reply-To`, and `References` in `headers`, each holding `<id@domain>`
  message ids, so replies thread. Hosts before 1.9.0 refuse these names.
- The `email.received` event carries `fromName`, `cc`, `messageId`,
  `inReplyTo`, `references`, and `date` when the message has them. Older hosts
  leave them out, so listeners must treat them as optional. See
  [Email](EMAIL.md#thread-headers-replies).

### SDK 1.8.0 — design per email send

Additive and optional; older hosts ignore the field and use the site design:

- `ctx.mail.sendTemplate({ content: { design } })` replaces colours, font,
  width, corners, alignment, logo and footer for that send only
  (`PluginEmailDesignOverride`). See [Email](EMAIL.md).
- Email template HTML keeps safe inline styles and table layout attributes on
  every host from this release on.

### SDK 1.7.0 — mail list headers

Additive and optional; older hosts ignore the field:

- `ctx.mail.send` and `ctx.mail.sendTemplate` take `headers` with
  `List-Unsubscribe`, `List-Unsubscribe-Post`, and `List-Id`, so bulk mail
  gets one-click unsubscribe. Other names are refused. Transports registered
  with `ctx.mail.register()` receive them on `message.headers`. See
  [Email](EMAIL.md#list-headers-one-click-unsubscribe).

### SDK 1.6.0 — content type names

Additive and optional; older hosts leave it absent:

- `ctx.content.listTypes()` returns `{ slug, label, pluralLabel, labels }` for
  each content type of the site (`PluginContentTypeSummary`); `labels` holds
  the names per site language. Requires
  `content:read`. Call it as `ctx.content.listTypes?.()`.
- `contentType.created`, `contentType.updated` and `contentType.deleted`
  actions (`ContentTypeEvent`, `{ siteId, slug }`) fire after a type is
  saved or removed. Older hosts never fire them, so keep a cache TTL.
- `PluginModule.activate` documents the 30-second start-up limit hosts now
  apply; see [Plugins](PLUGINS.md#keep-activate-short).
- `ctx.holds.usedInWorkspace(tenantId, pluginId)` answers whether the plugin
  is active on a site of that one workspace, without opening every site.
  Call it as `ctx.holds?.usedInWorkspace?.(...)`.

### SDK 1.5.0 — workspace plugin holds, network routes and pages, audit

All additive and optional; older hosts ignore them and leave the new context
members absent:

- `ctx.holds` (`PluginHoldsApi`: `list`, `set`, `clear`, `workspacesUsing`;
  `PluginHold`, `PluginHoldInput`, `EVERY_WORKSPACE`). Requires
  `platform:tenancy`, runs only on the main site, and is refused for agents
  and API keys.
- `ctx.audit.log({ event, target, detail, actorId, outcome })`
  (`PluginAuditApi`) writes a `plugin.event` row to the host audit log.
- `PluginHttpRouteOptions.network` (needs `platform:network`; cannot be
  combined with `mcp`) and `PluginHttpRequest.site` on such routes.
- `adminMenu[].network` (needs `platform:network`) and the `platform` menu
  domain. An older host files a `platform` item under `extensions`.
- `dashboardPanels[].network` (needs `platform:network`): the Home card is
  also on every other site. `dashboardPanels[].placement: "top"`: the card
  leads Home and stays hidden until its app shows it with
  `bridge.setVisible(true)` (admin bridge 0.3.0). An older host shows it as an
  ordinary card on the main site only.
- `PluginHttpSession.platformOperator`, true only for a platform operator on
  the main site.
- `PluginWorkspace.createdAt` and `PluginWorkspace.root` on
  `ctx.tenancy.listWorkspaces()`.

See [Multisite](MULTISITE.md#workspace-plugin-holds).

### SDK 1.4.1 — the site's primary address

Additive: `ctx.tenancy.current()` carries `primaryHostname`, the site's
primary address as stored, when it has an active one. `hostname` stays the
host the request arrived on (a subdomain or a custom domain). Build addresses
that leave the site, such as search engine pings, feeds and email links, from
`primaryHostname`, else `hostname`; never from `APP_URL`, the installation's
own address. Optional on the type, absent on older hosts. See
[Multisite](MULTISITE.md).

### SDK 1.4.0 — sitemap, robots.txt, noindex and paging

All additive:

- `seo.sitemapEntries` (`SitemapEntry[]`: `path`, `lastmod`, `alternates`,
  `locale`, `type`), `seo.sitemapSplit` (`SitemapSplit`: `"none"`,
  `"locale"`, `"type"`) and `seo.robotsTxt` (the body of `/robots.txt`).
  `seo.sitemapPaths` keeps its `string[]` shape, so existing handlers work as
  before. `SitemapEntry` and `SitemapSplit` are exported.
- `PublicPageContext.noindex` is true on an entry set to **Don't index**, by
  itself or by its content type.
- `ctx.content.listPublished({ after })` reads the next page: pass the `id` of
  the last entry of the previous page. A page shorter than `limit` is the last
  one. The 200-entry cap per call stays.
- Entries from `ctx.content.listPublished` and `getPublished` carry `path`,
  the public permalink as a site-root path (language prefix and permalink
  structure included). Use it instead of building `/<slug>` yourself. They
  also carry `noindex: true` when the entry is set to Don't index, by itself
  or by its type, and `listPublished({ ids })` reads just the entries named,
  such as the one a `content.published` event gives.
- `ctx.i18n.privacyPolicy(locale?)` returns the page the site marked as its
  privacy policy, in that language, so a plugin can link it next to a consent
  checkbox (justflows-ce#371). Optional on the type.
- `ctx.content.ensurePage({ indexing })` sets a plugin page to `index` or
  `noindex`, on insert and on an existing page whose owner made no choice
  yet. Use `noindex` for pages only reached through a form or a link in email.

Hosts before this version do not call the new filters and ignore `after`, so
a plugin that pages should stop when a page repeats the previous one. See
[Hooks](HOOKS.md).

### SDK 1.3.0 — refuse a content delete

`content.deleteReason` is additive. The host seeds it with `""` when the editor
loads an entry. A plugin returns a sentence to disable Delete and show that
sentence. Cancel `content.beforeDelete` with the same sentence so the API
refuses the delete. Hosts before this version do not call the filter. See
[Hooks](HOOKS.md).

### SDK 1.2.0 — plugin registry listing fields

`registry.category`, `registry.tags`, and `registry.screenshots` are additive
and optional on the install schema, so a package published before they were
written still installs. `beta` stays optional on that schema for the same
reason. A plugin author must still write every key: `justflows check` (JF-M012)
fails when one is missing. `REQUIRED_REGISTRY_FIELDS` lists those keys.
See [Plugins](PLUGINS.md#two-install-paths).

### SDK 1.2.0 — send a registered email template

`ctx.mail.sendTemplate` is additive. It sends a template the calling plugin
registered, wrapped in the site design, and needs `mail:send`. The key must
start with the plugin id. `content` replaces the subject, preheader, HTML, or
plain text for that send only. A disabled template is not sent. Hosts from
before this method do not provide it. `PluginTemplateMail` and
`PluginTemplateMailContent` are exported. See [Email](EMAIL.md).

### SDK 1.0.0 — hreflang filter

The `html.alternates` filter and the `HtmlAlternate` type are additive. Pages
without a handler print the host's own hreflang links, which are now absolute
URLs built from each translation's permalink. See
[Hooks](HOOKS.md).

### SDK 1.0.0 — inline-editable block fields

`PluginBlockDefinition.inline` is optional and additive. It lists the props an
author may edit directly on the builder canvas, such as
`{ title: { mode: "plain", maxLength: 80 } }`. Mark the element that shows the
prop with `data-jf-inline="title"` in `render`. Plugin fields are plain text: a
declared `rich` mode is treated as `plain`, and `render` must keep escaping the
value. Blocks without `inline` behave as before. See
[Blocks](BLOCKS.md#editing-text-on-the-canvas).

### SDK 1.0.0 — block editor contract

`PluginBlockDefinition` takes optional `apiVersion`, `keywords`, `parents`,
`defaults`, `deprecated`, `actions`, `preview`, `supports` and `migrations`
fields, and `BLOCK_API_VERSION` (1) is exported. All are additive; blocks
without them behave as before. A block that declares an `apiVersion` the host
does not support, or migrations that skip a version, is refused at activation.
The members of `PluginBlockDefinition`, `PluginBlockField` and `BlockPattern`
are now recorded in `packages/sdk/api-contracts.json`, and removing one or
making one required fails `pnpm sdk:api:check`. See
[Block editor contract](BLOCK-CONTRACT.md).

### SDK 1.0.0 — reserved `document-history` API namespace

Core now serves `/api/document-history` (version history of the header, footer,
widget areas, and template overrides), so `document-history` is reserved and
`apiNamespace` rejects it. A plugin that declared that namespace must pick
another before upgrading.

### SDK 1.0.0 — pattern block editor metadata

`PatternBlock` takes an optional `editor` object (`label`, `lock`) that holds
navigator labels and locks. `PatternBlockEditorMetaSchema` and the
`PatternBlockEditorMeta` type are exported. Unknown keys inside `editor` are
rejected, like the rest of a pattern block. Existing patterns are unaffected. See
[Builder document architecture](BUILDER-DOCUMENT.md).

### SDK 1.0.0 — search

`SearchBackend`, `SearchDocument`, and the permission-gated `search.backend`
filter are additive. Existing plugins and themes continue to use database
search without implementing anything. See [Search](SEARCH.md).

### SDK 0.1.9 — cache stores

`CacheStore`, `CacheStoreDefinition`, `CacheStoreStatus`,
`cacheKeyMatchesPrefix`, `isSiteScopedCacheKey`, the `cache:store` permission,
and the optional `ctx.cache.registerStore` are additive. Existing plugins are
unaffected; feature-detect `registerStore` before calling it. See
[Cache — Plugin cache stores](CACHE.md#plugin-cache-stores).

### SDK 1.0.0 — comment spam

`SpamCheckBackend`, `SpamCheckInput`, `SpamCheckResult`, and the
permission-gated `comments.spamBackend` filter are additive. Existing plugins
and themes continue to use the host's local heuristic scoring without
implementing anything. See [Hooks: Comment spam backend filter](HOOKS.md#comment-spam-backend-filter).

### SDK 1.0.0 — plugin pages, settings, and block images

All additive; existing plugins are unaffected.

- `adminMenu[].labels` (per-locale menu labels) and `adminMenu[].roles` (roles
  that may open the page). `labelKey` is looked up in the plugin's own
  `adminApp.locales` catalogs before core's.
- The `plugin.settings.schema` filter narrows a plugin's settings form per site.
- `ctx.network.site(siteId?)` returns one live site and its public URL from any site.
- `ctx.users.sendPasswordSetup(target, actor)` (permission `users:manage`; only users
  holding a role the plugin registered) emails a three-day set-password link.
- `ctx.users.delete(target, actor)` (permission `users:manage`; only users whose every role the
  plugin registered) deletes an account the plugin is wholly responsible for, such as demo data.
- `ctx.users.find` / `get` return `birthDate` (`YYYY-MM-DD` or null) when the member gave one.
- `ctx.users.updateProfile(target, { birthDate }, actor)` (permission `users:manage`; only the acting
  member's own account, or an account whose every role the plugin registered) keeps a value on the
  account instead of in the plugin; audited without the value, fires `user.updated`.
- `ctx.outbound.fetch(url, request?)` (permission `network:outbound`; absent without it
  and on older hosts) makes SSRF-guarded HTTP requests and returns failures as values.
- `ctx.captcha.verify` without an action expects the plugin's own name.
- Block fields of type `images`; for `media` and `images` fields the host adds a
  `responsive` prop. `escapeHtml`, `sanitizeMediaSrc`, `safeMediaSrc`,
  `sanitizeSizes`, `sanitizeSrcset`, `renderResponsiveImage`,
  `applyResponsiveProp`, and the `ResponsiveImageInput`, `ResponsiveImageProp`,
  and `ResponsiveSource` types are exported.
- `PluginSettingsField` and `PluginNetworkSiteAddress` types are exported.
- The `html.title`, `html.canonical`, and `site.identity` filters, and a richer
  `html.head` context (`PublicPageContext`: content type and fields,
  description, canonical URL, share image, origin, and `indexable`).
- `editorPanels` in the plugin manifest adds content editor sections. A panel is either saved fields or an embedded admin screen for the entry being edited.
  (`EditorPanelSchema`, `EditorPanelFieldSchema`, `LocalizedTextSchema`, and the
  `PluginEditorPanel` and `LocalizedText` types are exported).
- `workspacePanels` in the plugin manifest adds Platform → Workspace cards
  (`WorkspacePanelSchema`, `PluginWorkspacePanel`). The admin bridge context
  carries `workspaceId` for them.
- The `plugin` menu domain gives a plugin its own sidebar section, named by
  `adminSection` (`AdminSectionSchema`, `PluginAdminSection`).
- `adminMenu[].domain` no longer lists `helpdesk` or `files`. A domain the host
  does not know parses as `extensions` instead of failing, so a manifest that
  still names one activates with its pages under Extensions. Move those pages
  to the `plugin` domain.
- `ctx.ai.complete` takes an optional `system`: the plugin's own role for the
  assistant. The host always adds that the text is data, not instructions.
- The `staticExport.formAction` context `endpoint` is `"comments"` or any
  string a plugin passes.
- `hostCooperative` is no longer part of the manifest schema. Manifests that
  still declare it parse as before; the field is dropped.

### SDK `0.1.6` — additive

- `ctx.content.listPublished(query?)` returns published entries (`type`, `slug`,
  `locale`, `fields`, `authorId` / `authorName`, dates). Requires `content:read`;
  scheduled and expired entries are excluded unless `includeScheduled` is set.
- `ctx.i18n.defaultLocale()` and `ctx.i18n.locales()` expose the site's locale
  configuration read-only (no permission).
- The `html.head` filter context gains `locale` (the current page's content
  locale). Existing handlers that ignore it are unaffected.
- A plugin manifest may declare `hostCooperative: true`. Since the release
  that moved SEO output into the SEO plugin, the host activates every plugin
  the same way and ignores this field.

Authenticated plugin HTTP requests expose additive `session.capabilities` and
`session.scopes` fields. They describe the user's effective access after custom
role, grants, denies, and resource constraints. Existing role names remain
supported, but new authorization code should use these capability contracts.

Plugins register their own user-facing capabilities through
`ctx.capabilities.register()`. Registrations live only while the plugin is
active and are the source for role-editor choices and effective policy
validation; this keeps core domain-agnostic.

## Deprecation cycle

1. Mark the public symbol or field `@deprecated`, document its replacement, and
   keep the old behavior working throughout the current major line.
2. Record the deprecation under the SDK subsection of `CHANGELOG.md` and in the
   migration guidance for extension authors.
3. Keep the deprecated contract for at least one minor release before removal.
4. Remove it only in the next major release, with an explicit migration note.

Security fixes may require a faster change. When compatibility cannot safely be
preserved, the release notes must identify the exception and the supported
migration path.

## SDK changelog and API gate

Every SDK- or extension-manifest-facing addition, deprecation, behavior change,
or removal gets a clearly labelled **SDK** bullet in `CHANGELOG.md`.
Public-roadmap work links its matching issue.

`packages/sdk/api-surface.json` is the reviewed export snapshot. CI runs
`pnpm sdk:api:check`; deleting or renaming a public export fails the check.
Intentional additive exports are recorded with `pnpm sdk:api:update`. Do not
update the snapshot to hide a removal that has not completed the deprecation
cycle.
