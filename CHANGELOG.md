# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- **Plugins can ask for the password again** ([#442](https://github.com/JustFlows/justflows-ce/issues/442)). Before a sensitive change, such as a payout account, a plugin can have Justflows check the password once more. The plugin only hears that it was confirmed and never gets the password.
- **Passkeys on a separate frontend** ([#438](https://github.com/JustFlows/justflows-ce/issues/438)). Shoppers of a frontend with a frontend client key could not use passkeys there. The frontend's server can now use the existing passkey routes: sign in with a passkey, use it as the second factor after the password, and add, rename and remove passkeys. They belong to the address of the key's account page, or to a configured RP ID that covers it. A staff passkey is refused like an unknown one. The passkey routes' refusals now carry a `code`. See [Headless frontends](docs/AUTH.md#headless-frontends-frontend-clients).
- **First and last name on accounts** ([#437](https://github.com/JustFlows/justflows-ce/issues/437)). An account now holds a person's real first and last name, next to the display name other people see, so plugins can read it from one place instead of keeping a copy that goes stale. Administrators set it on the user's page under **Users**, and the search there finds people by it. The display name follows a changed name, unless the person shows a different one. Plugins get the name from `ctx.users`, can change it for the signed-in person, and can read up to 200 accounts in one call (SDK 1.13.0). Existing accounts keep their display name. See [Account](docs/ACCOUNT.md).
- **A separate frontend can keep an active shopper signed in** ([#436](https://github.com/JustFlows/justflows-ce/issues/436)). A shopper signed in through a frontend client key was signed out after 14 days, even when they were using the site. The frontend's server can now renew the token with `POST /api/auth/frontend/renew`, for another 14 days each time and up to 90 days after signing in. Signing out, changing the password or revoking the device still ends the session at once. Sessions on the Justflows site itself, the admin included, keep their 14 days. See [docs/AUTH.md](docs/AUTH.md#headless-frontends-frontend-clients).
- **A separate frontend can recognise someone who is already signed in** ([#435](https://github.com/JustFlows/justflows-ce/issues/435)). A headless frontend with a frontend client key can take over the session a browser already has on the Justflows site, through a one-time code, instead of asking the person to sign in again. Both sides share one session, so signing out on either ends both. Staff are recognised only when **Recognise staff** is on for the key (**Settings → API**), and then only identified: the frontend sees their role and capabilities, and can never act with their rights. See [docs/AUTH.md](docs/AUTH.md#headless-frontends-frontend-clients).
- **Updates for signed plugins that are not listed in the Marketplace.** A plugin installed by uploading its `.jfpkg` with its `.jfpkg.sig` could not be updated from the admin when it was unlisted, because the update check only looked at the public catalogue. The check now also asks the registry about each installed plugin that is missing there, and proves the installation with the version and signature of the installed release. Newer releases then show the normal **Update** button and can update automatically. The plugin stays hidden from sites that do not have it. Plugins installed without a Marketplace signature are never asked about. See [Packaging](docs/PACKAGING.md).

### Fixed

- **A new guest account no longer fails when its generated username is taken** ([#440](https://github.com/JustFlows/justflows-ce/issues/440)). A guest's username is the first part of the email with a random ending. On a site with thousands of guests that share the same first part, such as `info@`, two could get the same ending, and the second account was not made. Justflows now tries another username.
- **Plugins get the language a separate frontend sends** ([#441](https://github.com/JustFlows/justflows-ce/issues/441)). Justflows removed `X-Justflows-Shopper-Locale` before a plugin got the request, so a checkout from a Dutch storefront on an English site was kept as English, with English payment method names.
- **`tar` is updated to 8.2.3.** Version 8.0.4, used by the tests of `@justflows/installer`, has high advisories. Package extraction uses Justflows' own archive reader.
- **Dropped requests no longer log a rate limiter error** ([#439](https://github.com/JustFlows/justflows-ce/issues/439)). When a browser dropped a request early, for example on a refresh, the server could log `ERR_INVALID_ARG_TYPE` because the client's address was gone by the time the rate limiter needed it. The address is now kept for the whole request.
- **Uploading a plugin on a development server no longer ends in "Failed to fetch".** `pnpm dev` watched the files of installed plugins, so replacing a running plugin restarted the server before it could answer the upload, although the plugin was installed. The dev server now ignores `packages-installed/`. Production servers were not affected.
- **Plugins can create a workspace in the database chosen for new workspaces** ([#434](https://github.com/JustFlows/justflows-ce/issues/434)). Only the public signup used the separate database chosen under **Platform**; a workspace made by a plugin ended up in the installation database. A plugin now asks for it with `databaseMode: "separate"` and no `database`, and never sees the connection. See [Multisite](docs/MULTISITE.md).

## [1.5.3]

### Fixed

- **A plugin's own database reuses its connections** ([#430](https://github.com/JustFlows/justflows-ce/issues/430)). Every read or write of a plugin set up with a separate database opened and closed a connection, which was many times slower than the query itself and had no upper limit, so a busy shop could use up the database server's connections. Each server process now keeps a pool of at most 10 connections per plugin database (`PLUGIN_DATABASE_POOL_MAX`, 1 to 100), and further calls wait for a free one. See [Plugins](docs/PLUGINS.md).
- **A plugin's own database works for every site** ([#431](https://github.com/JustFlows/justflows-ce/issues/431)). With multisite on, only the main site used the separate database chosen for a plugin; other sites looked for its tables in the core databases and were told the main site had to set the plugin up first. The chosen database now holds the plugin's rows of every site, workspaces with their own database included, each row under its own site. Sites that already have rows in the core databases keep them there, and those tables now get plugin upgrades too. Naming another database is refused while other sites still have rows in the current one. Backups, restores and deleting a plugin follow the same rule. See [Plugins](docs/PLUGINS.md).
- **Plugin tables in a workspace database added later** ([#431](https://github.com/JustFlows/justflows-ce/issues/431)). A workspace whose database was created after the main site set a plugin up can now activate it; its tables are created then.

## [1.5.2]

### Fixed

- **Publishing works on PostgreSQL with multisite on** ([#427](https://github.com/JustFlows/justflows-ce/issues/427)). Every publish failed with a server error, because the check for a workspace restriction compared a UUID column with a text column, which PostgreSQL refuses. MySQL and MariaDB were not affected.

## [1.5.1]

### Added

- **Upload a plugin together with its Marketplace signature.** **Plugins → Manage plugins** takes a `.jfpkg` and its `.jfpkg.sig` selected or dropped together, so a signed plugin that is not listed in the Marketplace, including one with a closed license, can be installed and updated by hand. The upload used to check every package without a signature, so a closed-license plugin was always refused there. The signature must match the package's id, version, publisher and digest; one that does not match is refused even when the digest is pinned or unsigned packages are allowed. It is kept with the package, so a backup restore can verify it again. See [Packaging](docs/PACKAGING.md).

### Changed

- **CodeQL also analyzes `developers` on push.** justflows-ce publishes through pull requests into `developers`, and code scanning compares a pull request with the latest analysis of its base. That base is now analyzed on every push, so a publish pull request shows only the alerts it really adds. `main` is still analyzed on push.

### Fixed

- **The setup page is no longer reachable after installation** ([#423](https://github.com/JustFlows/justflows-ce/issues/423)). An installed site still answered `GET /install` with the setup page: the bootstrap wrapper (`server.js`) sent it before the app's install guard ran, and the app registered its own `/install` route ahead of that guard. Once installed, `/install` and the install API routes the app does not need after setup now answer `404`. They used to redirect to the admin path, which revealed a moved admin path to anyone who requested `/install` or `/api/install`. The install API already refused a second install. The setup page and `/api/healthz` are sent with `Cache-Control: no-store`, so a CDN that caches responses without that header no longer keeps serving the setup page or an old install state.
- **Tighter handling of a few inputs.** The site address in the install email and custom-code origins are trimmed in linear time, page header overrides ignore keys that are not locale names, and the admin bridge's `iconMarkup` writes only its own icon paths and a whole-number size, whatever a plain JavaScript caller passes.

## [1.5.0]

### Added

- **Plugin routes get the visitor address** (SDK 1.12.0). `PluginHttpRequest.clientIp` is the address the host's own rate limits use: the connecting address, the one a trusted proxy reported, or the shopper address a frontend client sent. Plugins can key per-visitor limits and de-duplication on it instead of an `X-Forwarded-For` header any client can set. Sandboxed plugins get it too. See [Plugins](docs/PLUGINS.md#revalidate-after-a-config-write).
- **A plugin can send a site's visitors to another address (SDK 1.12.0)** ([#419](https://github.com/JustFlows/justflows-ce/issues/419)). A platform plugin could only restrict a whole workspace or ask the owner to make a site private, which also closed its member pages and could be undone by the site's staff. The new filter `site.publicRedirect` (seeded with `null`, context `{ siteId, tenantId, rootSite, path }` from the host) lets a plugin return an absolute http(s) address, and the site's visitors are sent there with a 301 before any public page, the sitemap or the PWA files are served. The admin (also on a moved admin path), `/api`, `/ext`, `/.well-known`, uploads, theme and plugin assets, account pages and previews are never redirected, and signed-in administrators and editors still see the site. An address with credentials or that is not absolute http(s) is ignored. Registered as `{ network: true }` from the main site, it decides for every site. Nothing listening costs one lookup. See [Hooks](docs/HOOKS.md#filters).
- **Remove accounts that never confirmed their email** ([#415](https://github.com/JustFlows/justflows-ce/issues/415)). With **Members confirm their email before they can sign in** on, **Settings → General → Membership → Remove unconfirmed accounts after (days)** (setting `members_remove_unconfirmed_days`, 1 to 365, default 0 which keeps them) removes accounts that never used their confirmation link that many days after they signed up. The daily core job `auth.purge-unconfirmed` removes up to 200 accounts per site a run, oldest first. Staff, accounts that ever signed in, and accounts made by an administrator, a plugin, a guest checkout or a social sign-in are never removed. Each removal is audited as `user.deleted` and announced to plugins as `user.deleted`. See [Removing accounts that never confirmed](docs/AUTH.md#removing-accounts-that-never-confirmed).
- **Members can be asked to confirm their email before they sign in** ([#413](https://github.com/JustFlows/justflows-ce/issues/413)). Self-registration signed a new member in at once, so anyone could create an account with someone else's address, and account and order emails then went to a person who never signed up. **Settings → General → Membership → Members confirm their email before they can sign in** (off by default) makes registration mail a single-use link instead of signing in, also through a frontend client, whose link goes to its account page (`action=confirm-email`). Sign-in with the right password answers `403` `email_unconfirmed` until the link is used, and the sign-in page offers a new link (`POST /api/auth/email/confirm/resend`). Confirming (`POST /api/auth/email/confirm`) never signs anyone in, so a mail scanner that opens the link gains nothing; a password reset link also confirms the address. Existing accounts, accounts made by an administrator or a plugin, guests and social or SSO sign-ins are never held back. **Settings → Emails** has a new default **Confirm your registration** email next to **Account created**, which is now sent once the address is confirmed. **Users** marks accounts that have not confirmed yet as **Unconfirmed**, can show only those (**Only unconfirmed accounts**, `GET /api/users?unconfirmed=1`), and a user's page shows when the link was sent or when the address was confirmed. If the confirm email cannot be sent, registration answers `503` `confirmation_not_sent` and the account stays unconfirmed. Migration 0077 adds `email_confirmations`, which travels with site backups; migration 0078 adds `users.email_confirmed_at`.
- **Public read-only MCP tools** ([#177](https://github.com/JustFlows/plugin-registry-service/issues/177)). A plugin can mark the MCP tool of a GET route `public: true` (SDK 1.12.0). Where a site turns on **Settings → API → Offer public read-only tools without sign-in** (setting `mcp_public_enabled`, off by default, needs MCP on), AI assistants can list and call those tools at the new endpoint `/api/mcp/public` without a key, token or OAuth. Every call there runs as a guest (`req.session` null), so it cannot read personal data or act for anyone; any other tool is answered as unknown, and there are no resources or prompts. Calls are limited per client address (**Public tool rate limit**, setting `mcp_public_rate_limit`, default 30 a minute), and a route's own rate limit applies per address too. A `publicApi` route can now be a tool when the tool is public; it is offered only while the site's public API is **Public**. A public tool is always read-only: a non-GET route or `readOnlyHint: false` is refused when the route is registered. `/api/mcp` itself is unchanged. See [Public read-only tools](docs/AI.md#public-read-only-tools).
- **Social sign-in for members** ([#175](https://github.com/JustFlows/plugin-registry-service/issues/175)). Members can sign in on the site's own sign-in and registration pages with **Continue with Google** or **Continue with Apple**. Each provider is set up under **Settings → Security → Sign-in → Social sign-in for members** with its client ID and secret (Google), or Services ID, team ID, key ID and `.p8` key (Apple; the site signs Apple's client secret itself), and the redirect URI shown there. **Create a member account on first sign-in** lets a new person create an account this way, with the default role; a guest account with the verified email becomes theirs. An email never links an existing account: its owner signs in and connects the provider from the new **Connected accounts** panel on the account page, where it can also be disconnected. Staff accounts are never signed in this way, and an account with its own authenticator app or passkey is asked for it first. Settings are stored per site as `members.socialLogin`; new audit events `security.social_sign_in_changed` and `auth.identity_link_failed`. See [Social sign-in for members](docs/AUTH.md#social-sign-in-for-members).
- **Jobs-only and web-only processes, and cron that runs once** ([#174](https://github.com/JustFlows/plugin-registry-service/issues/174)). `JF_PROCESS_ROLE=jobs node server.js` starts a process that loads the app, runs background jobs and listens on no port; `JF_PROCESS_ROLE=web` makes a process serve requests only, leaving every scheduled and queued job to a jobs process. Unset (or `all`), a process does both, as before. Each cron slot is now claimed in the new control-database table `job_cron_claims` (migration `0076_job_cron_claims`) before it runs, so a scheduled job runs once per slot however many processes run jobs; runs asked for by hand are never claimed, and a slot whose claim fails is skipped. On a web-only process a WordPress import is queued (job `core:wordpress-import`) for a jobs process on the same machine instead of running in the web process, so large imports no longer slow the site. A jobs process stops on `SIGTERM` after running jobs end (up to 30 seconds). Diagnostics shows **In a jobs process** for the job scheduler on a web-only process. `@justflows/jobs` gains a `claim` option for `JobScheduler` and `cronSlotKey`. See `docs/BACKGROUND-JOBS.md`.
- **One registry for site feature switches, and MCP hides switched-off tools** ([#408](https://github.com/JustFlows/justflows-ce/issues/408)). Each `feature.*` switch is now declared once with its admin screens and its admin and management API routes; the menu, one guard for the whole admin API, the management API and MCP read it, so a switch can no longer cover one of them and miss another. MCP `tools/list` and the assistant leave out the tools of a feature that is off, instead of listing them and refusing the call. The menu and `/api/auth/me` (`disabledPaths`, `disabledFeatures`) now use the limit after the `quota.effectiveLimit` filter, as the checks do, so a feature a plugin turns off through that filter disappears from the menu too. See [Limits](docs/MULTISITE.md#limits).
- **Feature switches for the website builder** ([#408](https://github.com/JustFlows/justflows-ce/issues/408)). New website switches for Pages, Posts, the built-in Account and Sign-in types, and each content type (`feature.contentType.<slug>`), the content type builder, categories and tags, themes, the customizer and templates, widgets, menus, patterns and reusable blocks, the cookie banner, the sections of General settings (`feature.mail`, `feature.mailLog`, `feature.membership`, `feature.siteVisibility`, `feature.searchEngines`, `feature.reading`, `feature.deleteWebsite`: the section is hidden, settings search leaves it out, and its fields keep their values; the comment sections now hide too while `feature.comments` is off), and data requests (`feature.dataRequests`: the Data requests screen and its API; members then cannot file a removal request, and a user's personal data export and removal stay). A switched-off content type leaves the content list and the type pickers, and its entries cannot be created, changed or published. Where other screens read the same data, such as menus in the page builder, a switch covers changes only. A request under more than one switch needs all of them on, and an admin path ending in `$` hides that screen only, so the theme list can go while the customizer stays. See [Limits](docs/MULTISITE.md#limits).
- **Workspace feature holds** ([#408](https://github.com/JustFlows/justflows-ce/issues/408)). A plugin with `platform:tenancy` on the main site can hold a website feature off for every site of a workspace, sites created later included, with `ctx.holds.setFeature`, `clearFeature` and `featureHolds` (SDK 1.12.0). A feature is off while any hold or its stored limit says so, so holds never overwrite plan values, and each plugin lifts only its own. Operators see them under Platform → Workspaces → Feature holds. `ctx.quotas.meters()` lists the new website switches with their labels, so a plugin can offer them as settings. New migration `0075_workspace_feature_holds`. See [Multisite](docs/MULTISITE.md).
- **Plugins can activate other plugins in a workspace** ([#408](https://github.com/JustFlows/justflows-ce/issues/408)). A plugin with `platform:tenancy` on the main site can activate a plugin on every active site of a workspace with `ctx.holds.activateIn` (SDK 1.12.0), such as a marketplace giving every merchant workspace its shop, and list the plugins it may activate with `ctx.holds.availablePlugins` (installed on the main site with **Allow on other sites** on). Each site gets the same checks as an administrator's activation, run as that site; refusals are reported per site, `exceptSiteIds` leaves sites alone, and each activation is audited as done by that plugin. See [Plugins](docs/PLUGINS.md).
- **Public website switch** ([#408](https://github.com/JustFlows/justflows-ce/issues/408)). `feature.publicTheme` switches off a site's themed pages for visitors, for sites a headless frontend shows instead: pages, archives, search, sitemaps and preview links answer the 404 page, and exported static pages are not served. Plugin routes stay open, so a plugin's own pages keep working, and administrators and editors still see the site. Switching it purges the site's pages at the CDN. See [Limits](docs/MULTISITE.md#limits).
- **The admin server redirects switched-off screens** ([#408](https://github.com/JustFlows/justflows-ce/issues/408)). A full page load of an admin screen the website switched off, such as a bookmark, now goes to the admin home from the server, as the app already did after a click, so the screen is never rendered. See [Limits](docs/MULTISITE.md#limits).
- **Webhooks for menu changes (SDK 1.12.0).** A headless frontend that caches the site's menus had no way to hear about a menu edit, so the change showed only when its cache expired. Core now sends `menu.created`, `menu.updated` and `menu.deleted` (`{ siteId, slug }`) as webhook events and plugin actions, from every place a menu is written: the admin, the management API, MCP, imports and a restore from the trash. Saving a draft sends nothing; publishing it sends `menu.updated`. They are in the event catalog and on the Webhooks screen. See [Webhooks](docs/WEBHOOKS.md#events) (#407).
- **Headless frontends can sign shoppers in.** A separate frontend that calls Justflows only from its own server could not act for a shopper: the session cookie and CSRF token belong to the Justflows host. An API key can now be a **frontend client** (tick it under **Admin → Settings → API → Create key**). Its server signs a shopper in through `POST /api/auth/login` with `Authorization: Bearer jfk_…` and gets a shopper token (`jfs_…`) instead of a cookie; with `X-Justflows-Shopper` on later calls, the request runs as that shopper wherever a session cookie works, such as Shop's basket, checkout, orders, returns and account, without CSRF. Without it the request runs as a guest. The token is a normal device session (14 days, listed and revocable by the shopper), works only with its own key and never as a cookie, and stops working when the account becomes staff; staff accounts get the wrong-password answer. A frontend client key holds `content:read` only (so it is also the read token), must list its server's IP addresses, is refused from a browser, and is never a management key: the management API, MCP and plugin staff routes refuse it. `X-Justflows-Shopper-IP` gives per-address limits and the audit log the shopper's address; the key's allowlist still checks the server's. An address with 60 refused requests in a minute gets `429` before its key is looked up; accepted requests never count. New columns `api_keys.frontend_shoppers` (migration 0073) and `api_keys.frontend_account_url` (migration 0074). See [Headless frontends](docs/AUTH.md#headless-frontends-frontend-clients).
- **Headless frontends can register shoppers and reset passwords, with email links to their own pages.** A frontend client key names its **account page address** (required). Every email sent while its request is handled links there instead of to this site, plugin emails during that request included: password reset (`?action=reset-password&token=…`), setting a first password when a guest account is claimed (`?action=set-password&token=…`) and the account-created email (`?action=sign-in`). `POST /api/auth/register` with the key signs the new shopper in with a shopper token instead of a cookie, after the same open-registration, form-token, CAPTCHA and limit checks; it is closed when new accounts would get a staff role. Forgot, verify and reset work with the key and only ever serve members. See [Emails for a frontend](docs/AUTH.md#emails-for-a-frontend).
- **Plugin routes know the frontend a shopper uses (SDK 1.12.0).** Emails sent during a frontend client's request already link to its account page, but a plugin that emails later, from a job, could not know that page. Plugin routes now get `req.frontend.accountUrl` when a frontend client made the request, so a plugin can store it with the record that later sends the email. Absent for other requests. See [Emails for a frontend](docs/AUTH.md#emails-for-a-frontend).
- **An OpenAPI document for the auth routes.** A headless frontend had to read the docs to type its sign-in, registration and password calls: no OpenAPI document listed `/api/auth`. `GET /api/auth/openapi.json` now describes the routes a frontend client's server calls (sign-in, sign-out, the signed-in shopper, registration, changing, forgetting and resetting a password), with their bodies, answers, the `X-Justflows-Shopper*` headers and the frontend client key. It needs no key. See [Headless frontends](docs/AUTH.md#headless-frontends-frontend-clients).
- **The public content API can be restricted to your own frontend** ([#406](https://github.com/JustFlows/justflows-ce/issues/406)). **Admin → Settings → API → Public content API** has three modes: **Off**, **Restricted** and **Public**. Restricted answers only callers that send a read token (an API key holding `content:read`, as `Authorization: Bearer jfk_…`), optionally only from listed addresses or CIDR ranges (IPv4 and IPv6). Anyone else gets the same 404 as Off. Staff sessions keep working, for preview. A read token counts against its own rate limit (the key's, else a site default of 600 a minute), not the shared per-address one, so a frontend server is not throttled. The browser origins CORS allows can now be listed (default `*`, as before); the settings say this is not access control. Plugin routes registered with `publicApi: true` (SDK) follow the same policy. Sites keep their current state, and an older client switching the API "on" never opens a restricted API. API keys' own allowed-IP lists now accept CIDR ranges too. Every change is audited (`public_api.mode_changed`, `public_api.allowed_ips_changed`, `public_api.allowed_origins_changed`, `public_api.rate_limit_changed`). See [Public content API](docs/PUBLIC-API.md).
- **A plugin can send a webhook event to another site (SDK 1.12.0)** ([#410](https://github.com/JustFlows/justflows-ce/issues/410)). Plugins could only send webhook events from the site they run on, so a platform plugin on the main site could not notify a workspace's own owners. From the main site, a plugin with `platform:tenancy` can now emit a durable event on any active site with `ctx.hooks.emit(name, payload, { durable: true, siteId })`: that site's webhook endpoints get it, with their own signing, retries and delivery log, and its listeners run. A step into another workspace is written to the main site's audit log. It throws without `durable: true` or the permission, from another site, for a site that is missing or suspended, and on older hosts. A `{ network: true }` filter on `webhook.eventTypes` lists the event on every site's Webhooks screen. See [Durable outbound plugin events](docs/PLUGINS.md#on-another-site-sdk-1120).
- **A plugin can call its own route on the main site (SDK 1.12.0).** `ctx.plugins.call(ownId, { method, path, mainSite: true })` runs one of the calling plugin's own routes as the installation's main site, from any site, for a plugin with `platform:tenancy`. The route's handler gets `req.site`, the calling site and its workspace as the host knows them, so the main site can act for that workspace only (Shop uses it to take a workspace's own-shop payments through the platform's payment account). Not with `siteId`, and refused when an AI agent, API key or connected app is behind the work; a plugin calling itself without `mainSite` is still refused. See [Calling a plugin on another site](docs/PLUGINS.md#calling-a-plugin-on-another-site-sdk-1120).
- **A platform plugin can restrict a workspace until a step is done (SDK 1.12.0).** A plugin with `platform:tenancy` on the main site calls `ctx.holds.restrict({ tenantId, adminPath, reason })`, for example until a workspace's owner is verified; `unrestrict(tenantId)` lifts it and `restrictions()` lists its own. A restricted workspace's staff keep the whole admin to build and fill their sites, with a notice linking to the plugin's screen, but nothing goes public: publishing and scheduling content are refused (`403 workspace_restricted`, and a due scheduled entry waits until the restriction lifts), visitors of its sites see the coming-soon page, and `ctx.tenancy.current().restricted` is true there so plugins stop orders and listings. The main site's workspace is never restricted. One restriction per workspace, stored in the new table `workspace_restrictions` (migration 0072) and dropped with a purged workspace. See [Workspace restrictions](docs/MULTISITE.md#workspace-restrictions).
- **Plugin pages in the site's theme (SDK 1.12.0).** A plugin route at a site-root path can answer with `page` (a title, blocks and an optional description, status, template hint, noindex and canonical path) instead of a body. The host sanitizes the blocks like stored content and renders them through the active theme, inside the site header, footer and widgets, at the URL the visitor asked for. Product, profile and listing pages built from plugin data no longer need a content row each. A theme can style them with a `page-<template>` template. These pages are never cached; 404 and 410 pages are marked noindex. See [Pages built from plugin data](docs/PLUGINS.md#pages-built-from-plugin-data-sdk-1120).
- **Plugin pages in every site language.** On a site with more than one language, a plugin's site-root page answers under each language's prefix too: `/nl-NL/products` reaches the route registered at `/products`, with `req.locale` set to `nl-NL`, so the language switcher's links to such a page work. Only GET routes, only active languages, and never `/api/` or `/ext/` routes. See [Pages built from plugin data](docs/PLUGINS.md#pages-built-from-plugin-data-sdk-1120).
- **Plugins can add their own results to site search (SDK 1.12.0).** Site search only found pages, so a marketplace's products or a directory's entries could not be found there. A plugin with `content:read` now adds a group of results through the `search.results` filter: they show under the plugin's heading above the page results on the first page of a public search without filters, and `GET /api/v1/search` returns them as `groups`. The host keeps plain text and links on the same site only, at most 5 groups of 10, and waits at most 3 seconds. Staff searches in the admin are unchanged. See [Plugin results next to pages](docs/SEARCH.md#plugin-results-next-to-pages-sdk-1120).
- **The operator can let a plugin reach a private server.** `ctx.outbound` only reaches public addresses on ports 80 and 443, so a plugin could not talk to its own server on the same machine or network, such as a search engine. `PLUGIN_PRIVATE_ENDPOINTS` now lists exact origins per plugin (`acme.catalog=http://127.0.0.1:8108`); only that plugin reaches only those origins, redirects from them are not followed, and the timeout and size limit still apply. Only the environment sets it. See [Private servers the operator allows](docs/PLUGINS.md#private-servers-the-operator-allows).
- **Plugins can send a visitor to another website (SDK 1.12.0).** A plugin route can answer with `externalRedirect` to send the browser on to another site, such as a comparison's "Go to shop" link that is counted first. `redirect` still only goes to a path on the same site. The host accepts only an absolute https address (http for localhost) without a user name or password, answers 302 with `no-store`, and answers 404 to anything else. See [Sending a visitor to another website](docs/PLUGINS.md#sending-a-visitor-to-another-website-sdk-1120).
- **Plugins may fetch up to 40 MB (SDK 1.12.0).** `ctx.outbound.fetch` accepted at most 10 MB, too little for a product feed of 10,000 items or more. A plugin may now ask for up to 40 MB with `maxBytes`; the default stays 1 MB, so nothing reads more unless it asks. The same address checks, DNS pinning and 30-second limit apply. See [Plugins](docs/PLUGINS.md).
- **Plugin health checks for every site (SDK 1.12.0).** Admin → System → Diagnostics opens on the main site only, so a plugin check showed only the main site's state: a Shop data migration that failed on another site appeared nowhere. A check registered with `allSites: true` now runs in the context of every site where the plugin is active, one site at a time (5 seconds each, 25 seconds in all; sites not reached in time are counted as not checked). Diagnostics shows one result: the worst status, the first site with a problem by its address, and each site with a warning or error in the details. Older hosts ignore the field. See [Publish a plugin health check](docs/DIAGNOSTICS.md#publish-a-plugin-health-check).
- **Platform plugins can call a plugin on any workspace's site (SDK 1.12.0, #164).** From the installation's main site, `ctx.plugins.call(pluginId, { siteId })` now also reaches an active site in another workspace, for plugins with `platform:tenancy`. Calls made for an AI agent, API key or connected app are refused, as other tenancy calls are. Each call writes `plugin.cross_workspace_call` to the main site's audit log. Calls between sites of one workspace work as before. See [Multisite](docs/MULTISITE.md).
- **Plugin tabs in the content editor can ask whether to show.** A plugin screen embedded in the editor for a content type (a menu item with `contentType`) now honours the item's `visibility` route, as the sidebar does: the tab shows only once that route answers `{ visible: true }`. A plugin can offer its product tab only on the sites it applies to. The same answer now also hides the page from the plugin's section tabs, the command palette and the phone menu; before, a hidden page still showed as a tab once the plugin's section was open. See [Sidebar visibility](docs/PLUGINS.md#sidebar-visibility).
- **A global loader in the admin.** While the admin or a plugin screen waits on work that takes longer than a quarter of a second, such as an import, a thin bar moves along the top of the admin and a small label at the bottom says what is happening ("Importing companies…", or "Working…"). Screen readers hear the label. Admin screens start it with `startBusy(label)` (`admin-ui/src/lib/busy.ts`); plugin screens report work with `bridge.busy(busy, label)` or `bridge.track(promise, label)` in `@justflows/admin-bridge` 0.4.0, on full pages, Home cards and content editor panels alike. A plugin frame's work ends when the frame reloads or closes. See [Show that work is running](docs/PLUGINS.md#show-that-work-is-running).
- **Guest accounts.** Plugins can now give someone who booked, bought, or asked for help without signing up a real site account instead of keeping their name and email to themselves. `ctx.users.ensureGuest({ email, name }, actor)` (new manifest permission `users:guests`, or `users:manage`) returns the account for that email, or makes a guest: role `guest`, no password, no access, not counted towards the user limit, and unable to sign in by password, passkey, or single sign-on. The person claims it by finishing an emailed link, from **Forgot password** or by signing up with that email (which now mails the link instead of answering "already registered"); it then becomes a normal account in the default role. **Admin → Settings → People & roles → Users** hides guests behind a **Show guests** switch. Audit events `user.guest_created` and `user.guest_claimed`. See [Sign-in and password pages](docs/AUTH.md#guest-accounts) and [Permissions](docs/PERMISSIONS.md).
- **Staff can change any account's email and username.** On a user's page in **Admin → Settings → People & roles → Users**, staff who manage users can now edit the email and username of any account, guests included; only an administrator changes another administrator's email. Both are checked against the site's other accounts first: a taken value is refused (`409` with `field: "email"` or `"username"`) and nothing is saved. A changed email signs the account out everywhere, stops old password links, and mails the old address a notice. `PATCH /api/users/:id` accepts `email` and `username`. Audit events `user.email_changed` and `user.username_changed`. See [Changing an email or username](docs/AUTH.md#changing-an-email-or-username).
- **Numbered pages with a total on every admin list.** One shared pagination control: "51–100 of 1,234", Previous, the page numbers and Next (`Pagination` in the admin, `pagination()` in `@justflows/admin-bridge` 0.3.1 for plugin screens). Paging, filters and search run on the server, so the total counts everything that matches:
  - **Core:** Content (one row per translation group, status counts from the server) and its search, plugin content-type lists such as Shop products, Comments, Media (no longer only the newest 40), Trash, Categories & tags, Users (now with search), Data requests, Platform sites and site users, Audit log (no longer only the newest 100), Redirects and the 404 log, and Webhook deliveries.
  - **Plugins:** Customers (contacts, companies, tasks), Helpdesk (tickets, customers, network), Messages (inbox, subscribers, issues, mailings), Shop (orders, customers, payments, payment links, refunds, returns, subscriptions, discounts, inventory, email log) and Bookings (bookings, participants, credits, waiting list, classes, strikes, family messages, network access, productions). Many of these used to stop silently at the first 100 to 500 rows.
  - **API:** each list route takes `page` and `pageSize` and answers with `total`, `page` and `pageSize`; without `page` it answers as before, so MCP tools and API clients are unaffected.
  - **For plugin authors (SDK 1.11.0):** `ctx.databases.count`, `offset` on `find`, `contains` for text search, and `in` to read the rows of a whole page (lines, payments, addresses) in one statement. See [Plugins](docs/PLUGINS.md#numbered-pages-totals-and-search-sdk-1110).
- **SDK 1.11.0: guest accounts and account edits.** `ctx.users.ensureGuest` and the `users:guests` manifest permission, with the types `PluginGuestInput` and `PluginGuestResult`. `ctx.users.updateAccount` (permission `users:manage`) lets a plugin change an account's display name, email or username for a staff member who manages users, under the same checks as **Users**, with the types `PluginAccountFields` and `PluginUpdateAccountResult`. `email.received` and imported mailbox messages carry `automated: true` for mail a machine sent. See [SDK compatibility](docs/SDK-COMPATIBILITY.md#sdk-1110--guest-accounts).

### Changed

- **Workflows are pinned and read-only by default.** Every action in the GitHub workflows is pinned to a commit SHA, CI runs with read-only repository permissions unless a job asks for more, a pull request into `main` must come from a branch of this repository, and the package publish job runs in the `npm-publish` environment and installs dependencies without install scripts. See [SDK compatibility](docs/SDK-COMPATIBILITY.md#releasing-the-sdk).
- **The retiring Marketplace signing key can be limited to the releases it signed.** A trusted key can carry a list of exact releases (`id@version@digest`); it then vouches for those and nothing else. The original Ed25519 key, which signs nothing new since the signing service, gets its list from the registries' signed releases: `npm run export:signatures` in each registry, then `scripts/freeze-retired-key.ts` in `apps/server`, which keeps only releases whose signature verifies against the key. Until the list is generated the key is trusted as before. See [Marketplace signing keys](docs/EXTENSION-TRUST.md#marketplace-signing-keys).
- **Only failed sign-ins count toward the sign-in limits** ([#416](https://github.com/JustFlows/justflows-ce/issues/416)). Signing in correctly no longer uses up the per-address or per-account limit, so people who share an address (an office, a mobile carrier's NAT, the shoppers of a frontend client) no longer lock each other out. The per-address limit is now 50 failures in 15 minutes (was 20 attempts), the per-account limit stays at 10 failures, and a successful sign-in clears the account's failures. Passkey sign-ins share the per-address limit. See [Sign-in limits](docs/AUTH.md#sign-in-limits).
- **A plugin another one requires can no longer be turned off under it.** `requires` already refused installing or activating a plugin without the plugins it lists, but nothing stopped deactivating or deleting those plugins afterwards, which left the dependent plugin running without them. Deactivating is now refused (409) while an active plugin on the same site requires the plugin, and deleting while one on any site does; the answer names the plugins to deactivate first. Deactivations the host makes itself, such as for a workspace hold, are not blocked. See [First-run setup](docs/PLUGINS.md#first-run-setup).
- **Helpdesk no longer turns every incoming email into a ticket.** Notifications, newsletters and other mail sent to the site's address opened a ticket each. Mail now stays in the Messages inbox, where staff choose **Make ticket** on a conversation that needs one; the ticket holds the conversation, and the button then opens it. Helpdesk still adds a reply to a ticket that already exists (matched by the ticket's reply address or its number in the subject). Needs Helpdesk 0.6.0 and Messages 0.8.0.
- **Automated mail never lands on a ticket.** Out-of-office replies, bounces, mailing lists, newsletters and notifications are now marked as automated when they are read from the mailbox (from their `Auto-Submitted`, `Precedence`, auto-reply and list headers, delivery reports, and no-reply senders), and Helpdesk ignores them, so an auto-reply to a ticket notice no longer shows up as the customer's answer. They still arrive in the Messages inbox, with an **Automated** label next to the sender. Plugins see the mark as `automated` on `email.received` (SDK 1.11.0).
- **The repository root can no longer be published to npm by accident.** The root `package.json` is now `"private": true`, so a stray `npm publish` from the repository root is refused instead of publishing the whole monorepo under the `justflows` name. The npm package itself will be built from the production release. ([#382](https://github.com/JustFlows/justflows-ce/issues/382))
- **The WordPress import guide links to the Justflows Export plugin.** [Justflows Export plugin](docs/IMPORT-WORDPRESS.md#justflows-export-plugin) now points to the plugin's latest release, to download `justflows-export.zip`, and to its source. ([#392](https://github.com/JustFlows/justflows-ce/issues/392))

### Fixed

- **Migrations, the health report and the Platform API answer on the main site only.** An administrator of another site could run database migrations (`POST /api/db/migrate`) and read the installation's health report (`GET /api/health`). Both now answer `403` off the main site, as updates and diagnostics already did. `/api/platform` and `/api/platform/custom-domains` also answer only on the main site, even for a platform operator, and the management API's `GET /health` needs a key holding `site:admin`, like `/diagnostics`. See [Multisite](docs/MULTISITE.md).
- **A plugin that is switched off on a site stays off there everywhere.** Its agent and public route tools, its blocks and its mail transport were still listed or used on a site where the plugin was turned off, and scheduled content events and webhook deliveries ran without the site set, so plugin hooks could not tell which site they ran for. Route tools and blocks of a switched-off plugin are no longer listed or run, its mail transport is neither listed nor used for that site, and scheduled content and webhook work runs inside its own site. See [Multisite](docs/MULTISITE.md).
- **Plugin admin pages and plugin code are checked more strictly.** The admin shell and a plugin's own admin app under `/ext/<id>/admin/` now accept only a session that is still valid for this site, and check every role, plugin roles included, by what it may do: a signed-out, revoked or other-site session gets `401` and a role with only member capabilities `403`. A plugin whose code exports a manifest with another id, API namespace or permissions than its `justflows.json` is not loaded. See [Manifest reference](docs/MANIFEST.md) and [Plugins](docs/PLUGINS.md#ship-your-own-admin-app).
- **Saved credentials stay with the endpoint they were saved for.** Changing an AI provider's base URL now needs its API key again, and a base URL must use https (plain http only for a local address while private endpoints are allowed). Changing the outgoing mail encryption needs the SMTP password again, and with a password set and SSL off the connection must upgrade with STARTTLS before signing in (a relay on the same machine is exempt). An OIDC client secret is kept only while the issuer and client ID stay the same. See [AI](docs/AI.md), [Email](docs/EMAIL.md) and [Auth](docs/AUTH.md).
- **Outbound fetches keep credentials on their own origin.** `ctx.outbound.fetch` and AI provider calls follow redirects themselves; a redirect from https to http is now refused, and a redirect to another origin keeps only `accept`, `accept-encoding`, `accept-language`, `cache-control`, `if-modified-since`, `if-none-match` and `user-agent`, so authorization headers, API keys and cookies are not sent on. See [Plugins](docs/PLUGINS.md).
- **Sign-in timing, admin page text, large images and link paths.** A sign-in for an address without an account, or an account without a password, now does the full password hashing, so it takes as long as a wrong password. Text containing `$&`, `` $` `` or `$'` is inserted into the server-rendered admin page as typed. Images over 100 megapixels get no responsive variants, checked before they are decoded. A link path that a browser reads as another site (`/\host`, or slashes with a tab or line break between them) is stored as `#`, and the hero background image is percent-encoded inside its CSS `url()`. See [Auth](docs/AUTH.md), [Media](docs/MEDIA.md) and [Blocks](docs/BLOCKS.md).
- **Restoring a subsite keeps its plan.** A site backup restored on a subsite no longer changes the site's limits or its name and description, and a plugin the backup has on is restored turned off when the site's plan turns it off, holds it, or has no room for it. Restoring from the main site or a whole network still brings the backup's limits along. Restored comments are cleaned again as when they were posted, and term links and preferences only come back for pages and accounts of the restored site. See [Backup and recovery](docs/BACKUP-RECOVERY.md).
- **The setup screen reads the client address like the rest of the app.** Before installation, `server.js` took the first `X-Forwarded-For` address behind a same-host proxy. It now reads the header from the right, past trusted proxies, as Express does, so the address used for local access and rate limits is the one the proxy saw. See [Self-hosting security](docs/SELF-HOSTING-SECURITY.md).
- **Admin search and the admin content API follow the content list's read rules.** Admin search (`GET /api/search`) now returns what the content list shows the same caller: unpublished entries only to whoever can update them or wrote them (`403` for anyone else asking for that status), and for callers who cannot update every entry, only what the site's visibility rules show them plus their own entries, without the account and sign-in pages. The content list, its counts and opening an entry (`/api/content`) apply the visibility rules the same way to callers who cannot update the entry. Editors and administrators see everything, as before. See [Search](docs/SEARCH.md) and [Content visibility](docs/CONTENT_VISIBILITY.md).
- **With multisite off, nothing runs for the other sites.** After multisite was on and is switched off, the other sites already answered "Site not found", but background jobs, webhook delivery, plugin calls and emits to another site, the plugin site lists and the TLS check still reached them. They now cover the root site only. See [Multisite](docs/MULTISITE.md).
- **Emails link to the site they are about, and signup links to the main site.** On a site other than the installation's main one, password reset, invitation, welcome and comment emails linked to the installation's own address (`APP_URL`), which named another site and did not open the right page. They now link to the site's primary domain, else the address of the current request for that site, else one of its domains; only the main site falls back to `APP_URL`. Public signup (`POST /api/signup`) is now served on the main site only, and its confirmation link always uses the main site's stored address instead of the host the request named. See [Multisite](docs/MULTISITE.md).
- **Changing a user's sign-in follows the same limits as giving access.** Someone who is not an administrator could change the email or username of, or delete, a user holding access they lack themselves, as long as that user was not an administrator. Both are now refused unless they could hand out all of that user's access, in the admin, the management API and `ctx.users.updateAccount`; resending an unchanged email or username still works. See [Access control](docs/ACCESS-CONTROL.md).
- **A site whose own database cannot be opened no longer runs on another database** ([#418](https://github.com/JustFlows/justflows-ce/issues/418)). Requests to such a site already answered as unavailable, but work done for it from elsewhere, such as a plugin on the main site calling the site, `ctx.databases.forSite`, media variant jobs, inbound mail and storage usage, ran on the caller's database or the installation database instead when the site's own database was not ready or could not be opened, and could read or write the wrong rows. That work is now refused: a plugin call to the site answers `503` `site_unavailable`, `ctx.databases.forSite` throws, and adding a site to a workspace whose database is unavailable answers `502` and leaves the new site offline. An unknown site is refused the same way. See [Multisite](docs/MULTISITE.md).
- **Member emails sent through a frontend client are in the shopper's language** ([#417](https://github.com/JustFlows/justflows-ce/issues/417)). A headless frontend serves each shopper in their own language, but the confirm, welcome and password emails it triggered were always written in the site's default language, and their links opened the account page without saying which language to show. A frontend server can now send `X-Justflows-Shopper-Locale` with register, resend and forgot password calls: member emails use the closest language the site has (a site's own template first, then built-in Dutch texts for the account emails, then English), durations such as "expires in 3 days" are written in that language, and the link carries `locale=<tag>`. The welcome email no longer shows the username Justflows made up for a shopper who registered with only an email address. See [Emails for a frontend](docs/AUTH.md#emails-for-a-frontend).
- **`pnpm test` no longer times out on a busy machine.** Turbo ran ten packages' tests at once, each using every CPU core, so timing-sensitive tests (large demo and migration fixtures) went past their five-second limit. `turbo.json` now runs at most four at a time.
- **Deleting a plugin no longer removes data the settings said to keep** ([#409](https://github.com/JustFlows/justflows-ce/issues/409)). A plugin's **Remove … when this plugin is deleted** choice that a site never saved counted as "delete", although the settings screen showed the box unticked from the plugin's own default, so deleting such a plugin dropped its tables anyway. A never-saved choice now counts as the default the plugin declares, on the main site and on other sites, and a plugin's `deleteData()` hook reads it the same way (`pluginShouldDeleteData()` agrees with the screen). The hook runs only when one of the two choices is on, or when the plugin declares neither. See [Plugins](docs/PLUGINS.md).
- **Deleting a plugin on the main site asks before removing other sites' data** ([#409](https://github.com/JustFlows/justflows-ce/issues/409)). The main site's delete removed the plugin from every other site first and then, since no site used it any more, dropped its tables, so every site lost its data on the main site's choice alone. When other sites use the plugin and the main site's choice deletes data, Admin → Plugins now asks whether their data goes too; keeping it clears only the main site's rows and leaves the tables for when the plugin is installed again. See [Multisite](docs/MULTISITE.md).
- **A plugin capability for members no longer makes every member staff (SDK 1.12.0)** ([#412](https://github.com/JustFlows/justflows-ce/issues/412)). Core counted any capability beyond `content:read` as staff. A plugin that gave subscribers or customers a capability for their own account therefore turned every member into staff: frontend clients answered `403 Registration is closed` and refused to sign them in, and members landed in the admin instead of their account page. A plugin now marks such a capability `member: true` (`UserCapabilityDefinition.member`), and one shared test, which ignores `content:read` and member capabilities, decides admin access, the admin route gate, where an account lands after signing in, the sign-in link in invitations and frontend client registration. A plugin capability without the flag still makes an account staff. See [Member capabilities](docs/PERMISSIONS.md#member-capabilities-sdk-1120).
- **The email log works on MariaDB and MySQL.** Core wrote the times of the email log, retries and suppressions in a format MariaDB and MySQL refuse, and dropped the error, so Settings → Emails showed no deliveries, failed sends were not retried and unsubscribes were not kept. The mail itself was sent. Core now writes these times like every other table does. ([#414](https://github.com/JustFlows/justflows-ce/issues/414))
- **Vite 8.4 for the admin build.** Vite 8.3.0–8.3.6 had a critical advisory ([GHSA-p4f5-76q4-ffq7](https://github.com/advisories/GHSA-p4f5-76q4-ffq7)): a development server exposed on the network allowed remote code execution. The admin UI now builds with Vite 8.4.4 (`^8.3.7`). Production servers never ran the Vite dev server; developers who ran it with `--host` should update.
- **Plugin admin screens get answers in the admin's language.** A call from a plugin's admin screen (`/ext/<id>/admin/...`) got the site default language in `request.locale`, so server messages such as validation errors came back in English on a Dutch admin. It now carries the admin user's language (the language switch's cookie, else the browser language), matched to an active site locale where one exists.
- **Site links from network routes and jobs keep the dev port.** `ctx.network.site()` gave `http://shop.localhost` without `:3000` when called from a network route, a cross-workspace plugin call or a job on a local install, so plugin-built links to local sites did not open.
- **Activating a plugin through the API on a new site works the first time.** A site gets its plugin rows when its plugin list is first read. `POST /api/manage/v1/plugins/:id/activate` (and the `plugins_activate` MCP tool) could come before that: it changed nothing, still answered `{"ok":true}`, and the plugin stayed off. Activation now brings the site's bundled plugins in first, and answers `404` for a plugin the site does not have.
- **Removing a workspace on MariaDB no longer stops at a plugin without tables.** When a site had such a plugin (Consent, Analytics, Gallery, Forms…), the purge asked MariaDB for `SHOW TABLES LIKE ?`, which it refuses as a prepared statement, and the workspace stayed behind with "Plugin data could not be removed". The fallback now reads `SHOW TABLES` and keeps the plugin's own tables itself.
- **Sitemaps are readable in Chrome again.** Chrome no longer runs XSLT, so `/sitemap.xsl` stopped working there, and a sitemap with hreflang links showed as one block of running text. Every sitemap file now ends with a small same-origin script (`/sitemap.js`) that shows the same table (address, languages, last modified; or the files of an index) in browsers without XSLT. Browsers that still run XSLT use the stylesheet as before. Search engines read the same XML. `sitemap.js` is reserved like `sitemap.xsl`, and static exports include it. ([#375](https://github.com/JustFlows/justflows-ce/issues/375))
- **Adding or inviting a user with a taken email or username** now answers "Another account on this site already uses that email/username" (`409`) instead of a server error.
- **Plugin screens no longer keep empty space below them.** Going from a long plugin page to a short one (a contact's tabs, Shop lists) left the frame at the old height, with empty space at the bottom that only went away on a reload. Plugin pages measured the whole document, which never reports less than the frame's current height. `@justflows/admin-bridge` 0.3.1 measures the content instead, so `autoResize()` shrinks the frame as well as growing it. Customers, Shop, Bookings, Helpdesk and Messages measure the same way without waiting for the new bridge.

### Security

- **Dependency updates for four high-severity advisories.** `mysql2` 3.27.0 (SQL injection under the `NO_BACKSLASH_ESCAPES` SQL mode); `domutils` 4.1.2 (CPU and stack use on large documents) through `htmlparser2` 12.0.0 for the WordPress importer and `sanitize-html` 2.19.0 for HTML blocks, and forced under `mailparser` for inbound mail; `parse5` 8.1.1 under `jsdom` in tests. `pnpm audit --audit-level high` passes again.
- **MySQL 8 without TLS still signs in after the mysql2 update.** mysql2 3.27 no longer fetches a MySQL 8 server's RSA public key, which `caching_sha2_password` needs to encrypt the password over a connection without TLS, so a local server, a private Docker network or `DB_SSL=0` refused the first login after the server restarted. Connections without TLS (the installation and tenant databases, plugin databases, the installer's check and the CLI) now fetch the key, as before the update; a connection over TLS never does. Use TLS to avoid it.
- **Code scanning fixes in new 1.5.0 code.** The development-only log line with an email confirmation link strips line breaks from the address and link, so they cannot forge log lines. A queued WordPress import no longer checks that its file exists before opening it, so the file cannot change between the check and the read: the open itself reports a missing file, with the same "not on this server" message.

## [1.4.0]

### Added

- **The WordPress importer moves media, editable blocks, categories and tags.** **Settings → Tools → Import from WordPress** used to put each post into one HTML block, left every image on the old WordPress host, and dropped categories, tags and featured images. Now:
  - Block-editor content becomes native blocks: paragraphs, headings, lists, quotes, images, galleries, columns, groups, buttons, covers, media & text, tables, embeds and more. Classic content is split into paragraphs, headings, lists and images, including `[caption]`, `[gallery]` and bare embed URLs.
  - Blocks and shortcodes without a counterpart, such as page-builder widgets, are kept as an HTML block and listed in the report.
  - A page's blocks are placed in a Section with a Container, so they keep the theme's content width and padding instead of running to the screen edges.
  - Images and files are downloaded into the media library, once per original file, with alt text and caption. Every size and `srcset` URL in the content points at the new copy. Downloads use the outbound-URL guard, so no private or loopback addresses, also after a redirect.
  - Categories (with their parents), tags, featured images, authors (matched by email), publish dates and excerpts come along.
  - **Preview** shows what an import would do without writing or downloading anything.
  - Importing the same file again skips entries it already created, matched by WordPress GUID.
  - The import runs on the server as a background job. **Settings → Tools** shows each step with a progress bar, keeps showing it when you leave and come back, and can cancel it. What was imported before a cancel stays. An import cut off by a server restart says so; running it again continues where it stopped. One import runs per site at a time.
  - When the old site is offline or blocks downloads, you can add its `wp-content/uploads` folder as a .zip (up to 2 GB, `JF_IMPORT_UPLOADS_MAX_MB`). Images and files then come from the .zip instead of being downloaded; the preview lists any it does not hold. The .zip is read in place, never unpacked or kept.
  - An option adds 301 redirects from old WordPress URLs (`/2024/01/my-post/`, `/?p=12`) to the new published entries.
  - The export is parsed with an XML parser instead of regular expressions.
  - Blocks keep their padding, margin, width, alignment, minimum height, font size, corner radius and custom colours, rounded to the theme's steps. Colours picked from the WordPress theme's palette are not in the export; the report counts them.
  - WordPress menus become menus under **Design → Design → Menus**, with links to the imported pages, posts, categories and tags. A menu whose slug already exists is left alone.
  - Plan limits apply: entries and files count against the site's content, media and storage limits; a plan without **Tools** cannot reach `/api/import` (`403`), a plan without **Redirects** gets no redirect option (the API ignores `createRedirects`), and a plan without **Design** gets no menus.
  - After **Preview**, you can pick the page to make the home page. `POST /api/import/wordpress` takes it as `homePage`, a WordPress post id from the report's `homeCandidates`.

  See [Importing from WordPress](docs/IMPORT-WORDPRESS.md). ([#391](https://github.com/JustFlows/justflows-ce/issues/391))
- **A WordPress plugin exports the design too, and the importer applies it.** The new **Justflows Export** plugin (GPL-2.0-or-later, maintained apart from Justflows) adds **Tools → Export to Justflows** to WordPress. It builds one .zip with the normal export file, a `site.json` (theme colours, fonts and sizes, header and footer, menus and where they sit, front page and posts page, site title, tagline, logo and icon), the theme's font files and images, and optionally the uploads folder. It builds in short steps so slow hosts do not time out, keeps the .zip out of web reach, and deletes it after the download. **Settings → Tools → Import from WordPress** takes that .zip as well as an `.xml` file:
  - Menus come from the package, including block-theme navigation menus, and the WordPress front page is picked as the home page; the posts page becomes the blog page, with a post list.
  - Theme images go into the media library and content points at the new copies. Links to the old site's pages become paths on this site (also for a plain `.xml` export), so nothing points at the old host.
  - **Import design** (off by default, because it replaces the current design) sets the customizer's colours, fonts, sizes and widths, installs the theme's `.woff2`/`.woff` fonts, makes the WordPress header the default header, rebuilds the footer from its blocks, sets the header and footer menus, the site title, tagline, logo and favicon. The preview lists each change. Classic themes get the colours and fonts they store as settings (not WordPress's default `#32373c` button colour), the logo, menus and the home page, and a warning that the header and footer must be rebuilt.
  - `POST /api/import/wordpress` takes the package in `file` and `importDesign`; the report adds `site` and `design`. A plan without **Design** gets no design import.
  - The media library accepts `.woff2` and `.woff` font files, checked by their signature.

  See [Justflows Export plugin](docs/IMPORT-WORDPRESS.md#justflows-export-plugin). ([#392](https://github.com/JustFlows/justflows-ce/issues/392))
- **Grok Bot can connect through the MCP hub.** The connection hub now accepts the redirect URIs Grok Bot registers in one request: HTTPS, loopback HTTP and a private-use scheme such as `cursor://`, the same rules as site OAuth. `javascript:`, `data:`, `file:` and similar schemes are still refused. [Bring your own AI](docs/AI.md) has Grok Bot setup steps.

### Changed

- **The management API and MCP tools follow the plan's features.** A website's plan switches used to stop the admin, but a key, OAuth client or MCP tool could still reach the same operations through `/api/manage/v1`. Now each switch refuses its operations there too (`403`, `feature_disabled`): comments, trash, email templates, languages, redirects, webhooks, plugins, permalinks, static export (**Tools**), menu changes (**Design**; reading menus stays open for the page builder) and creating roles. **Design** off also refuses menu changes in the admin API, and **Tools** off refuses static export there. With **API** off, existing keys and OAuth tokens stop working, and MCP is off too: the management API is the master switch for AI agents, on the site (**Enable the management API**) and in the plan. See [Multi-site: Limits](docs/MULTISITE.md#limits). ([#391](https://github.com/JustFlows/justflows-ce/issues/391))

- **WordPress imports arrive as drafts by default.** The importer used to publish every entry that was published in WordPress, while every other new entry starts as a draft. Now everything arrives as a draft unless you turn on **Publish what is published in WordPress**. Password-protected and scheduled entries always arrive as drafts. `POST /api/import/wordpress` takes the same choice as `keepStatus=true`. A real import (not `dryRun`) now answers `202` with a `jobId` instead of the report; read the report at `GET /api/import/jobs/:id` once the job is done. ([#391](https://github.com/JustFlows/justflows-ce/issues/391))
- **A bare domain connects through `www.` when its DNS host has no ALIAS.** Most DNS hosts refuse a CNAME on a bare domain such as `example.com` (or accept it and never serve it), so connecting one by DNS records could never finish. A bare domain is now always added with `www.<domain>`, which takes a plain CNAME. One TXT record proves ownership of both, and each name connects on its own, so the website works on `www.` while the bare domain waits. **Settings → Domains & addresses → Domains** points the bare domain at the platform's proxy addresses when the operator lists them (instead of ALIAS, which most DNS hosts lack); without them it offers ALIAS, or forwarding to `www.` at the registrar. It also says to enter `@`, `www` and `_justflows` at DNS hosts that add the domain to the name themselves. Bare domains connected earlier get their `www.` on the next check. A hostname is only added to the Bunny.net pull zone once its DNS reaches Bunny, matched against Bunny's published edge addresses; before, a check added it while DNS still pointed elsewhere, which used up the pull zone's hostname limit. A hostname added that way that never went live is taken off again on its next check. **Check now** also shows on a `www.` that is still waiting. See [Multisite](docs/MULTISITE.md#custom-domains). ([#23](https://github.com/JustFlows/justflows-ce/issues/23))
- **Domains connected by DNS records can go through your own proxy instead of Bunny.net.** Platform → Custom domains has **Proxy addresses** (A and AAAA) and a **Proxy hostname**. With Bunny.net as the provider and proxy addresses set, domains connected by DNS records point at the proxy (A/AAAA on the bare domain, CNAME on `www.` and other names), are connected with the certificate left to the proxy, and never take a pull zone hostname; the bare domain can be the primary address. Platform subdomains and domains connected by nameservers stay on Bunny, and domains already live on the pull zone keep working. [Multisite](docs/MULTISITE.md#apex-addresses) has a Caddy setup with on-demand TLS. ([#23](https://github.com/JustFlows/justflows-ce/issues/23))
- **The register form asks for the password twice.** `/register` has a **Confirm password** field, like the reset-password form, and says "The passwords do not match." instead of creating an account with a mistyped password. See [Authentication](docs/AUTH.md).

### Fixed

- **Parallel uploads to one site no longer fail with "Deadlock found when trying to get lock".** On MySQL and MariaDB, the storage quota lock took a shared lock on its row before asking for the exclusive one, so two uploads at once (such as the WordPress importer's parallel media downloads) could deadlock and one was refused. The lock row is now created before the transaction.
- **Bulk delete on plugin content lists no longer looks like it worked when it didn't.** On a list such as **Shop → Products**, **Delete** stopped at the first entry the server refused (for example a product with running subscriptions, which Shop won't let you delete), replaced the list with "Could not load", and gave no reason. After a refresh every entry was back. Now it tries every selected entry, reloads the list, and shows each refused entry with the reason the server gave.
- **The admin no longer shows a blank page when a page fails.** When rendering threw in the browser, React removed the whole admin and left a white page, which happened on phones after switching back to a platform page such as Platform → Workspaces. The admin now shows **This page could not be shown** with **Reload page** and **Go to Home**, in the admin language. Inside the admin the sidebar stays and opening another page tries again.
- **Admin pages load less on every visit.** A full admin page load embedded the translations of all eight admin languages (about 3 MB before compression); it now embeds the admin's own language and English only. Lazily loaded admin pages downloaded twice under a custom admin path such as `/platformadmin`, once from `/assets/` and once from the admin path; they now load once. Admin scripts, stylesheets and fonts have content-hashed names and are now cached for a year instead of revalidated on every load.
- **Dates on the platform workspace and site pages no longer cause a hydration error.** They were formatted in the server's time zone and language, which the browser could not match (React error #418). They now hydrate as UTC and switch to your local date and time right after.
- **An admin page that arrives without its translations no longer fails to hydrate.** When the server could not embed the English catalog, it rendered with the English copy bundled in the admin, but the browser took over the page before loading that copy. Its text then differed (React error #418) and React rebuilt the page from scratch. The browser now loads the bundled English first in that case.
- **LiteSpeed Cache no longer serves the anonymous page to signed-in visitors.** On OpenLiteSpeed, `X-LiteSpeed-Vary` and the vhost rewrite rule did not change the cache lookup, so a signed-in visitor, or one who chose a language, could get the page cached for anonymous visitors: without their comment form, role-based menu items or members-only content. Justflows now sets the `_lscache_vary` cookie that LiteSpeed always keys its cache on (`session`, plus the chosen language), on the response that signs in or switches the language, and clears it on sign-out. A response that changes it is never cached. The cookie is declared as necessary in the cookie registry while LiteSpeed Cache is on. ([#119](https://github.com/JustFlows/justflows-ce/issues/119))
- **LiteSpeed Cache no longer keeps an outdated static-export page.** In on-demand mode a save marks export files stale and the next visitor gets the old file once while the new one renders. LiteSpeed had already been purged by the save, so it stored that old copy for up to `JF_LSCACHE_TTL` (10 minutes by default). A stale export file is now sent with `X-LiteSpeed-Cache-Control: no-cache`; the fresh file that follows is cached as before. ([#119](https://github.com/JustFlows/justflows-ce/issues/119))
- **A cached page no longer reveals who loaded it first.** The `RateLimit-Policy` header carried a partition key (`pk`) that is a short, unsalted hash of the visitor's IP address, which can be reversed by trying every IPv4 address. Behind LiteSpeed Cache or a CDN, the cached copy repeated it to every later visitor. Justflows now removes `pk` from every response; the limits and the policy names stay. ([#119](https://github.com/JustFlows/justflows-ce/issues/119))
- **The setup wizard keeps your own `.env` settings.** The wizard used to replace `.env` with its own file, so settings made before setup, such as `JF_LITESPEED`, `HOSTNAME`, `TRUST_PROXY` or SMTP, were gone after the next restart. It now keeps every setting it does not write itself, under *Kept from the .env that existed before setup*; the values it asks for, such as the database and the site address, still come from the wizard. ([#119](https://github.com/JustFlows/justflows-ce/issues/119))

## [1.3.0]

### Added

- **News from Justflows on every site of an installation.** Each news item has an audience: the installation root only (the default, as before), the other sites only, or every site, so the sites of a multisite installation, such as Justflows Cloud customer sites, can get news meant for them. They read the root's stored copy and fetch nothing themselves. Only the root decides: next to Settings → General → **News from Justflows** it has **Show news on the other sites of this installation**, on by default; the other sites have no news setting. See [News from Justflows](docs/JUSTFLOWS-NEWS.md#which-sites-show-an-item).
- **All news from Justflows.** The From Justflows card on Home has **All news**: every item this installation may show, up to 20, with the ones you dismissed marked and a **Show again** button. Posts open from the list with a way back. After a dismiss the next item moves up at once, and when every item is dismissed a **Show news from Justflows** link stays on Home. See [News from Justflows](docs/JUSTFLOWS-NEWS.md#all-news).
- **News from Justflows can carry images and a full post.** A news item can have a cover image on its Home card and a full post (headings, paragraphs with bold, italic and links, lists, quotes, images, buttons and dividers) that **Read more** opens in a dialog, in the administrator's language. The admin draws the post itself, without HTML, and images load only from `https://api.justflows.com`, which the admin Content-Security-Policy now allows for images; nothing is copied onto your server. A saved admin policy that is still the old default is upgraded; an edited one is left alone. The admin has a reusable `Dialog` component, which `ConfirmDialog` now uses. See [News from Justflows](docs/JUSTFLOWS-NEWS.md).
- **SDK 1.10.0: plugins can see and import the mailbox.** `ctx.mail.inboundStatus()` tells a plugin whether the site's mail is read and when the mailbox was last checked, with the error if it could not be read. `ctx.mail.importInbound()` reads mail already in the site's own mailbox, 25 at a time, without marking it read and without passing it to `email.received`. The mailbox reader now records each check. See [Email](docs/EMAIL.md#reading-the-mailbox-from-a-plugin).
- **SDK 1.9.0: plugins can thread mail.** `ctx.mail.send` and `ctx.mail.sendTemplate` take `Message-ID`, `In-Reply-To` and `References` headers (message ids only), so a reply sent from a plugin threads in the recipient's mail app. Messages read from the mailbox give `email.received` listeners the sender's name, Cc, the message ids it refers to, and its date. See [Email](docs/EMAIL.md#thread-headers-replies).
- **SDK 1.8.0: an email can have its own design.** `ctx.mail.sendTemplate` takes `content.design`, so one send can use its own colours, font, width, corners, alignment, logo and footer while the site design under Admin → Emails stays as it is. Values are checked with the same limits as that design. See [Email](docs/EMAIL.md).
- **SDK 1.7.0: one-click unsubscribe for plugin mail.** `ctx.mail.send` and `ctx.mail.sendTemplate` take `headers` with `List-Unsubscribe`, `List-Unsubscribe-Post` and `List-Id`, so a newsletter shows the unsubscribe button Gmail and Yahoo ask bulk senders for. No other header can be set, and a message that offers List-Unsubscribe follows the site's suppression list. Plugin mail transports receive the headers on `message.headers`. See [Email](docs/EMAIL.md#list-headers-one-click-unsubscribe).
- **Content type names per language.** On a site with more than one language, Content → Content types → a type has **Names per language**: a name and plural name for each site language, which visitors and AI search read, such as the SEO plugin's llms.txt sections. An empty language uses the label and plural label, and the label stays the name staff see in the admin. Move content in Settings → Languages moves them too. The management API and the `content_types_update` tool take `localeLabels`, and the public content-types API returns them as `labels`. See [Content types](docs/CONTENT_TYPES.md).
- **SDK 1.6.0: plugins can read content type names.** `ctx.content.listTypes()` returns each content type's `slug`, `label`, `pluralLabel` and its names per language as `labels` (`content:read`), so a plugin can title a section per type with the owner's name for it in each language instead of the slug. The `contentType.created`, `contentType.updated` and `contentType.deleted` actions (`{ siteId, slug }`) fire after a type is saved or removed, so a plugin can drop what it built from those names. See [Plugins](docs/PLUGINS.md#content-types-and-pages) and [Hooks](docs/HOOKS.md).
- **Don't index, per content type and per entry.** Content → Content types has a **Search engine indexing** setting (Index or Don't index), and each entry can override it under **Advanced**, the same way it overrides the type's Cache-Control. A Don't index entry gets `<meta name="robots" content="noindex, follow">`, no hreflang links, and is left out of the sitemap. Account and sign-in pages are always Don't index. See [Content types](docs/CONTENT_TYPES.md).
- **The sitemap tells search engines what changed and which languages belong together.** Every URL in `/sitemap.xml` has a `<lastmod>` from the entry's last change (a term archive takes its newest entry), and a page that exists in several languages lists each version plus `x-default` as `<xhtml:link rel="alternate" hreflang>`, matching the links in the page's `<head>`.
- **A sitemap you can read in the browser.** Every sitemap file names `/sitemap.xsl`, so Chrome, Firefox and Safari show it as a table (address, languages, last modified; or the list of files of an index) instead of running text. The XML is written one element per line. Search engines read it as before. Static exports include `sitemap.xsl`.
- **SDK 1.4.0: plugins can shape the sitemap and robots.txt.** `seo.sitemapEntries` passes every URL with its `lastmod`, hreflang links, language and type, so a plugin can add those for its own pages. `seo.sitemapSplit` turns `/sitemap.xml` into an index of `/sitemap-<language>.xml` or `/sitemap-<type>.xml` files. `seo.robotsTxt` lets a plugin add sitemaps, `Disallow` lines and rules per crawler; it is not applied while the site discourages search engines. `seo.sitemapPaths` keeps working as before. See [Hooks](docs/HOOKS.md).
- **SDK 1.4.0: `ctx.content.listPublished` reads past 200 entries.** Pass `after` with the `id` of the last entry of the previous page to read the next one. Pages stay full when scheduled or expired entries are skipped, so a page shorter than `limit` is the last one.
- **SDK 1.4.0: published entries carry their permalink.** `ctx.content.listPublished` and `getPublished` return `path`, the entry's public address with the language prefix and the site's permalink structure (`/nl/blog/hello`), so a plugin no longer has to guess it from the slug. They carry `noindex: true` for a Don't index entry, and `listPublished({ ids })` reads only the entries named.
- **One privacy policy page for the whole site.** Open a page and choose **Use as privacy policy page**, next to **Set as home page**. Plugins link to it next to consent checkboxes, in the visitor's language, through `ctx.i18n.privacyPolicy(locale)` (SDK 1.4.0). See [Plugins](docs/PLUGINS.md#linking-the-privacy-policy). ([#371](https://github.com/JustFlows/justflows-ce/issues/371))
- **SDK 1.4.0: a plugin can create its helper pages as Don't index.** `ctx.content.ensurePage({ indexing: "noindex" })` stores the choice on a new page, and on an existing page whose owner has not chosen Index or Don't index, so pages such as a "request sent" screen stay out of search results and the sitemap.

- **Workspace plugin holds.** On a multisite platform, a platform operator or a platform plugin can keep a plugin off in a workspace until something is resolved, such as verifying who owns it. While held, the plugin cannot be activated, its routes and webhooks answer `403 plugin_held`, its hooks, jobs, and agent tools stop, and its pages say why with a button to the next step. Pages it adds to the menu through its own hooks are not listed, so the sidebar shows only the pages in its manifest. Data is kept. One hold can cover every workspace, and approved workspaces get a release. A hold can start later (a grace period), never applies to the platform's own workspace, and outlives the plugin that set it. A hold is a separate switch from a plan's `<plugin id>.enabled`. Self-hosted installs are unchanged. **Platform → Workspaces** shows the holds on each workspace. See [Multisite](docs/MULTISITE.md#workspace-plugin-holds). ([#372](https://github.com/JustFlows/justflows-ce/issues/372))
- **A plugin page can leave the sidebar once it is done.** A menu item's `visibility` names one of the plugin's own GET routes, like `badge`; the admin lists the row only while that route answers `{ visible: true }`, so a page a site needs for a while (such as a verification form) disappears once it is no longer needed. The page stays reachable by its address. Older cores always list the row. See [Plugins](docs/PLUGINS.md#sidebar-visibility).
- **SDK 1.6.0: is a plugin in use in this workspace?** `ctx.holds.usedInWorkspace(tenantId, pluginId)` answers whether the plugin is active on any site of one workspace. It reads only that workspace's sites, so a route Home or the sidebar asks on every page can use it; `workspacesUsing` still opens every site and stays for jobs. Same checks as the rest of `ctx.holds`. See [Plugins](docs/PLUGINS.md). ([#372](https://github.com/JustFlows/justflows-ce/issues/372))
- **A Home card with nothing to show costs one small request.** A Home card's `visibility` names a plugin route the same way; Home asks it first and loads the card's app only on `{ visible: true }`, instead of loading a frame that then hides itself. Older cores always load the card. See [Plugins](docs/PLUGINS.md#home-cards). ([#372](https://github.com/JustFlows/justflows-ce/issues/372))
- **SDK 1.5.0: holds, network routes and pages, and the audit log for plugins.** `ctx.holds` sets and lifts holds (`platform:tenancy`, main site only). A route with `{ network: true }`, an admin page with `network: true`, and a Home card with `network: true` (`platform:network`) are served on every site while the plugin is active on the main site, with the main site's storage (also when the calling site has its own database), so a platform plugin can show a form on every customer's site. `domain: "platform"` puts a page in the Platform group for operators, and `req.session.platformOperator` tells a route who is asking. `ctx.audit.log` writes to the audit log. A Home card with `placement: "top"` leads Home and stays hidden until its app calls `bridge.setVisible(true)` (admin bridge 0.3.0); any card can hide itself, and a card shows only to people who may open the page it is drawn from. `ctx.tenancy.listWorkspaces()` returns `createdAt` and `root`. See [SDK compatibility](docs/SDK-COMPATIBILITY.md). ([#372](https://github.com/JustFlows/justflows-ce/issues/372))

### Changed

- **The Marketplace asks the server about early access.** `GET /api/marketplace` now returns `earlyAccess`, true only on the installation root of an install with `JUSTFLOWS_PLATFORM_INSTALL_TOKEN`, and the admin uses it instead of checking its own host name. News links are still refused for the operator platform's own address. Nothing changes for self-hosted installs.
- **Beta Marketplace installs are the main site's choice.** Settings → General → Marketplace → **Allow installing beta plugins and themes** now shows only on the installation's main site and applies to every site; other sites follow it and a value sent from them is ignored. See [Plugins](docs/PLUGINS.md).
- **News from Justflows sits at the top of Home.** The From Justflows card on the installation root's Home now comes first, above plugin cards, setup and drafts, so a new release or notice is seen. See [News from Justflows](docs/JUSTFLOWS-NEWS.md).

- **The mailbox reader no longer marks mail as read.** Settings → General → Incoming mail opens the mailbox read-only and reads mail that arrived after the last message it handled, so messages stay unread in your mail app and other people reading the same mailbox see them as new. Mail that is already read in the mailbox is now also filed when it is new. When a mailbox is first connected or changed, reading starts at new mail plus the last day's unread mail. See [Email](docs/EMAIL.md#incoming-mail).

### Fixed

- **Custom code scripts run when a plugin adds `script-src-elem`.** A plugin such as a payment provider adds its own `script-src-elem` after the page's policy is built. That directive replaces `script-src` for `<script>` tags, and the snippet's hash was only on `script-src`, so the browser kept the script in the page and refused to run it. The hash, and an allowlisted script origin, are now also written on `script-src-elem` when that directive is present. See [Custom code](docs/CUSTOM-CODE.md). ([#94](https://github.com/JustFlows/justflows-ce/issues/94))
- **The builder's Desktop preview could be a tablet.** Desktop filled the space between the side columns, which is often under 1025 pixels, so the canvas counted as a tablet: tablet settings showed on Desktop, and the Responsive tab saved changes as tablet settings that a real desktop never shows. The Desktop canvas is now at least 1025 pixels wide; when the space is narrower it scrolls sideways, or zoom shrinks it. See [Builder guide](docs/BUILDER-GUIDE.md).
- **Headings lost their theme size with a CSS provider such as Tailwind.** Public pages linked CSS provider stylesheets after `/theme.css`, so a provider's base reset (Tailwind Preflight's `h1`–`h6 { font-size: inherit }`, plus its margin and weight resets) won over the theme's heading rules, and a heading without its own text size looked like body text. Provider stylesheets now load before `/theme.css`, so the theme's element rules win while the provider's utility classes still apply.
- **Long emails could not be previewed.** The email preview under Admin → Emails and in the management API refused any sample value over 4,000 characters, so a plugin previewing real content, such as a whole newsletter issue, showed "Too big: expected string to have <=4000 characters". A value may now be up to 20,000 characters. Sending was never limited.
- **Email templates are read in one pass.** The `{{#if}}` blocks and the variable check used patterns that could take quadratic time on crafted template text, such as many `{{#if a}}` without a `{{/if}}` (CodeQL). Templates are now read by a linear scanner that renders the same. The unknown-variable check now also sees tags with a space after `{{`, such as `{{ name }}`, which the renderer always filled.
- **Email logos and images did not show in the admin preview or in some mail apps.** Public files under `/uploads` were served with the site's `Cross-Origin-Resource-Policy` (`same-site` by default), so the browser dropped them in the sandboxed email preview under Admin → Emails and in webmail that loads images straight from the site. Public uploads are now served with `Cross-Origin-Resource-Policy: cross-origin`; private files and trash are still refused. See [Email](docs/EMAIL.md).
- **Subsites with their own database read the main site's settings correctly.** Code that reads the installation's main site from another site (News from Justflows, beta Marketplace installs, security notifications) read the subsite's own database instead when the main site has none of its own, so subsites saw no news. A site without its own database now always runs on the installation database.
- **Every email said it was a system notification.** The default footer, "You received this system notification because you have an account or administrative role.", was added to plugin emails too, such as messages, newsletters and order emails. It now only appears on the core's own account, security and administrator emails. A footer the site wrote itself still appears on every email.
- **Email templates lost their styling.** Inline styles (colours, font sizes, buttons, borders, spacing) and table layout attributes were removed from template HTML, so only the text of a custom email design reached the inbox. They are now kept; CSS that loads a URL, positioning and scripts are still removed.
- **A site can always turn a plugin off.** On a site other than the main site, turning a plugin off first deleted that site's data for it (with the delete settings on, the default) and only then turned it off. A large purge, such as Shop's catalog and pages, outlasted the proxy timeout and showed "The plugin could not be turned off" while the work went on, and a purge that failed kept the plugin on. The plugin now goes off at once, held or not, and the data is deleted after that in the background. See [Multisite](docs/MULTISITE.md). ([#372](https://github.com/JustFlows/justflows-ce/issues/372))
- **A plugin's Don't index choice reaches its page's translations.** `ctx.content.ensurePage({ indexing })` gave an existing page the choice only in the default language, so the Dutch copy of a plugin's helper page stayed in the sitemap and llms.txt. Every translation now gets it too, except where the owner chose Index or Don't index.
- **Error pages stay out of the sitemap and llms.txt.** A page chosen as the 404, 403, 410, 429 or website-not-found page, and its translations, was listed like any other page. It is now always Don't index: left out of the sitemap, marked `noindex: true` for plugins such as the SEO plugin's llms.txt, and given `<meta name="robots" content="noindex, follow">` at its own address. See [Content types](docs/CONTENT_TYPES.md).
- **A plugin that reads content in `activate` no longer hangs the site.** Since SDK 1.4.0, `ctx.content.listPublished` and `getPublished` build each entry's `path`, and that waited until every plugin was active. Called from a plugin's own `activate` while the site started, it waited on that plugin itself: the server took connections but never answered (504), also after a core update. Such a call now answers at once with the plugins active so far (paths, visibility rules and layout targets from plugins that start later are missing), and the server log names the plugin once. See [Plugins](docs/PLUGINS.md#keep-activate-short).
- **A plugin whose `activate` takes longer than 30 seconds is skipped.** It is marked as failed and logged, the rest of the site starts, and anything it registers once it does finish is removed again. Before, one plugin that never finished kept the whole site from starting. `JF_PLUGIN_ACTIVATE_TIMEOUT_SECONDS` changes the limit.
- **The update screen says which plugin a restarting site waits on.** While the app starts, `/api/updates/status` answers `503` with `boot` (`phase`, `pluginId`, `seconds`) instead of no answer, and Settings → Updates logs "Still starting: waiting for plugin …" for each plugin it waits on.
- **Admin Home asks the server once instead of the browser a dozen times.** On a full load of Home, the server render now also fetches Security Center checks, waiting comments, Justflows news, content types, plugin setup step status, Home card visibility and sidebar badges, so the browser no longer requests them after it starts and they show on first paint. Sidebar badges, sidebar visibility, content types and the Comments dot are fetched this way on every admin page. The server render had also dropped the page's query (`?type=`, `?preview=1`) and, under a custom admin path, skipped its follow-up requests (such as the editor's content type and the Menus screen's first menu). The Home setup and news routes now limit each administrator separately: the server render calls them over loopback, so a limit per address had put every administrator of an installation in one budget. Plugin screens inside Home cards still load their own data.
- **Home cards, workspace cards, setup steps and search actions survive a package install.** The installer's manifest schema did not name `workspacePanels`, `dashboardPanels`, `setupSteps`, `adminActions` or `adminSection`, so a plugin installed from a `.jfpkg` (Marketplace or upload) lost them. Its Home cards, Platform → Workspace cards, Home setup steps and admin search actions never showed, though they did from a developer checkout. The installer now keeps them, with the SDK's schemas and limits (`SetupStepSchema` is now exported from the SDK). A plugin installed before this fix gets them from its package's own `justflows.json`, with the installer's validation, so it needs no reinstall. ([#372](https://github.com/JustFlows/justflows-ce/issues/372))
- **A subsite never names the installation's address.** Plugin jobs and network-admin user management ran a site without its host, so anything they built from the site's address (pings, links in email, sitemap and llms.txt content) fell back to `APP_URL`, the installation's own domain. They now run on the site's primary address, else its oldest active domain. For any site but the main site, building a public URL without a host throws instead of falling back. `ctx.tenancy.current()` also returns `primaryHostname` (SDK 1.4.1), the site's primary address, so plugins can name the site's chosen domain whichever host a request used. See [Multisite](docs/MULTISITE.md).
- **Email for a subsite never links the installation's address.** Logos and links in mail (such as data-request notices) use the site's primary domain, else the request's host for that site, else another active domain of the site. Only the main site or a single-site install falls back to `APP_URL`; any other site gets no logo or link instead of the installation's domain.
- **The release zip holds only what git tracks plus the build output.** `scripts/make-zip.sh` packed the whole checkout minus an exclude list, so local files that git ignores went into the archive: a 33 MB demo video under `integrations/`, plugin checkouts under `plugins/` with their own `.git` folder. The zip is now built from `git ls-files` plus the `dist/` folders beside tracked sources, `public/js/`, `public/vendor/`, and the generated lockfile, SBOM and core manifest (`scripts/zip-file-list.mjs`). The archive drops from about 50 MB to about 13 MB. Untracked files that git does not ignore are left out, and the script lists them while it builds.
- **Plugin screens are dark when the admin follows a dark system.** With the admin on System and the computer in dark mode, plugin pages and Home cards (Bookings, Shop and others) showed a white background behind light text and light checkboxes. The admin now tells plugin pages the scheme System resolves to (`theme` is always `"light"` or `"dark"`, never `""`) and tells them again when the computer switches. On System the admin also keeps `data-jf-theme` on its page at the scheme the computer uses, which plugin screens built with an older admin bridge read, so plugins already installed go dark without an update. `syncHostDesign` in `@justflows/admin-bridge` also copies the admin's colour scheme into the plugin page, and the bridge's own styles follow the system's dark mode when a plugin page opens outside the admin. ([#352](https://github.com/JustFlows/justflows-ce/issues/352))
- **Plugin data `cas` works on MariaDB.** When the database driver returned a date, `ctx.data.get` and `ctx.data.list` gave `createdAt` and `updatedAt` as JavaScript date text. MariaDB refused that text when a plugin passed `updatedAt` back to `cas`, so the update failed. Both fields now use the UTC `YYYY-MM-DD HH:MM:SS` format that writes store.

## [1.2.0]

### Added

- **A network analytics tag can wait for consent.** On each public page the host asks `analytics.consentGate` whether this site will gate `analytics.head`, and passes that as `gated`. A consent plugin answers for itself. A tag plugin reads `gated` and does not look up Cookie Consent by id. See [Hooks](docs/HOOKS.md). ([#193](https://github.com/JustFlows/justflows-ce/issues/193))
- **An API key can manage comment spam policy.** `GET` and `POST` `/api/manage/v1/comment-rules` and `/api/manage/v1/comment-spam-terms`, and `DELETE` of one rule or term, plus `GET` and `PATCH` `/api/manage/v1/comment-spam-policy` for the hold and reject thresholds, the render delay, the link limit, first-comment hold, auto-approve, and how long spam is kept. The key needs `comments:rules:manage`. Moderating comments or managing other settings does not include it, and the policy response never includes the captcha secret. See [Federated API](docs/FEDERATED-API.md). ([#143](https://github.com/JustFlows/justflows-ce/issues/143))
- **Staff can sign in with SAML 2.0.** Settings → Security → Sign-in accepts up to five SAML identity providers next to OpenID Connect. Each one gives the provider a metadata address (entity id, reply address, and this site's signing certificate) and takes the provider's metadata from pasted XML, a file, or an https address. A signed-in person must already have an account: the first time the email in the signed assertion links it, and after that the provider's NameID is what counts. A sign-in counts as a second factor only when `AuthnContextClassRef` says so; otherwise an account that already has an authenticator app or a passkey is asked for it. A response with a bad signature, the wrong audience or recipient, a clock outside a few seconds, a request this site did not send, a reused assertion, or a document that declares its own entities is refused. Password sign-in stays available. See [Authentication](docs/AUTH.md). ([#338](https://github.com/JustFlows/justflows-ce/issues/338))
- **Turning a plugin off for one website stops it there.** A plugin that registers `<plugin id>.enabled` can be included in Platform features or a subscription plan. On, or never set, the website sees it and can use it. Off, its admin pages disappear, activation and its routes are refused, and its hooks and per-site jobs do not run on that website. A handler registered for the whole installation still runs from the main site. See [Multisite](docs/MULTISITE.md).
- **Move a language's content to another language.** Settings → Languages has a **Move content** card for administrators: pick a source and a target language (for example `en` to `en-US`), press **Check** to see what would move, then move it. It moves pages, posts and other entries with their revisions, email templates, header and widget area translations, menu items limited to that language, and users and API keys limited to it. Nothing the target already has is overwritten: an entry with the same address or an existing translation in the target, a template the target already has, or a widget area already translated stays in the source and is listed. Optionally the source language is removed afterwards, only when nothing stayed behind; if it was the default, the target becomes the default. The move is recorded in the audit log, and plugins get the new `language.contentMoved` action (`LanguageContentMovedEvent` in the SDK) to move their own data.
- **OpenLiteSpeed / LiteSpeed hosting and LiteSpeed Cache.** `docker/openlitespeed.conf` is a supported OpenLiteSpeed virtual host next to `docker/nginx.conf`: a proxy to the Node process with forwarded client addresses, `/uploads/` through the app, security headers, a TLS listener, a ~110 MB body limit, and rules that keep signed-in visitors, the admin and the API out of the page cache. Settings → Tools → Performance suite has a **LiteSpeed Cache** card (off by default, `JF_LSCACHE_ENABLED` and `JF_LSCACHE_TTL`) that appears only when the app runs behind LiteSpeed: LiteSpeed's Node runtime is detected on its own, a proxied app sets `JF_LITESPEED=1`. Anonymous public pages then get `X-LiteSpeed-Cache-Control` and `X-LiteSpeed-Tag` tags per site, object layer, content type and entry; everything private gets `no-cache`; and content, menu, theme, settings and CSS provider changes send `X-LiteSpeed-Purge` for the matching tags, also while object cache revalidation is off. Settings → Developer → Diagnostics and `/api/health` show whether LiteSpeed is in front. See [LiteSpeed / OpenLiteSpeed](docs/CACHE.md#litespeed--openlitespeed-lscache). ([#119](https://github.com/JustFlows/justflows-ce/issues/119))
- **SDK: `@justflows/sdk` and `@justflows/admin-bridge` are published to npm.** Plugin authors install them with `npm install @justflows/sdk` (see [Plugins](docs/PLUGINS.md#install-the-sdk)) instead of copying them from this repo. Pushing a tag `sdk-v<version>` or `admin-bridge-v<version>` runs the new **Publish packages** workflow, which refuses a tag that does not match the package version and publishes with npm trusted publishing and provenance, without a stored npm token. Each package now has its own version: the SDK goes to 1.2.0 (`SDK_VERSION` too, which Justflows 1.0.0 and 1.1.0 reported as `1.0.0` despite 1.1.0's additions) and the admin bridge to 0.2.0. See [SDK compatibility](docs/SDK-COMPATIBILITY.md#installing-the-sdk) for the version table and release steps.

### Changed

- **SDK 1.3.0: a plugin can keep an entry from being deleted.** `content.deleteReason` returns a sentence, the editor disables Delete and shows that sentence, and `content.beforeDelete` can refuse the same delete. No matching Public Roadmap issue currently exists.
- **A website no longer runs its own static export.** Settings → Tools on any website other than the installation root shows whether static export is on and how many pages are built or stale. When static export is off for the installation, that card is not shown. In on-demand mode the Never run badge is hidden, because that line records a full or incremental export. In full mode a website shows the installation's auto-rebuild state. When auto-rebuild is on, a website that has never been exported gets that first build on its own the next time it is visited or its export status is opened; later publishes rebuild the pages that changed. The crawl no longer holds the storage lock, so the site keeps answering while those pages render. Run full export, Run incremental, Refresh all pages, Clear export, and the per-website switch are on Platform → Website. The same actions are refused for that website's admin API, API key, and MCP tools. The main site still runs its own export, and still sets mode, storage, and limits, from Settings → Tools. A full export, an incremental export, a refresh, and a clear each wait ten minutes before the same website can do one of those again, on every app process. Publishing still marks the changed pages stale. Looking up a website's domains for this no longer scans every domain on PostgreSQL (migration `0069_site_domain_site_index`). No matching Public Roadmap issue currently exists.
- **A plugin listing has to name every registry field.** `justflows.json` `registry` must include `commercialMarketplace`, `listed`, `free`, `comingSoon`, `beta`, `category`, `tags`, and `screenshots` (`[]` is fine when there are no tags or images yet). `justflows check` reports JF-M012 when one is missing. `price` is still only for a paid listing. A package that was published without one of the newer keys still installs. See [Plugins](docs/PLUGINS.md).
- **Users is its own page in the admin menu.** The sidebar's **Site** group lists **Users** next to **Design**, for anyone who may manage users, and the users list opens as a full page without the Settings column. Settings → People & roles keeps **Your account** and **Data requests**.
- **Every Settings page lives under `/settings`.** Languages, Emails, Redirects, Your account, Data requests, Security, Backups, Updates, Tools, Webhooks and Diagnostics move to `/admin/settings/…` (for example `/admin/settings/languages`, `/admin/settings/security/sign-in`, `/admin/settings/account`, `/admin/settings/diagnostics`), like the rest of Settings. Their old addresses keep working: a full page load answers with a permanent redirect on the site's admin path, keeping the query, and in-app and plugin links to an old address open the new page.
- **Emails opens the layout named in the address.** Settings → Emails reads `?template=` and selects that email layout, and `?panel=design` opens the shared logo and colours. A plugin can send an administrator straight to the layout of the email it sends. ([#112](https://github.com/JustFlows/justflows-ce/issues/112))

### Fixed

- **Websites that share one database share its connections.** Each website with its own database row opened its own pool of five connections, even when many rows pointed at the same database with the same credentials. A platform with 21 such websites in one customer database held 80 idle PostgreSQL connections, the server ran out of slots, and a core update could not run its migrations and rolled back. Rows that name the same driver, host, port, database, user and password now use one pool. A changed password still opens a new pool, and the old one closes once no website uses it and it has been idle for a minute. No matching Public Roadmap issue currently exists.
- **A core or plugin update no longer turns a plugin off on another site.** Updating Justflows, or updating or reinstalling a plugin on the main site, leaves every other site's copy on when that site had it on. A site flag `<plugin id>.enabled` that was on, or never stored, is not written off by the update. The plugin stays in that site's list when **Allow on other sites** is on, including when the main site itself has the plugin turned off. No matching Public Roadmap issue currently exists.
- **SDK: the npm pages explain the packages.** `@justflows/sdk` 1.2.1 ships a README (install, a minimal plugin, what is exported, versions and links to the guides), and `@justflows/admin-bridge` 0.2.1 links to the plugin guide with a full address, because the relative link led nowhere on npmjs.com. No API change. A script test checks that every published package has a README without relative links.
- **A website's Storage page no longer names the installation's storage.** On any website other than the installation root, Settings → Storage says the site uses the platform's storage. It does not name `STORAGE_DRIVER`, the installation bucket, or the server disk. The installation root still sees which of those is in use. A website that saved its own connection still sees that it uses its own. No matching Public Roadmap issue currently exists.
- **Plugins read and change users on the right website.** When several websites use one plugin, `ctx.users.get`, `create`, `addRole`, and `removeRole` worked on the website that loaded the plugin first instead of the one being visited. They now follow the visited website, as `find`, `search`, and `secondFactors` already did. A plugin could report an existing member as missing, fail to give them its roles, or create an account on the wrong website. See [Permissions](docs/PERMISSIONS.md).
- **Plugins and webhooks hear about sign-ins and sign-outs.** The `auth.login` and `auth.logout` actions were documented but never sent. They now run after every sign-in (password, passkey, OpenID Connect, SAML) and after a sign-out that ends a live session (a replayed old cookie announces nothing), with `{ userId, email }` for plugins that have `auth:hook`. Sign-out is now rate-limited per address like the other account routes. Webhook endpoints subscribed to them now get deliveries with `{ userId, siteId }`, without the email. See [Hooks](docs/HOOKS.md) and [Webhooks](docs/WEBHOOKS.md).
- **Justflows starts under LiteSpeed's Node runtime.** cPanel's *Setup Node.js App* on LiteSpeed and OpenLiteSpeed's App Server load `server.js` with `require()`, so it never listened and the site stayed down. It now listens on the socket LiteSpeed hands it, and a restart after saving settings writes `tmp/restart.txt`, which LiteSpeed watches, instead of trying to relaunch the process. ([#119](https://github.com/JustFlows/justflows-ce/issues/119))
- **The release zip builds from a clean checkout again.** `scripts/make-zip.sh` did not build `@justflows/admin-bridge`, which the admin imports since the redesign, so a clean `make-zip` failed until the bridge was built by hand (as for 1.1.0). A test now checks that the script builds every workspace package the server needs, in dependency order.

## [1.1.0]

### Added

- **News from Justflows on Home.** The installation root's Home shows a **From Justflows** card with announcements, new releases, events and offers that Justflows publishes for site owners. The server fetches them from `api.justflows.com` every six hours without sending anything about the site; items are plain text with links to justflows.com or into the admin. Administrators dismiss single items or turn the card off in Settings → General. See `docs/JUSTFLOWS-NEWS.md`.

- **SDK: a plugin can send one of its own email templates.** `ctx.mail.sendTemplate` sends a template that plugin registered, wrapped in the design from Admin → Emails. It needs the `mail:send` permission, and the template key must start with the plugin's id. An optional `content` block replaces the subject, preheader, HTML, or plain text for that send only and does not change the saved template. A template an administrator has turned off is not sent. Unknown variables in that one-off block refuse the send, instead of falling back to the built-in copy. `PluginTemplateMail` and `PluginTemplateMailContent` are exported.

### Changed

- **A calmer admin with a light/dark switch.** The admin now uses the Inter typeface, served with the admin itself so no font loads from another site, and a refreshed colour palette. The sidebar is light in light mode and dark in dark mode. Emoji menu icons are replaced by line icons. A new System / Light / Dark switch at the bottom of the sidebar keeps your choice in this browser, and the page opens in that scheme without a flash. Plugins can use the same icons by naming one (`"forms"`, `"calendar"`, `"bag"` and more) as the `icon` of a menu page or section. Emoji and image icons still work. Inter is licensed under the SIL Open Font License; its text ships in `licenses/OFL-1.1-Inter.txt`. ([#352](https://github.com/JustFlows/justflows-ce/issues/352), [#353](https://github.com/JustFlows/justflows-ce/issues/353))

- **A shorter admin menu and Developer mode.** The sidebar now reads Home, Content, Design, plugin sections, Plugins and Settings. Settings, Users, Security and Tools share one **Settings** entry, with a row of tabs for General, Users, Security and Tools. A new **Developer mode** switch in the sidebar shows the technical screens: content types, permalinks, PWA, placeholders, webhooks, API keys, CDN, storage, diagnostics, and the advanced security pages (web server, file integrity, header grade, headers, advanced, custom code). It is on by default for administrators and off for other roles, and each user's choice is saved with their account. Developer mode changes only what the menu shows: every page keeps its address and its access checks, and a page opened by link still shows its own tab. Plugin pages that name the `system`, `users`, `security` or `tools` section land in Settings as before. ([#354](https://github.com/JustFlows/justflows-ce/issues/354))
- **Search the whole admin with ⌘K.** Press ⌘K (Ctrl+K on Windows and Linux) or the **Search** button at the top of the sidebar to find any page or setting by what it is called, including Developer-mode pages, and your content by title and text through the same permission-checked search as the content list. The same box creates a post, page or other content type, opens the site, and opens the assistant when you can use it. Arrow keys move, Enter opens and Esc closes. ([#354](https://github.com/JustFlows/justflows-ce/issues/354))
- **A bottom bar on phones.** Below tablet width the admin shows Home, Content, Create, Plugins and More at the bottom of the screen. Create opens search with its create actions; More opens the full menu. ([#354](https://github.com/JustFlows/justflows-ce/issues/354))
- **SDK: plugins can add search actions and Home cards.** `adminActions` in the plugin manifest adds commands to admin search, such as "Add a product", each opening one of the plugin's own admin pages, with optional `icon` and `keywords`; users who cannot open that page do not see the action. `dashboardPanels` adds up to three cards to the admin Home page, each one of the plugin's admin-app screens, `small` or `wide`, shown to users who may open the plugin's pages. Both need `admin:extend`. `AdminActionSchema`, `DashboardPanelSchema`, `PluginAdminAction` and `PluginDashboardPanel` are exported. `badge` on an `adminMenu` item names one of the plugin's own GET routes; the admin calls it with the user's session on each page change and shows its `label` (such as "3 new") or `count` on the plugin's sidebar row, nothing at 0; the request carries the admin language as `?locale=` so the label can be in it, and so do setup step `status` requests. See [Plugins](docs/PLUGINS.md#sidebar-badges). A Home card's frame gets `surface: "card"` in its context and starts compact, and `@justflows/admin-bridge` adds `homeCard` (one number, a note and a line or bar chart, as one button that opens the plugin) and `homeCardMessage`, so every plugin's card looks the same. See [Plugins](docs/PLUGINS.md#home-cards). ([#354](https://github.com/JustFlows/justflows-ce/issues/354), [#355](https://github.com/JustFlows/justflows-ce/issues/355))
- **Plain-language permission check before a plugin goes in.** When a plugin you install, upload or update asks for new permissions, a dialog now names the plugin and lists what it may do in plain words ("Send email from your site", "Connect to services on the internet"), sensitive ones marked and first, instead of the browser's confirm box with raw permission ids. Cancel is the default; Escape cancels. Every SDK permission has wording in all eight admin languages. ([#359](https://github.com/JustFlows/justflows-ce/issues/359))
- **Plugin screens can look exactly like the admin.** `@justflows/admin-bridge` now carries the admin's line icons (the same set the admin draws from, with `icon`, `iconMarkup` and `lineIconFor`) and its primitives as plain DOM helpers: `button`, `field`, `pill`, `card`, `table` and `toast`, styled by `applyAdminStyles()` with the admin's tokens in light and dark. The styles load only when an app asks, so existing plugin screens are unchanged. The plugin guide documents tokens, primitives and every icon name a manifest can use. ([#359](https://github.com/JustFlows/justflows-ce/issues/359))
- **A new Home page.** Home greets you by first name (from the account's display name, which `GET /api/auth/me` now returns as `displayName`) and shows what to do today, without repeating the sidebar or the top bar's Create. Plugins' small Home cards from `dashboardPanels` sit in a row of numbers at the top; wide cards come after your drafts. Administrators see **Finish setting up your site** beside **Needs your attention**: add your logo, choose your theme and colours, publish your first page, connect your own domain (only where the platform offers custom domains), and turn on two-step sign in. Active plugins can add up to three steps of their own (`setupSteps` in the manifest, each with a status route that answers `{ done }`; see [Plugins](docs/PLUGINS.md#setup-steps)). It shows progress, links each open step to its screen, disappears once every step is done, and can be hidden with **Hide** and brought back with **Show setup steps**; someone who dismissed the old welcome panel keeps it hidden. **Needs your attention** lists comments waiting for approval, an available Justflows update, and the Security Center checks that warn or fail, each with a link; when nothing waits, it says so, and it takes the full width when setup is done or hidden. **Continue where you left off** lists your scheduled entries and latest drafts, with **All drafts** opening the draft view. The Welcome to JustFlows discovery tiles are gone: Documentation, Roadmap and Community moved to a **Help** group in your account menu, Marketplace is **Get plugins** in the sidebar, and an available update shows under Needs your attention. Each part asks only for what the viewer may open, and the checklist, drafts and plugin cards are loaded with the page. The new `/api/dashboard` prefix is reserved, so a plugin cannot claim `dashboard` as its API namespace. ([#355](https://github.com/JustFlows/justflows-ce/issues/355))
- **One content list for every content type.** Each content type (Pages, Posts and each custom type) opens from the sidebar as its own list, titled with the type's plural name, with **Trash** at the top of the page. The page does not repeat the sidebar with a second list of types or a row of tabs. Status tabs show how many entries are published, draft or scheduled. Filters narrow the list by author (anyone or you), language, last update, and each category or tag that applies to the type shown (`GET /api/content` takes `term`), and live in the address bar, so a filtered list can be bookmarked or shared. **Save this view** keeps the current filters as a named view on your account (up to 20). Select rows to publish, unpublish, add them to a category or tag (**Add to…**, keeping the terms they have), or move them to the trash together: each entry goes through the same checks as in the editor, unpublish skips entries that are not published, and the list says how many changed and keeps any that could not be changed selected, with the reason. On phones the table becomes a list of cards. ([#356](https://github.com/JustFlows/justflows-ce/issues/356))
- **A content type decides what its editor offers.** Under Content types (Developer mode), **What editors can add** limits the blocks that can be added to entries of a type, such as a recipe that only takes text, images and a recipe card, and the pattern categories the editor suggests. Both are off by default. The block builder then only offers those blocks and patterns, and the server refuses new blocks outside the list from the admin, the Manage API and MCP alike (`400`, `code: "block_not_allowed"`). Blocks an entry already has stay, so entries made before the limit still open and save; restoring an older revision is not limited. Content type settings gain `allowedBlocks` and `patternCategories` (`null` means everything). ([#357](https://github.com/JustFlows/justflows-ce/issues/357))
- **Entries open straight into the editor, with their settings beside the canvas.** Opening any entry now goes to the block editor. When no block is selected, the right panel shows the entry's settings as sections you open and close: Details (title, web address, excerpt), the type's fields, Publishing (status, language, schedule, compare or discard draft changes, view live, preview, home or blog page, unpublish), Translations, categories and tags, who can see it, what plugins add, Discussion, and Advanced (cache, details, delete, and the page JSON in Developer mode). Click an empty part of the canvas to get back to them. The top bar has one **Publish** button (Publish changes on a published entry, Save when nothing is pending) with Save draft and Unpublish in its menu, shows whether the draft is saved, and keeps the AI actions. Settings, categories and tags, and plugin screens save with the entry through the same autosave, conflict check and local recovery as the canvas. Every type opens this way, products and Custom fields types included. When a plugin edits a type with its own screen, such as a shop's product data, that screen gets its own tab in the sidebar (Product, next to Settings) and opens first; the sections it publishes appear as tabs inside it. The right sidebar keeps one width whatever it shows. ([#357](https://github.com/JustFlows/justflows-ce/issues/357))
- **Plugin screens in the entry sidebar can match the admin.** `@justflows/admin-bridge` tells an embedded screen it sits in the sidebar (`context.surface: "sidebar"`) and adds helpers so it looks like the admin's own settings: `syncHostDesign(theme)` copies the admin's colours, typeface and light/dark scheme into the frame (it reads the admin's own `data-jf-theme`), `applySurface()` makes spacing compact in the sidebar and flattens the shared card and stack styles there, so sections are never boxes inside boxes, and `accordionSection()` with `createAccordionMemory()` builds collapsible sections like Settings. `reportSections(sections, { inline: true })` tells the host the screen shows its sections itself, so no tabs appear above it. See [Plugins](docs/PLUGINS.md). ([#357](https://github.com/JustFlows/justflows-ce/issues/357), [#359](https://github.com/JustFlows/justflows-ce/issues/359))
- The admin no longer shows a raw text key (such as `entry.settings`) when the server is running older translations than the admin: it falls back to the English the admin ships with. ([#357](https://github.com/JustFlows/justflows-ce/issues/357))
- **Find a block by typing.** The canvas's **+ Add block** and **+ Add section** buttons open a searchable list of every block that fits there, grouped by category, with blocks from plugins under **From your plugins**; arrow keys move and Enter adds. Press **/** on the canvas (outside a text field) to open the same list where the next block goes: inside the selected block, or in the block that holds it, or at the end of the page; it is listed under Keyboard shortcuts. The block catalog (`GET /api/blocks`) now says whether each block comes from core or a plugin (`source`). ([#357](https://github.com/JustFlows/justflows-ce/issues/357))
- **The admin's sidebar shows only where people work, and every setting is on one Settings page.** The sidebar opens with your site's logo, name and address, then Home; **Content** (each content type by name, such as Pages, Posts and Recipes, with how many entries it holds, then Media, Categories & tags and Comments, which shows an amber dot while comments wait for approval to people who may moderate them); **Site** (Design); and **Plugins** (each plugin, Manage plugins, Get plugins). At the bottom sit Settings, Platform for network operators, Developer mode, and you: your account, the admin language, light or dark, and sign out are in that menu. A bar above every page holds search (⌘K), the assistant, **View site** and **Create** with a "New …" item for each content type. The counts come from the new `GET /api/content/counts`, which counts entries the way the content list shows them (not trashed, one per translation group) and only what the signed-in user may read. Settings, users, security and maintenance pages are no longer menu items: **Settings** opens one page that lists them by section beside the page you are on, lists them in groups (General, Domains & addresses, Languages, Emails, People & roles, Security, Backups & updates, Tools, and Developer in Developer mode) with the open group's pages beneath it. Its search finds a setting by what it does, in the admin language: "favicon" finds Site Icon and "two-step" finds the required second factor, shown as "Security › Sign-in". A result opens the page with that field in view and focused (Enter opens the first match). ⌘K finds the same settings, and active plugins' settings by their labels ("Plugins › Shop"), opening the plugin's Settings page at that field; `GET /api/plugins/admin-menu` now also returns those labels (`settings`), to administrators only and without values. **Security** opens with a plain answer instead of a row of counts: a ring of the checks that pass, "Your site is well protected" or "Your site needs attention", the most important thing left, and one **Fix it** that opens the screen to fix it. Below it, **Signing in** says in plain words what protects sign-in: one switch for **Two-step sign in for staff** (after a warning to check your own account first; it sends only the second-factor policy, so single sign-on settings are untouched), whether the admin address is hidden with a link to set it up, and that repeated wrong passwords always pause sign-in. The technical pages sit under **Advanced**. ([#354](https://github.com/JustFlows/justflows-ce/issues/354), [#358](https://github.com/JustFlows/justflows-ce/issues/358))
- **Collapse the admin menu to icons.** **Collapse menu** at the foot of the sidebar shrinks it to a narrow bar of icons. Pointing at the bar, or tabbing into it, slides the full menu open over the page with its labels, without moving the page, and it slides shut again when you move away; **Expand menu** keeps it open for good. The choice is remembered in this browser with the `jf_admin_nav` preferences cookie, so pages open already collapsed. The Settings page's own menu collapses to its group icons the same way, with its own button beside the Settings title, independently of the main sidebar (remembered in `jf_admin_settings_nav`); it too slides open over the page while you point at it or tab into it, and a search typed there is cleared when it shuts. Each plugin is one row in the Plugins group, with its pages as tabs once it is open, and Manage plugins and Get plugins come after the plugins. The plugin pages no longer repeat the sidebar in a row of tabs. ([#354](https://github.com/JustFlows/justflows-ce/issues/354))
- **Plugin menus use the admin's line icons too.** Common emoji in plugin menus and sections (such as 📅, 💬, 📁, 📊, 🛍) now show as the matching line icon, so the sidebar and tabs look the same for every plugin, on any plugin version. Plugins can still name an icon directly (`"calendar"`, `"chart"`, `"truck"` and more) or ship an image; other emoji show as declared. ([#354](https://github.com/JustFlows/justflows-ce/issues/354))
- **Content type setting renamed to match the new admin.** *Dashboard quick action* is now **First in Create**: it lists the type first in the **Create** menu at the top of the admin (pages and posts are on by default), now translated in every admin language. The installer's last button reads **Open the admin**. ([#354](https://github.com/JustFlows/justflows-ce/issues/354))
- **Tools is its own group on the Settings page.** Performance, responsive images, static export and site search sit under **Settings → Tools**, with pages plugins add to the tools section (such as Redis cache). Backups move to their own page, **Settings → Backups & updates → Backups** (`/admin/backups`), beside Updates; it follows the same plan switch as Tools (`feature.tools`), and the Security Center's backup check links there. ([#358](https://github.com/JustFlows/justflows-ce/issues/358))
- **Documentation follows the new admin.** Menu paths in the README and docs now name where each screen lives: **Settings → People & roles**, **Settings → Security**, **Settings → Tools**, **Settings → Backups & updates**, **Settings → Developer** (Developer mode), **Plugins → Manage plugins** and **Get plugins**, and **Design → Themes**. The plugin guide explains where each `adminMenu` `domain` lands in the sidebar and on the Settings page. ([#354](https://github.com/JustFlows/justflows-ce/issues/354))
- The `jf_admin_theme` cookie is listed in the cookie registry as a preference cookie. ([#353](https://github.com/JustFlows/justflows-ce/issues/353))

- **Admin first-load CSS budget is 17 KB.** The redesigned shell's styles (collapsible sidebar and Settings menu, Home cards, dialogs, menu badges) load on every admin page, so `pnpm assets:check` allows 17 KB gzipped instead of 14 KB. Styles left over from the old tab rows, inner lists and revision list were removed. ([#352](https://github.com/JustFlows/justflows-ce/issues/352))

- **Home says when something could not be loaded.** "Needs your attention", "Continue where you left off" and the setup checklist no longer show "all clear" or "no drafts" when a request failed: they say what is missing and offer **Try again**. A plugin's Home card shows "Loading…" until the plugin is ready and, if it never answers, says it could not be loaded without affecting the rest of Home. Home shows at most 8 plugin cards and 6 plugin setup steps, so it makes a bounded number of requests however many plugins are active. ([#355](https://github.com/JustFlows/justflows-ce/issues/355))

- **Content list shows who wrote each entry.** A new Author column names the author ("You" for your own entries). `GET /api/content` now also returns `authorName`, from the same query as the list, so there are no per-row lookups. ([#356](https://github.com/JustFlows/justflows-ce/issues/356))

- **Limited content types refuse other blocks in the editor too.** When a type allows only some blocks, pasting, inserting a pattern or turning blocks into a reusable reference no longer drops blocks it does not allow onto the canvas, to be refused only at save. The editor refuses them up front and names them, applying the same rule as the server. `docs/CONTENT_TYPES.md` describes the block and pattern limits. ([#357](https://github.com/JustFlows/justflows-ce/issues/357))

- **Settings search finds every setting.** Search on the Settings page and in ⌘K now also finds the site address, the comment and spam rules (reply depth, comment length, comments per page, reCAPTCHA score, hold and auto-spam thresholds, minimum time to submit, link threshold, spam retention), the sender name, Reply-To, envelope sender and sending rate, the daily AI limit, Delete website, and the PWA, Placeholders, Health, Header grade, File integrity and Web server pages by what they do, in every admin language. A test fails when a field on the General or AI settings page has no search entry. ([#358](https://github.com/JustFlows/justflows-ce/issues/358))

- **Fields, switches and keyboard focus are easier to see.** Text fields, input groups and the off state of switches have a darker edge that meets the WCAG 2.2 AA 3:1 contrast for controls in light and dark (`--jf-control-border`). Sidebar links, tabs, filters, switches, menus and the other controls that showed keyboard focus as a pale tint now show a solid 2px accent ring. Plugin screens get the same through `@justflows/admin-bridge`. A test checks every text and control colour pair in each colour scheme. ([#352](https://github.com/JustFlows/justflows-ce/issues/352))

- **Settings on a phone open on the page itself.** Below 900 px each settings page shows its content first; the Settings menu (search, groups and pages) opens from an **All settings** button and closes again on the next page, instead of filling the screen above every page. ([#352](https://github.com/JustFlows/justflows-ce/issues/352))

- **Themes can add setup steps to Home.** A theme lists up to three steps in `setupSteps` (an id, a label and the admin page that does it). They appear in "Finish setting up your site" next to core's and plugins' steps, and an administrator ticks each off with **Mark as done**, remembered per site. See `docs/THEMES.md`. ([#355](https://github.com/JustFlows/justflows-ce/issues/355))

- **The admin fits a 360 px phone.** The editor opens on the page with its Blocks and Settings drawers shut; one opens at a time, and Escape or a tap on the page closes it. Plugin descriptions no longer wrap one word per line, because a list row's buttons move below its text. Search in the top bar is an icon button. The content list's status tabs fit on one line. The editor's top bar keeps Back, the title and Publish on a phone; Preview, the header picker, AI actions and Revisions open from **More**. Users, Trash, Categories & tags, Languages and Redirects show one card per row on a phone instead of a table you scroll sideways. Plugins get the same through `@justflows/admin-bridge`: `table({ cards: true })` and `asCards(table)`. ([#352](https://github.com/JustFlows/justflows-ce/issues/352))

- **`pnpm lint` runs again.** The ESLint configuration moved from `.eslintrc.js`, which ESLint 10 no longer reads, to `eslint.config.mjs` with the same rules (ESLint recommended plus typescript-eslint's strict and stylistic type-checked sets). `@eslint/js` is a new dev dependency. `@justflows/admin-bridge` lints clean; its runtime guards for plain-JavaScript plugins and cross-window messages stay, each marked with the reason.

- **Lint passes across the packages.** `@justflows/core`, `@justflows/plugin-api` and `@justflows/sdk` lint clean with no change to the SDK's public API (snapshot unchanged). Three rules are tuned in `eslint.config.mjs`, each with its reason: `require-await` off (async keeps Promise contracts), `no-unnecessary-type-parameters` off (public generics), and `prefer-nullish-coalescing` allows `||` on strings (an empty string counts as unset). Runtime checks of what plugins send stay, marked as such.

### Fixed

- **Open registration no longer accepts a scripted signup.** Someone can still create an account at `/register`. The form includes a single-use token and a honeypot, and when a CAPTCHA is turned on under Settings → Discussion that same check runs before an account is created or the new-user email is sent. A request that posts straight to the registration API, reuses a token, or fails the CAPTCHA is refused.

- **Dependabot alerts match the installed packages.** pnpm 12 writes `pnpm-lock.yaml` as two YAML documents and GitHub's dependency graph read only the first, so it kept an old snapshot and its 70 alerts never closed, although `develop` already had every patched version. A new workflow submits what pnpm installs on each push to `develop`, so fixed alerts close and new ones are accurate. When the repository's dependency graph is switched off, the workflow warns in its log and summary instead of failing.

- **`ctx.jobs.enqueue()` can be awaited.** The permission wrapper around a plugin's job queue dropped the queue's promise, so a plugin awaiting `enqueue` went on before the job was queued, and a failure to queue was never reported to it.

- **Plugin screens now follow the admin's light or dark choice.** The admin told plugin admin apps the scheme from an attribute it never set, so `AdminContext.theme` was always empty. It now reports `"light"` or `"dark"` when the user picked one, `""` when the admin follows the system, and sends a new context to open plugin screens as soon as the user switches. ([#353](https://github.com/JustFlows/justflows-ce/issues/353))

- **`tar` is updated to 8.0.4.** The copy `@justflows/installer` depended on was 7.5.22, which has high advisories. Package extraction still uses Justflows' own archive reader.

## [1.0.1]

### Fixed

- **Design can switch CSS providers again, and a provider that cannot build no longer takes the public site down.** A core update kept the whole `css-providers/` directory, so the lockfiles shipped with the bundled providers never replaced the copies already on disk. Activating Tailwind, Pico, Bootstrap or any other provider with npm dependencies then failed, and every page that rendered the active provider answered 500. An update now copies the files the release ships inside those bundled providers, including `package-lock.json`, and leaves a site's own provider directory in place. A build that still fails is reported on Design and the public site renders without that stylesheet.

### Added

- **Public signup can send its confirmation link to your own website.** A new **Confirmation page** field under Platform → Workspaces → Public signup sets the page the verification email links to, such as `https://example.com/signup/verify`. That page confirms through the same endpoint as JSON: `GET /api/signup/verify?token=…` with `Accept: application/json` returns the pending site, and `POST /api/signup/verify` with a JSON `{ "token": … }` body creates it and returns its addresses. A hosted platform can then keep the installation's own address out of every email and page a customer sees. Left empty, the email links to this installation's own confirmation page, as before.

## [1.0.0]

### Added

- **Public signup can confirm the email address before it creates a site.** Turn on "Send a verification email before creating the site" under Platform → Workspaces → Public signup. A signup then answers `202` with `pending: true` and mails a link (template "Confirm your signup", `core.signup-verify`); the workspace is created only when the link is confirmed, so a mistyped address no longer gets a site its owner can never sign in to. The link opens a page with a confirm button, so a mail scanner that opens links does not confirm it. Meanwhile the site address is held for that signup; signing up again replaces the earlier link. A signup not confirmed within the link's lifetime (1 to 168 hours, default 24) is deleted by an hourly job and its address is free again. The token and password are stored only as hashes. Off by default.
- **SDK: plugins can change a page's hreflang links.** The new `html.alternates` filter gets the page's language alternates as `{ locale, href }` entries with absolute URLs, `x-default` included, and the same page context as `html.canonical`. An SEO plugin can replace, add or drop links, or return `[]` to leave them all out, so a page no longer ends up with two URLs for one language. The host keeps only entries with a valid language tag and an http(s) URL, and only the first entry per language. The `HtmlAlternate` type is exported.
- **`justflows submit` sends plugin or theme source to a registry.** Turned off on the Justflows Marketplace for now: it takes source only through the Justflows GitHub App, and publisher tokens are not issued, so the command answers with that message there. In a Git checkout it uploads `git archive` of HEAD together with the commit SHA and refuses uncommitted changes; outside Git it packs the folder without `node_modules` and `.git`. It needs `JUSTFLOWS_PUBLISHER_TOKEN`, a publisher token with the submit scope, and the submission waits until you confirm it on the partners site with your passkey or authenticator app. Once turned on, it works from GitLab, self-hosted Git, or no Git at all. ([#275](https://github.com/JustFlows/justflows-ce/issues/275))
- **Marketplace keys can be ECDSA P-256 and limited to a package type.** Core verifies Marketplace signatures made with ECDSA P-256 (ES256, raw or DER), as a KMS produces them, next to the current Ed25519 key, and a trusted key can be limited to plugins or to themes, so a theme key never vouches for a plugin. This prepares the move of Marketplace signing to a separate signing service with keys held in OVHcloud KMS; the current key stays trusted during the overlap. See [Extension trust](docs/EXTENSION-TRUST.md#marketplace-signing-keys). ([#274](https://github.com/JustFlows/justflows-ce/issues/274))
- **Plugins can check whether an account has a second factor.** `ctx.users.secondFactors(userId)` returns whether an authenticator app is on and how many passkeys the account has, for features that should only open to accounts with a second factor. It needs the `users:read` permission and answers only for accounts on the calling site. ([#272](https://github.com/JustFlows/justflows-ce/issues/272))
- **Publisher namespaces for plugin and theme ids.** An extension id is now `<namespace>.<name>`, so a Marketplace publisher that owns `acme` can ship `acme.forms`. Before, every id had to start with `justflows.`. `justflows` stays the official namespace, and a few others (`jf`, `official`, `marketplace`, `core` and more) are refused at install. A plugin outside `justflows` must use its namespace for its API namespace (`acme` or `acme-forms`), so it cannot claim `/api/shop`, and its operator keys live under `JUSTFLOWS_EXT_<NAMESPACE>__<NAME>_`. The Marketplace marks listings Official or Third-party, and the plugin list marks installed third-party plugins. The namespace alone does not prove who built a package; only a marketplace signature does. See [Plugins](docs/PLUGINS.md). ([#272](https://github.com/JustFlows/justflows-ce/issues/272))
- **Closed-source plugins and themes under contract.** A plugin or theme can declare a closed license as an SPDX custom identifier, `LicenseRef-<name>` (for example `LicenseRef-Acme-Commercial`). Core installs such a package only with a valid Marketplace signature: an upload, a pinned digest or `JUSTFLOWS_ALLOW_UNSIGNED_PACKAGES` cannot install one, and other license words such as "Proprietary" are still rejected. The Justflows registries sign closed packages, free or paid, only for publishers with a closed-source contract, and for Justflows' own packages; reviewers always get the source. A site cannot copy a closed-license theme with **Save as new theme**. Third-party closed releases ship their full source to the registry, where only commercial reviewers can read it and every read is logged; they need core 0.4.5 or later; and they are suspended when the contract ends. The Marketplace marks these listings **Closed source**, and `justflows check` warns about a closed license (JF-M011). The plugin, theme and Marketplace license policies are updated to match. See [Plugin license policy](licenses/03-plugins.md#closed-source-plugins-under-contract) and [Theme license policy](licenses/04-themes.md#closed-source-themes-under-contract). ([#271](https://github.com/JustFlows/justflows-ce/issues/271), [#281](https://github.com/JustFlows/justflows-ce/issues/281))
- **On-demand static export.** A third export mode next to full and incremental, for large sites. With **Tools → Static site export → Export mode → On demand** (`STATIC_EXPORT_MODE=on-demand`), a page's file is written the first time someone visits it, and pages nobody visits are never rendered. Changes no longer rebuild anything: publishing or updating an entry marks its pages, its translations and every list page (home, archives, sitemap, feeds) as stale, and a menu, theme, Customizer, CSS provider, settings or plugin change bumps the site's export version, which makes every file stale in one write. A stale file, or one older than `STATIC_EXPORT_TTL_SECONDS` (default an hour), is served once more while a fresh copy renders in the background, so visitors never wait. Concurrent requests for one page share one render, and background renders are capped per process and per site (`STATIC_EXPORT_RENDER_CAP`, default 2, and `STATIC_EXPORT_SITE_RENDER_CAP`, default 1), so a crawler cannot recreate full-export load. Unpublishing or deleting an entry removes its files at once, so its URL answers 404 straight away. Files are served through the app with both the local and the S3 driver. Freshness lives in the database, so it survives restarts and is shared by every process: migration `0065_static_export_pages` adds `static_export_pages` and `static_export_page_deps`. Direct edits of a live entry (API, MCP), restores from the trash and comment changes are picked up too; draft saves are not. On a multi-site install the main site sets the mode, expiry, caps and page limit for every website. Each website has its own files, version and `STATIC_EXPORT_MAX_PAGES` budget, and its administrators can switch export off, **Refresh all pages** (marks its pages stale and purges its CDN) or clear its files. Full and incremental exports keep working, also in on-demand mode, to prepare a site for static hosting. See [On-demand mode](docs/STATIC-EXPORT.md#on-demand-mode). ([#344](https://github.com/JustFlows/justflows-ce/issues/344))

### Fixed

- **A core update restarts a site started with a plain `node server.js`.** The update worker now gets the server's start command from the server itself, so the restart also works on macOS and Windows and keeps the server's Node flags. The new server starts only after the old one has exited and released its port, instead of after a fixed 1.5 seconds.
- **Large sites get a sitemap index.** Search engines read at most 50,000 URLs from one sitemap file, and `/sitemap.xml` listed every URL in one file. Above 50,000 URLs, `/sitemap.xml` is now a sitemap index that lists `/sitemap-1.xml`, `/sitemap-2.xml` and so on, each within 50,000 URLs and the 50 MB size limit. Smaller sites keep the single `/sitemap.xml`. Static export follows the index into its files. ([#9](https://github.com/JustFlows/justflows-ce/issues/9))
- **Paging through `/api/v1/content` no longer repeats or skips entries.** The list is sorted newest first, but the next page was chosen by entry id, which has nothing to do with that order, so pages repeated some entries and left out others. Pages now continue from the previous page's last entry in the same order, with the id as a tie-breaker for entries published at the same time. An entry without a publish date sorts by its creation date, the same on every database. `nextCursor` is still an entry id; a cursor that is not one gets a 400.
- **The Docker image builds and installs again.** `docker/Dockerfile.all` stopped building on a clean checkout: packages were built in the wrong order, and the image left out `server.js`, `scripts/`, `public/`, the bundled theme, plugins and CSS providers, which the app needs at runtime. A `.dockerignore` now keeps host `node_modules`, build output, local runtime state and `.env` files out of the image. The image starts through `server.js` like every other install, the app folder is writable for the install wizard, and the base image is refreshed. CI now builds the image on every pull request.
- **The Docker healthcheck passes.** Docker sets `HOSTNAME` to the container id and the server listened on that address only, so the `127.0.0.1` healthcheck always failed and every container showed as unhealthy. The image now sets `HOSTNAME=0.0.0.0`.
- **The Docker install wizard finishes.** The compose database has no TLS, and the app requires TLS for any database host that is not `localhost`, so the last install step failed with a TLS error. The compose files set `DB_SSL=0` for their own database container.
- **A Docker site keeps its installation when the container restarts or is recreated.** The install wizard replaced the `APP_SECRET` from the compose `.env` with a new one, but the container variable won again on the next start, so sessions and secrets encrypted at install stopped working. The wizard now keeps an `APP_SECRET` that the environment already sets, unless it is shorter than 32 characters or still the example value. The wizard's `.env`, private files, integrity baselines, installed plugins and themes, and installed CSS providers now live on volumes (`/app/.env` links to `data/.env`), so pulling a new image keeps them.
- **Marketplace installs and updates check the package version.** A downloaded package must be the version that was requested and, for an update, newer than the installed one, as core updates already require.
- **Responses from the Justflows API are read with a size limit.** Release checks, Marketplace listings and catalogue, the advisory and attestation feeds, and the pattern directory stop reading at a limit instead of loading the whole response first.
- **CSS provider builds install from a lockfile.** A CSS provider with npm dependencies now ships a `package-lock.json`, and its build installs exactly that with `npm ci`, checking every download against its integrity hash. A provider with dependencies but no valid lockfile is not built. The bundled providers carry lockfiles. See [packaging](docs/PACKAGING.md).
- **New files under a symlinked folder are accepted.** The path check refused every not-yet-existing path when the installation's folder was reached through a symlink (such as `/var` on macOS or a symlinked hosting root), which broke a second CSS provider build there.
- **Automatic updates name the installed major version.** Admin → Updates said automatic updates install new `0.x` releases; it now shows the installed major line, such as `1.x`, which is the range automatic updates stay within.
- **Updated MCP SDK dependencies.** `hono` and `@hono/node-server`, which the MCP SDK brings in, are updated to their patched releases.
- **Docker installs no longer offer a core update that cannot work.** In a container, the Update button, an uploaded `justflows.zip` and automatic core updates all failed with `EXDEV` (Docker's overlay filesystem cannot move the image's `node_modules`) and rolled back, and an update that did apply would have been lost when the container was recreated. The image now sets `JUSTFLOWS_CORE_UPDATES=image`: Admin → Updates still shows a newer release but explains how to update by rebuilding the image, the server refuses in-place core updates with `409 core_updates_managed_by_image`, and the Security Center points to the image instead of Updates. Plugin and theme updates still install from the admin.
- **A malformed or oversized request body gets a client error and a short log line.** A request whose JSON could not be parsed, or whose body was over the limit, was answered with a 500, and the log recorded the full parser error. It now gets a 400 (413 when too large, 415 for an unsupported encoding) and the log records only the method, path and error type, never the body.
- **Websites with their own database no longer leak connections.** When such a database's record changed, for example after a migration, the next request opened a new connection pool and the old one stayed open for good, with up to five connections each. Two first requests at once could also open two pools and lose one. Requests now share one pool, a replaced pool closes once nothing has used it for a minute, and any pool unused for 30 minutes closes until it is needed again.
- **A CAPTCHA setting no longer leaks into another website's security policy.** On a network, the CAPTCHA provider that widens the Content-Security-Policy was cached for two seconds for the whole installation, so one website's provider could be added to, or left out of, another website's policy. It is now cached per website.
- **hreflang links follow the permalink settings and are absolute.** On a post under a type base, such as `blog` for posts, the page's `<link rel="alternate" hreflang>` links were built from the slug alone (`/test-artikel` instead of `/blog/test-artikel`), so search engines got URLs that redirect. The same happened with a custom post structure such as `/%year%/%postname%/`. They now use each translation's own permalink, with its type base and language prefix, and include the site's address like the canonical link does.
- **AI agents' tool hints say what a call really does.** Tools that can change what visitors of the website see, or that email someone, now declare `openWorldHint: true`; before, all but two claimed a closed world. Tools that replace a value declare `destructiveHint: true`; only writes that add something stay `false`. AI apps may ask for confirmation more often. The in-admin assistant's red confirmation is still only for removing something. ([#159](https://github.com/JustFlows/justflows-ce/issues/159))
- **AI agents can list users with `users:read`.** `users_list`, `users_get` and `roles_list` were hidden unless the connection also had `users:manage` and the users & roles option, which only appears once `users:manage` is ticked. They now need only `users:read`. Adding, changing and removing users and roles still needs both, and the option on the consent screen says so. The in-admin assistant still has no user tools. ([#159](https://github.com/JustFlows/justflows-ce/issues/159))
- **AI agents never handle a password.** The `users_create` tool asked for an initial password. It now takes none: the person is emailed a single-use link, valid for three days, to choose their own. The management API's `POST /users` does the same when `password` is left out, and still accepts one. `users_update` takes only the fields it documents, and `users_get` no longer returns the date of birth, second-factor state or content. The connection hub leaves out any tool that asks for a password, key or other credential, and refuses calls that carry one, so this also holds for sites on an older version. ([#159](https://github.com/JustFlows/justflows-ce/issues/159))
- **A set-password link opens on the person's own site.** The link mailed for an account made by a plugin or an AI agent always used `APP_URL`, so on a network it pointed at the main website. It now uses the site's primary domain, and `APP_URL` when there is none. ([#159](https://github.com/JustFlows/justflows-ce/issues/159))
- **A plugin turned on at another website survives a restart.** The plugin's code is loaded once for the whole installation, but at startup only plugins turned on at the main site were loaded. A plugin that another website turned on while the main site had it off, such as Partners on partners.justflows.com, worked until the next restart and then answered 404 there while its admin screen still said active. Startup now also loads plugins that are on at other websites, provided the main site still installs them and makes them available to other sites. The main site also no longer unloads a plugin that a website with its own database still uses: that check only looked in the installation database.
- **Menu items limited to a role now show for additional roles too.** A menu item's role rule only checked the visitor's main role, so an item for a plugin's membership role (for example the Partners plugin's `publisher`) stayed hidden from members who hold that role next to their own. Pages already counted additional roles; menus now do the same.
- **The platform sees updates of its platform-only plugins.** The update check asked the Marketplace for its catalogue without the platform's headers, which the Marketplace page and installs do send. Unlisted packages that only the justflows.com platform may install, such as Partners, were therefore missing from the check, so **Check for updates** said everything was up to date while the Marketplace already showed a newer version.
- **A CDN no longer keeps a plugin's files broken after an update.** While a plugin is being updated or reinstalled, its files under `/ext/` answer 404 for a moment. That 404 had no cache header, so a CDN such as Bunny could keep serving it after the plugin was back, and pages loaded without the plugin's scripts and styles until the cache was purged. Unmatched `/ext/` and `/api/` requests now answer with `Cache-Control: private, no-store` and `CDN-Cache-Control: no-store`.
- **Sign-in pages can be edited and republished again.** Saving the member auth pages (`/login`, `/register`, `/forgot-password`, `/reset-password`) failed with "This slug produces a reserved platform URL", because the check that keeps other pages off those paths also caught the pages that own them. They now keep their fixed path; every other page is still refused.
- **Installing themes, plugins and updates works again on Windows.** When Justflows ran with Node.js directly on Windows, every package install failed with "This platform cannot contain archive writes", and the integrity check that follows refused to run. Node.js has no `O_NOFOLLOW` or `O_DIRECTORY` on Windows. There, each path is now checked with `lstat` before it is opened, and the opened file must be that same file, so a link or junction is still refused. The same check now covers the other files Justflows reads without following links: theme scripts and block assets, plugin block styles, and the integrity manifests and inventories. Before, these followed links on Windows. Linux and macOS, including the Docker image, are unchanged.
- **One anonymous request no longer runs a large site out of memory.** On a site with about 100,000 posts, `GET /api/v1/content?limit=100` and `/sitemap.xml` each stopped the server process. The content API built a separate link resolver for every item, and every resolver loaded the site's whole category table. Links now load categories only when the permalink structure uses `%category%`, and only for the entries being linked; a listing shares one resolver. The sitemap and static export read only each entry's identity, not its blocks and fields. On a 100,000-post test site, the content API now answers in under 0.1 s and the sitemap in about 6 s, without restarting the server.
- **Page views no longer slow down as a site grows.** Every public page request read every entry on the site twice: once to find which entry the URL belongs to, and once to look for per-entry cache headers, which also scanned every entry's fields. On a 100,000-post site a single post took about a second, and the site handled fewer than 2 requests a second. A request now reads only the entries its URL can belong to (by slug or id in the path, `?p=`, old URLs kept as redirects, and their translations), and a category page reads only that category's entries. On the same site a post now takes about 20 ms, and the site handles 38 requests a second with category pages in the mix and over 160 without. Migration `0063_content_lookup_indexes` adds an index on `(site_id, slug)` and an index for per-entry cache headers. On MySQL and MariaDB that index uses a virtual column, `content.has_cache_control`. Backups now skip generated columns, which the database computes itself.
- **Category and tag pages are paginated.** An archive page listed every entry in its category, so a large category was one huge page. Archives now show the site's **Posts per page** setting (10 by default), newest first, with a pager, at `/category/news/page/2` and so on. Paging and visibility filtering happen in the database. `/page/1` redirects to the archive's own URL, and a page past the last one is a 404.
- **Category and tag pages are cached.** Each archive page counted every entry in its category on every view, about 0.1 s for a 2,000-post category, so a 100,000-post site served only about 20 category pages a second. Archive pages are now cached for every visitor on sites without visibility rules, and saving content or changing terms clears them. On the same site category pages now handle 160 requests a second, and the whole site about 150 with category pages in the mix (it was 38).
- **The search index check no longer reads every entry each minute.** The `search.reconcile` job compares every entry with its search document once a minute, and read every full content and search row to do it: 2 to 11 seconds of database time each minute on a 100,000-post site. Migration `0064_search_reconcile_indexes` adds indexes that answer the check on their own (about 0.1 s on the same site) and refreshes the database's statistics so they are used immediately.

### Changed

- **`@justflows/sdk` is 1.0.0.** The SDK's compatibility rules in [docs/SDK-COMPATIBILITY.md](docs/SDK-COMPATIBILITY.md) are now a promise: no public contract is removed or changed incompatibly within 1.x. Nothing was removed for this release; `SDK_VERSION` and `ctx.runtime.sdk` report `1.0.0`.
- **The Docker image ships a current npm.** The npm bundled with `node:22-alpine` carries known-vulnerable dependencies. The image keeps npm for CSS provider builds, so it now installs npm 11.21.3, which scans clean (no high or critical findings).
- **The unused `@justflows/auth` and `@justflows/database` packages are gone.** Nothing in core or in any first-party plugin imported them: the server has its own database client and authentication in `apps/server`, and sandboxed plugins can only import `@justflows/sdk`. They were internal and never part of the plugin contract, but a hosted install shipped them, so a non-sandboxed plugin could have imported them by accident; such a plugin must use `@justflows/sdk` instead. Installs and release zips no longer build them or pull in `drizzle-orm`, `drizzle-kit` and `iron-session`.
- **The admin loads its reference data once instead of on every screen.** Content types, languages, roles, taxonomies and the block catalog are read by most admin screens when they open. Within a minute they are now answered from the page's memory, and screens that open at the same moment share one request. Any change you save in the admin clears them at once; a change made elsewhere, such as in another tab or by an AI agent, shows up within a minute. Every other admin request still reads fresh.
- **A limit on plugin sandbox processes.** Each sandboxed plugin runs in its own process per website, so a network with many websites could start more processes than the server can hold. At most `JF_SANDBOX_MAX_PROCESSES` (default 20) now run at once: starting another first stops the least recently used idle one, which starts again on its next call. When all are busy the new one starts anyway, so the limit never fails a request. See [Plugin sandbox](docs/PLUGIN-SANDBOX.md).
- **Menus and blog listings read less, and listings use an index.** Menu links, post listings and the recent-posts widget no longer read each linked page's or post's full content; listings read only what a card shows, including the excerpt and featured image. Migration `0066_content_listing_index` adds an index on a site's posts by type, language, status and date, so a listing page reads only its own rows instead of sorting the whole site, and drops the `status` and `type` indexes, which held too few distinct values to help and only slowed writes.
- **The memory cache has a size limit, and the filesystem cache keeps hot keys in memory.** `CACHE_DRIVER=memory` grew without bound; it now holds at most 10,000 entries and `CACHE_MEMORY_MAX_MB` (default 128), dropping the least recently used first and sweeping expired entries. The filesystem driver answers keys read or written in the last two seconds from memory (up to 2,000 keys and 32 MB) instead of reading the file again on every request. A delete or invalidation in the same process clears that copy at once. An hourly job now deletes expired cache files that nobody read again, which before stayed on disk for good; it reads only the end of each file. See [Drivers](docs/CACHE.md#drivers).
- **Fewer database reads on every request.** Host routing and each website's list of active plugins are now held in memory for a few seconds instead of being read on every request, including requests for files. Changes to sites, domains, workspaces and plugins clear them at once, and other processes pick them up within five seconds. A page render now reads languages, the active theme, permalink settings and general settings once instead of several times, and general settings in one query instead of nine. Stylesheets, images, fonts and page scripts skip the page-only parts of the Content-Security-Policy. A website with its own database no longer decrypts its password on every request. Each response no longer loads a module to tell plugins it finished, a public page only lists every plugin hook when debug mode wants the totals, and the object cache no longer re-reads its whole configuration on every use.
- **The installation database pool follows `DATABASE_POOL_MAX`.** The server ignored the setting and always opened at most 5 connections, so one slow query held a fifth of the pool. It now uses `DATABASE_POOL_MAX` (1–100, default 10). Separate tenant databases keep a pool of 5 each, since a server can hold many of them. On a 100,000-post test site the app's CPU, not the pool, limits throughput (about 240 requests a second on one process).

## [0.4.4]

### Added

- **An experimental plugin sandbox, off by default.** With `JF_PLUGIN_SANDBOX=on`, a plugin whose trust state is _Unverified_ runs its server code in its own process for each site, under Node's permission model. That process starts with an empty environment. It can read only its own folder and the SDK, and cannot write files, open network connections, start processes or workers, load addons, or import host code. Its `ctx` calls go through the host, which checks permissions and site scope and runs each call in the request that triggered it. Supported: `settings`, `data` (except transactions), `cache`, the plugin's own `secrets`, `logger`, hooks and HTTP routes. Every other namespace throws. Each process has limits on memory (128 MB), call time (2 s for hooks, 15 s for routes), parallel calls, and repeated crashes. A handler that runs too long stops its process, and the next call starts a fresh one. Needs Node.js 25 or later; on older versions an unverified plugin is not loaded while the sandbox is on. Admin apps and what plugins add to public pages are not covered yet, so this is not a complete sandbox. A hostile test plugin in CI checks that every way out is denied. See [docs/PLUGIN-SANDBOX.md](docs/PLUGIN-SANDBOX.md). ([#270](https://github.com/JustFlows/justflows-ce/issues/270))
- **Extension checker.** `justflows check <folder|.jfpkg>` reports manifest, permission, compatibility, security, packaging, theme, and accessibility problems in a plugin, theme, or CSS provider before it is published. It uses the installer's own manifest schema and archive extractor, compares API calls and hooks with the manifest's permissions, and flags dynamic code, SQL built from strings, unsanitized HTML, bundled secrets, inline scripts the CSP blocks, remote code, native binaries, source maps, missing templates, literal colors, and hidden focus outlines. Every finding has a stable rule id, severity, file and line, and a link to [the rule documentation](docs/EXTENSION-CHECKER.md). Reports are text or JSON, `--fail-on` sets the CI exit code, and `.justflows-check.json` records accepted findings. A GitHub Action (`.github/actions/extension-check`) runs it in CI, `@justflows/check` lets the Marketplace add its own rules, and, with `JF_EXTENSION_CHECKER=on`, **Extensions → Plugins → Check** runs it on an installed plugin (hidden by default, because it is meant for plugin authors). The hello-world example now passes it and declares a range that includes current Justflows. ([#97](https://github.com/JustFlows/justflows-ce/issues/97))
- **Custom code.** **Security → Custom code** adds analytics, tag managers, widgets, and small scripts to public pages, site-wide or on chosen pages, in the head or at the start or end of the body. A library covers Google Analytics 4, Google Tag Manager, Plausible, Matomo, Meta Pixel, and Microsoft Clarity with named settings instead of raw code; inline and external scripts and sanitized markup are also possible. Only the new `code:manage` capability, held by administrators by default, opens it. Inline scripts are allowed in the Content Security Policy by their exact hash and external ones only from an allowlist of https origins; `'unsafe-inline'` is never added. Snippets can wait for preferences, analytics, or marketing consent through the consent tool. A snippet can be limited to environments, `JF_CUSTOM_CODE=off` turns all custom code off on an installation such as staging, and safe mode switches every snippet off at once. Saves are validated with errors and warnings, kept as versions, and audited as `custom_code.changed` with a diff and the author. See [Custom code](docs/CUSTOM-CODE.md). ([#94](https://github.com/JustFlows/justflows-ce/issues/94))
- **Single sign-on and required second factors for staff.** **Security → Sign-in** has two parts. The first lists the roles that must use a second factor (an authenticator app or a passkey), and the server enforces it. Until an account in such a role adds one, every admin API except enrolling a factor, changing the password, managing sessions and signing out answers `403` (`mfa_enrollment_required`), and the admin shows a banner that links to **Users → Your account**. While the policy applies, the last factor cannot be removed. The passkey policy's _Require_ mode is now enforced the same way (`passkey_enrollment_required`). The second part adds up to five OpenID Connect providers (Entra ID, Google Workspace, Okta, Keycloak and others), shown as "Continue with …" buttons on the staff sign-in page. Sign-in uses the Authorization Code flow with PKCE, state and nonce, and the ID token is checked against the provider's keys. Providers only sign people in to existing accounts. The first time, a verified email address finds the account, optionally only in allowed domains. From then on, the provider's stable subject identifies it. Nobody is created, and an account already linked to another identity at that provider is not linked again by address. A provider sign-in counts as two-factor only when its ID token proves it (`amr` or `acr`); otherwise an account with its own factor is asked for it before a session is created. Password sign-in keeps working. Client secrets are encrypted and write-only, and issuers must use https. Linked identities are listed and can be unlinked under **Users → Your account**. Migration `0062_user_identities` adds the `user_identities` table. New audit actions: `auth.identity_linked`, `auth.identity_unlinked`, `security.mfa_policy_changed`, `security.oidc_providers_changed`. SAML is not supported yet. See [docs/AUTH.md](docs/AUTH.md). ([#54](https://github.com/JustFlows/justflows-ce/issues/54))
- **Plugin trust states.** Every installed plugin is now _Verified by Justflows_, _Trusted by you_, _Legacy trust_ or _Unverified_. **Plugins** shows the state, and a new Security Center check, **Plugin verification**, counts them. Both stay hidden until this installation has received an attestation list from Justflows, unless the plugin sandbox is on. Verified comes only from a signed attestation feed that names one release's package id, version and archive digest. The feed is refreshed every six hours and verified again on every read. A missing, tampered or expired feed verifies nothing, and a release the advisory feed revokes is never verified. An update has a new digest, so it starts unverified. On a single self-hosted site, an administrator can trust their own exact build with their password. This is never available on a multisite network or with `JF_OPERATOR_TRUST=off`. Plugins installed before this release keep _Legacy trust_ for 90 days. New audit actions: `extension.trust_changed`, `extension.operator_trusted`, `extension.operator_untrusted`. This is the first part of the plugin sandbox. Every plugin still runs in the server process with full access, and nothing is sandboxed yet. See [docs/EXTENSION-TRUST.md](docs/EXTENSION-TRUST.md). ([#270](https://github.com/JustFlows/justflows-ce/issues/270))
- **Date of birth on the account.** Members can add their date of birth under **Personal details** on their account page, and administrators can set it on a user's page under Users. It is optional, shown only to the member and administrators, part of the member's data download, and removed with the account. Plugins read it as `birthDate` from `ctx.users.find` and `ctx.users.get` to check age limits (Bookings uses it for classes with an age range) and hear about changes through `user.updated`. Changes are audited as `user.birth_date_changed`, without the date. Migration `0060_user_birth_date` adds the `users.birth_date` column. ([#334](https://github.com/JustFlows/justflows-ce/issues/334))
- **Plugins can delete the accounts they made.** `ctx.users.delete({ userId } | { email }, actor)` (permission `users:manage`) deletes an account only when every role it holds is one the calling plugin registered, so never an administrator, a member who signed up, or someone another plugin manages. Bookings uses it to remove its demo accounts.
- **Plugins keep a member's date of birth on the account.** `ctx.users.updateProfile(target, { birthDate }, actor)` (permission `users:manage`) sets it on the acting member's own account, or on an account whose every role the plugin registered, so the date lives in one place. Bookings uses it when someone takes over their own participant profile.
- **Members handle their own data.** A new account page, **Your data** (`/account-data`), is added to every site next to **Your account** and linked from it. Signed-in members can see how much the site and each plugin keep about them, download all of it, and ask for it to be removed. The member first confirms their email address once through a signed link, because plugins also find guest bookings and orders by address and accounts are made without checking it. A removal request needs the member's password and appears under **Users → Data requests** with an answer due in 30 days. Completing it erases everywhere, keeps what the law requires, deletes the account, and emails the member what was kept. Declining it sends the member your reason, and members can withdraw a request until it is handled. Both features can be turned off under **Users → Data requests → Your data page**, and the server enforces that. The page is built from a new **Your data** block (`core.account-data`) that can go on any account page. Migration `0059_data_requests` adds the `data_requests` table. New email templates, each customizable under **Settings → Emails**: `core.data-address-confirmation`, `core.data-request-received`, `core.data-request-completed`, `core.data-request-declined`, and `core.data-request-admin` for the administrator. New audit actions: `privacy.address_confirmed`, `privacy.request_created`, `privacy.request_cancelled`, `privacy.request_completed`, `privacy.request_declined`. ([#330](https://github.com/JustFlows/justflows-ce/issues/330))
- **One place for data requests, across every plugin.** A user's page has a **Personal data** section to download everything the site keeps about that person or erase it, and **Users → Data requests** does the same by email address for people without an account, such as guests who booked, ordered, or filled in a form. Core includes its own content, comments, and audit trail, and asks every active plugin through the new `privacy.providers` filter (`PrivacyProvider` in the SDK); the results go into one download, and erasure runs across all of them with a per-plugin report. Erasure removes what the law does not require. Financial records are kept for the period set under **Records kept by law** (default 7 years from the end of the record's year), reduced to what bookkeeping needs, and each plugin reports what it kept and until when. Every request is audited (`privacy.exported`, `privacy.erased`) without the address. Core no longer guesses at Forms entries in plugin data; Forms answers for itself. Plugins no longer offer their own data-request pages. ([#330](https://github.com/JustFlows/justflows-ce/issues/330))
- **Plugins can invite the people they make accounts for.** `ctx.users.sendPasswordSetup({ userId } | { email }, actor)` emails a single-use link, valid three days, to choose a password on the sign-in pages the account belongs to (admin pages for staff, the site's for members). It uses the new _Account invitation_ email template (`core.account-invite`), works whether or not self-service password reset is enabled, replaces any earlier reset link, and is recorded in the audit log as `auth.password_setup_sent`. A plugin can only invite users who hold a role it registered, and needs the `users:manage` permission. Bookings uses it when it makes a sign-in account for a team member. ([#321](https://github.com/JustFlows/justflows-ce/issues/321))
- **Plugins can make guarded outbound HTTP requests.** `ctx.outbound.fetch(url, { method, headers, body, timeoutMs, maxBytes })` is available to plugins with the `network:outbound` permission. It applies the host's SSRF guard to the URL and every redirect hop, pins DNS to the checked address, allows only ports 80 and 443, and bounds time (default 15 s, at most 30 s) and body size (default 1 MB, at most 10 MB). Failures come back as `{ ok: false, code: "blocked" | "too_large" | "timeout" | "failed" }` instead of throwing. Bookings uses it to read linked calendars. ([#329](https://github.com/JustFlows/justflows-ce/issues/329))
- **Plugins can find and search site users.** `ctx.users.find({ email })` (or `{ userId }`) returns the account with all its roles, or null; the address is matched case-insensitively. `ctx.users.search({ query, limit })` lists accounts whose email, username, or name contains the text, so staff can pick an existing account. Bookings uses it to put credits a customer bought or was given on their existing account. Needs the `users:read` permission. ([#328](https://github.com/JustFlows/justflows-ce/issues/328))
- **Several plugins can add sections to one content type's editor.** Each plugin page registered for a content type (an `adminMenu` item with `contentType` and an `adminApp` route) is embedded in that type's editor, and the sections each page publishes are listed together in the editor menu. Saving asks every embedded page to save, and the first one that refuses stops the save. Before, only the first plugin's page was shown, so an add-on could not extend another plugin's products. Booking products now use Shop's categories there instead of keeping a second Bookings category. ([#327](https://github.com/JustFlows/justflows-ce/issues/327))
- **Bookings can be controlled per website in multisite.** When the plugin is installed, Platform defaults and each website's limits show a Bookings switch and limits for services, staff, locations, and resources. Turning it off hides Bookings and blocks its routes for that website; configured resource limits are enforced when records are created. ([#327](https://github.com/JustFlows/justflows-ce/issues/327))
- **The Ashley salon theme integrates with Bookings, Shop, and Forms.** Its new booking-page pattern combines live services with the full appointment flow, its contact pattern uses the Forms contact form, and its responsive styling now carries Ashley's warm salon design through booking management, product, cart, checkout, payment, and contact controls. Existing appointment calls to action lead to the `/book` page Bookings creates. ([#327](https://github.com/JustFlows/justflows-ce/issues/327))
- **Booking management separates account and guest access.** Signed-in customers manage their own booking on the session-only `/manage-booking?b=<booking-id>` account page. Guest bookings use the public `/booking?b=<booking-id>&t=<secret>` page; the booking id identifies the record while the separate hashed, expiring secret authorizes access. ([#327](https://github.com/JustFlows/justflows-ce/issues/327))
- **Booking, order, and payment records link to each other.** A booking's Shop payment reference opens its order; the order's contributed booking reference opens the booking; and order payments open their payment attempts, which link back to the order. Staff can follow the whole transaction in either direction without searching or copying ids. ([#327](https://github.com/JustFlows/justflows-ce/issues/327))
- **Booking options can increase the Shop price.** Variations and add-ons now have an additional-price field, show the increase to customers, and add it to the service product during Shop checkout. The amount is resolved from the saved booking on the server and follows Shop's normal tax, discount, order, payment, invoice, and refund handling. ([#327](https://github.com/JustFlows/justflows-ce/issues/327))
- **Calendar bookings show details on hover or keyboard focus.** The preview includes time, customer contact, service options, duration, status, staff, location, payment, source, and a relevant cancellation or failure reason; clicking still opens the full booking. ([#325](https://github.com/JustFlows/justflows-ce/issues/325))
- **Booking products no longer enter Shop fulfillment.** Shop now retains shipping eligibility on every sold line and excludes virtual booking services from shipment quantities, carrier labels, and fulfillment API operations. Existing booking orders are also recognized from their contributed booking reference, so their order page no longer shows _Ship items_. ([#327](https://github.com/JustFlows/justflows-ce/issues/327))
- **Booking services can prevent customer rescheduling.** A new _Allow customers to reschedule_ switch under the product's Booking policy controls guest and signed-in self-service. Turning it off removes the front-end action and makes the customer API refuse rescheduling; staff can still move the booking. Existing services remain enabled by default. ([#325](https://github.com/JustFlows/justflows-ce/issues/325))

- **Backups are complete, encrypted snapshots.** A `.jfbackup` file now holds every site table, including accounts with their passwords and passkeys, API keys, roles, webhooks, email templates, and the audit log; each plugin's activation, data, settings, and own tables (also from a plugin's separate database); private files and the site's own themes; and the original archive of every installed plugin, theme, and CSS provider. Each file is encrypted with AES-256-GCM using a passphrase of at least 12 characters; automatic backups keep theirs encrypted on the server. Secrets the database encrypts with `APP_SECRET` are carried inside the encrypted file and re-encrypted for the installation that restores it. Restoring installs packages through the normal signature and digest checks, gives records new ids when the backup comes from another site, restarts the plugins that were active, and then restores their rows. A snapshot of the target is taken first, so a failed or cancelled restore puts it back. Backup and restore jobs live in the database (migration `0061_backup_jobs`), so any server process can report progress, serve the download, or cancel, and an interrupted restore is rolled back by the next process. Backups from Justflows 0.4 still restore their content, settings, and media. ([#257](https://github.com/JustFlows/justflows-ce/issues/257))
- **One backup for the whole network.** On the installation root, Admin → Tools can back up the root site and every subsite of its workspace into one file, including sites that use a separate database, by hand or on the automatic schedule. A platform operator can restore it onto a clean installation: each subsite's addresses and database (the workspace database, the one from the backup, or another) are reviewed and tested first, the root site is restored before the subsites, subsites stay offline until every site is restored, and a failure or cancellation removes them and puts the root site and the installation settings back. Custom domains come back pending until their DNS is checked. The restore is audited as `backup.network_restored`. ([#257](https://github.com/JustFlows/justflows-ce/issues/257))
- **Unknown multisite addresses now get a clean website-not-found page.** An unassigned hostname returns HTTP 404 with a self-contained Justflows system design instead of plain `Site not found` text. On the root site, Design → Error pages has a Website not found selector while `JF_MULTISITE=true`: choose any published page to render it with its normal theme design, or keep the Justflows default. A strict public-asset allowlist serves that page's CSS, scripts, plugin bundles and public media through the unknown hostname, satisfying browser same-origin protections without exposing API, admin, authentication or extension routes; navigation and forms go to the root site's real origin. The selector is hidden on other sites and while multisite is off. No matching Public Roadmap issue currently exists.
- **The setup wizard knows when a hosting panel installed the site.** A panel integration writes `INSTALL_HOST` in `.env` (`plesk` or `cpanel`; anything else is ignored). The account step then says the setup key is shown in that panel, and keeps the steps for finding `install-token/TOKEN.txt` under "Can't find it?". The panel can also open the setup page with the key in the link (`/install#setup-key=…`). The wizard fills it in only for a known panel, and always removes it from the address bar at once. The part after `#` is never sent to the server, and the server still checks the key as before. ([#288](https://github.com/JustFlows/justflows-ce/issues/288))
- **A new workspace's owner gets an email with their site details.** Every way of creating a workspace sends it: public signup, Admin → Platform, the management API and plugins with `ctx.tenancy`. It contains the site name, the site address, the admin sign-in address under that site's own admin path, and the email address to sign in with. The password is never in the email. The email is sent after the workspace is created, and a failed send never fails or undoes it. Each send is recorded in the main site's audit log as `workspace.created_mail`, with the reason when it fails. The new "Site created" email template (`core.site-created`) is listed only on the main site.
- **Block documents have one written contract for the coming visual site builder.** [docs/BUILDER-DOCUMENT.md](docs/BUILDER-DOCUMENT.md) lists every place blocks are stored, from pages, revisions and headers to the footer, templates, reusable blocks, patterns, widget areas and mega menus. It sets the node shape, id rules, nesting rules, the order styles are applied in, and how block migrations work. `@justflows/blocks` now exports the matching tools. `validateBlockDocument` reports bad ids, nesting, unknown types and loops without changing anything, and `canNestBlock` is the one nesting rule that the builder's drag-and-drop uses too. `reassignBlockIds` and `repairBlockIds` handle copies and imported data. `BlockMigrator` upgrades block props one version at a time without changing its input, and keeps the original when a step fails. Saving a document now keeps only `id`, `type`, `version`, `props`, `children` and the new optional `editor` label and lock. Any other key on a block is dropped. The new `containerLayout`, `styleRef` and `breakpoints` props only accept fixed lists of values and are dropped when invalid. Nothing renders them yet, and documents without them look exactly the same. Patterns accept the `editor` field too (`PatternBlockEditorMetaSchema` in the SDK). ([#293](https://github.com/JustFlows/justflows-ce/issues/293))
- **Pages, posts, the header, the footer and templates now open in the same builder layout.** The top bar holds the title, save state, preview, save, publish and a back button that asks first when there are unsaved changes. Under it, a toolbar shows what is being edited. The global header, footer and templates get a highlighted badge with the note that changes reach every page that uses them. The toolbar also has undo and redo, Desktop, Tablet and Mobile preview widths, zoom (50, 75 or 100%), the light or dark preview, and buttons that hide the block library or settings panel to give the canvas more room. Breadcrumbs above the canvas show where the selected block sits and select any parent with one click. Block settings are split into Content, Style, Layout, Responsive (device visibility), Interactions (animation) and Advanced (classes, custom CSS, JSON) tabs that work with the arrow keys. Panel, width, zoom and tab choices are remembered per user in the browser and never saved into the page. In the theme builder, the header, footer and templates now fill the whole screen in this layout instead of sitting under the customizer's own top bar and tabs. A Site tab next to Blocks lists every theme builder section, and also holds the template slots or the header list, default and language controls. Each part's Save draft, Publish and Save as theme buttons move into the top bar. The templates part opens the first template instead of an empty canvas. Links such as `?tab=footer` still open the right part. Loading the page builder can be retried after an error, and the Menus page no longer loads the builder until a mega-menu region switches to custom blocks. The preview widths narrow the canvas but do not yet switch the theme's mobile and tablet styles. ([#294](https://github.com/JustFlows/justflows-ce/issues/294))
- **Dragging blocks on the builder canvas is more predictable.** While you drag, every drop zone shows whether the block may go there. A valid zone says "Release to add Paragraph here" or "Release to move Paragraph here". A zone that can't take it is dimmed, and hovering it gives the reason, such as "Column can't go inside Section." A refused drop never changes the page, and the reason is also shown after you let go. Every drop result is announced to screen readers. One set of rules now decides every drop, whether you move a block or add one from the library. They refuse blocks that don't fit the container, a block dropped onto itself or into its own contents, and areas this builder doesn't edit. Moves between the page header and the body keep working on pages that edit both. Press Escape to cancel a drag, and an interrupted touch or pen gesture also cancels instead of dropping. The canvas scrolls when you drag near its edge. Blocks can be dragged from the library on touch screens: swipe up and down to scroll the list, and drag sideways to pick a block up. Library items can also be added with the keyboard. The block under the pointer gets an outline. Links and forms inside block previews no longer leave the builder or submit when clicked; use Preview to test them. ([#295](https://github.com/JustFlows/justflows-ce/issues/295))
- **A Layers panel shows the whole page as a tree.** It sits next to Blocks in the builder's left column and lists every block in document order. Branches expand and collapse, and the block selected on the canvas is opened up and highlighted. Search finds blocks by name, type, editor label or the text they show, including inside collapsed branches. Arrow keys move through the tree, and Enter selects. Alt+Up and Alt+Down move a block among its neighbours, Alt+Right puts it inside the block above, and Alt+Left moves it out of its container. Every move is announced, uses the same rules as dragging on the canvas, keeps the block's id and is one undo step. A refused move changes nothing and says why. "Move to…" lists every container the selected block may go into. Blocks can also be dragged within the tree. F2 or a double-click gives a block a name that only editors see, which is never published. Icons mark reusable blocks, blocks hidden on some devices, locked blocks, blocks whose plugin is unavailable, and blocks that show page or site content. Very long pages only draw the rows in view, so the panel stays fast. ([#296](https://github.com/JustFlows/justflows-ce/issues/296))
- **More of a block's text is edited where it appears.** Besides paragraphs, headings and quotes, you can now edit quote attributions, button labels, call-to-action and hero headings, text and button labels, image captions and alt text, and list items on the canvas. Double-click a selected image, or press Enter, to replace it from the media library. Selected video, audio and file blocks get a Replace button, and you can double-click them too. The picker only lists media of the right kind. Videos can also get, change or lose a poster image. Captions, and a file's link text, are edited in place. The picker refuses unsafe media addresses with a message. A button's link is edited next to it, and unsafe or malformed links are refused with a message instead of quietly becoming `#`; the same check applies to links in rich text. Escape now cancels an edit instead of saving it. Typing in Chinese, Japanese, Korean and other input-method languages no longer ends the edit when Enter picks a character. Fields follow the direction of the text you type, have a screen-reader label, respect a maximum length, and paste as plain text. The formatting toolbar only offers what a field allows. Blocks declare which props can be edited this way with a new `inline` contract. Plugin blocks can opt in through the SDK by marking the element with `data-jf-inline`. Their fields are plain text, and nothing else in plugin markup is made editable. ([#297](https://github.com/JustFlows/justflows-ce/issues/297))
- **Select several blocks and act on them at once, from a menu or the keyboard.** Ctrl-click (⌘ on a Mac) adds a block to the selection, and Shift-click selects every block between two blocks. Both work on the canvas and in the Layers panel, where Shift with the arrow keys and Ctrl+Space also work. A selection only holds blocks that sit side by side in the same container. A block from another container, or from the header while page blocks are selected, is refused with a message. Right-click, the new "⋯" button on a block, Shift+F10 or the context-menu key opens a menu with these actions:
  - Duplicate, copy, cut, paste and delete.
  - Group and ungroup.
  - Reset style.
  - Save as reusable block, which saves the selection and links it in its place.
  - Save as pattern.

  Actions that can't be used stay in the menu, greyed out, with the reason underneath. The shortcuts are ⌘/Ctrl+D, C, X, V and G, ⌘/Ctrl+Shift+G, and Delete. They never act while you type in a field or edit text. With several blocks selected, the settings panel lists them, offers the batch actions, and shows the style settings they all share. Each action is one undo step. Copied blocks also paste into another tab or document. Pasted data is cleaned the same way as a save and gets new ids. Plain text pasted onto the canvas becomes paragraphs, never markup. Blocks can be locked against moving, removing or editing. A locked block shows a lock icon, and its locked actions and settings are disabled with an explanation. Locks are now enforced by the server too: a save that moves, removes or edits a locked block, or changes its locks, is refused with 403 and `code: "block_locked"` for anyone without the new `content:locks:manage` capability. This covers the admin, the management API and MCP, and restoring a revision. Administrators and editors have the capability by default. Copies never keep the original's locks. `@justflows/blocks` exports `blockLockViolations` and the clipboard helpers `serializeBlockClipboard`, `parseBlockClipboard` and `plainTextToBlocks`. ([#298](https://github.com/JustFlows/justflows-ce/issues/298))

- **Lay out sections, containers, groups and columns as rows, columns or grids without CSS.** The Layout tab of a container has four choices: Stack (as before), Row, Column and Grid. Rows and columns can set line wrapping, horizontal and vertical alignment, and the gap on the theme's spacing scale. Grids can set 1 to 12 equal columns. Rows and grids stack into one column on phones unless you turn that off. A block inside a row can take a share of it (a quarter to the whole row, gaps included, so two halves or three thirds fit exactly) and fill the free space. Any block can clip or scroll content that doesn't fit. A group or container can render as a section, article, aside, header, footer or navigation element for screen readers and search engines. A header or footer inside another header or footer is not offered. Blocks always keep their order, on screen and for screen readers, because no layout option reorders them. When a grid's explicit placement shows blocks out of reading order, the builder says so and can reorder them to match. The selected block on the canvas shows its padding and, for a row or grid, its tracks. Handles change the top and bottom padding and the minimum height by dragging or with the arrow keys, and snap to the theme's spacing steps and to 5vh steps. The canvas now shows a block's spacing, size and colours as the page will, including for paragraphs and headings, which previously lost them. The layout is stored in the `containerLayout` prop and rendered with the new `jf-cl` classes and platform CSS in `/theme.css`. Pages without these settings render exactly as before. ([#299](https://github.com/JustFlows/justflows-ce/issues/299))
- **The Tablet and Mobile previews now show the page as a phone or tablet would.** The theme's own responsive rules, "stack on phones", and device visibility follow the canvas width instead of the browser window, so you no longer need to shrink the window to see them. Next to Desktop, Tablet and Mobile, a width field sets any preview width from 320 to 1920 pixels, and the toolbar shows the measured canvas width and which breakpoint it falls in. Previewing never changes the page. The Responsive tab of a block's settings is where tablet and mobile values are set. It shows, for each setting, the value in effect and where it comes from (desktop, tablet or mobile), lets you set a different value for tablet (1024px and narrower) or mobile (600px and narrower), and resets one setting at a time back to inheriting. Mobile inherits from tablet, and tablet from desktop. You can override spacing, width, maximum width, minimum height, text alignment and a new text size step; a block in a row or grid can also change its alignment, grid span and position, and its order; a row or grid can change its direction, wrapping, alignment, gap and column count. The tab warns about content hidden at that width, a custom order that differs from reading order, extra-small text, a maximum width wider than the screen, rows kept on one line, and very tall or very spacious blocks. The canvas, the published page and these warnings use the same rules; the page writes them as a small per-block style under the block's own class, tablet first, then mobile, always in the same order. Pages without overrides render exactly as before, including the existing grid behaviour on tablets and phones. Media queries in `/theme.css?scope=…&widths=canvas` that only test width become container queries on the builder canvas; all other media queries are unchanged. ([#300](https://github.com/JustFlows/justflows-ce/issues/300))
- **Global styles and reusable style presets inside the builder.** A new Styles tab in the builder's left column edits the theme's colours, dark-mode colours, typography, headings, spacing, corners, shadows and widths next to the page they affect. Every setting says whether it is the theme's own value or one changed for this site, and resets to the theme's value with one click. Changes show on the canvas at once, are saved as the theme draft, and go live when you publish; the panel says what they reach, and Revert to published undoes the draft. Administrators and editors can change them; others see a note. Style presets are named sets of spacing, size, corners, shadows and colours. In a block's Style tab you choose a preset, save the block's own values as a new preset, move them into the preset it uses, or detach and keep the values. Changing a preset changes every block that uses it, on every page, because a block stores only the preset's id and the values come from one place. The Styles tab lists presets, shows where each is used (pages by type, header, footer, templates, reusable blocks, patterns) before you delete one, and edits them with the same controls a block has. Preset edits are a draft until you publish, together with the global styles. Each style value in the inspector now names its source (set on this block, set for tablet or mobile, from the preset, or from the theme) and resets only that layer. `/api/style-presets` lists, saves, deletes, publishes and discards presets and reports usage; publishing is recorded in the audit log as `design.presets_published`. `style-presets` is now a reserved plugin API namespace. The management API has the same routes under `/api/manage/v1/style-presets`, and the assistant has `style_presets_list`, `style_presets_save`, `style_presets_delete`, `style_presets_usage`, `style_presets_publish` and `style_presets_discard`. Presets render as one class each in `/theme.css`, always in the same order; a block's own values still win. Templates can now set starting styles for the content they wrap: in the theme builder's Templates part, "Content defaults" sets values per block type, such as centred headings on the Page template. They apply beneath each block's own values on the published page and on the builder canvas, without changing the page itself, and the inspector names them "From the template". Templates read and write them as `templateDefaults` on `/api/templates/:slug` and in the management API; theme template files can ship them too. Existing theme settings, block styles, theme variables and custom CSS work as before. ([#301](https://github.com/JustFlows/justflows-ce/issues/301))
- **The page builder shows a page's real surroundings.** The header the page uses, the template it renders through and the footer now appear around the content on the canvas, read-only and marked site-wide. The page's own title and date are real; menus and other content that depends on the visitor show stand-ins, and a note says so. Clicking a region never changes it: it opens a notice saying where the part comes from (your override, a draft, the theme or a plugin) and what a change would reach, with a button that opens the theme builder on that part. Back returns to the page with the same block selected; the preview width and zoom are remembered as before. The new Site tab lists the header, template and footer with their sources and the template order for this page, most specific first, with the match marked. In the theme builder, every template says whether it is the theme's own or your override, a customised template can be compared with the theme's version and that version copied back before saving, and the link from a page opens the right template. `GET /api/templates/resolve?context=1` returns the resolved template, its candidate chain with sources, the page's header and the footer. ([#303](https://github.com/JustFlows/justflows-ce/issues/303))
- **Reusable blocks are edited as their own documents, and nothing changes on other pages until you publish.** A linked reusable block now shows its content on the canvas under a "Linked" label, with a note when its source has unpublished changes. Its settings say where it is used (counting places you can't open without naming them) and offer to edit the source, detach a local copy, or link another block. "Edit the source" opens the reusable block in the builder with all the usual tools. Saving there makes a draft that only previews show; Publish says how many places will change first. The editor also has revisions, rename, duplicate, discard, and delete, which asks a second time when the block is still used. Back returns to the page with the same block selected. Detaching replaces the link with an independent copy that has new ids and no locks. In the pattern library, synced patterns say "Insert linked" and ordinary ones say they insert a copy. Saving a reusable block that would contain itself, or nest more than four deep, is refused with the reason; a deleted source shows a placeholder you can fix. The same draft, publish, usage and confirmed delete are available in the management API and to the assistant (`reusable_blocks_usage`, `reusable_blocks_publish`, `reusable_blocks_discard`). ([#304](https://github.com/JustFlows/justflows-ce/issues/304))
- **The page builder saves your draft for you and keeps unsaved changes in the browser.** A few seconds after you stop editing, the draft saves itself. Autosave never publishes, and the top bar shows when it is autosaving, saved, failed or out of date. A failed autosave is shown and tried again after 15 seconds. Changes made while a save is running are kept and saved next. Every edit is also kept in this browser until it reaches the server. After a reload, a closed or crashed tab, or an expired session, the builder offers to restore them. When someone else changed the page or its draft in the meantime, the builder stops saving and says who changed it, where it knows. Your edits stay on screen, and you choose between loading the latest version and saving yours over it after a confirmation. Loading the latest version keeps your edits as a copy you can restore. Undo now treats typing in one block as one step, but never merges a move, insert, delete or paste with the edits around it, however quickly they follow each other. ([#302](https://github.com/JustFlows/justflows-ce/issues/302))
- **Compare and restore earlier versions from the builder.** A Revisions button in the top bar of the page builder, the header, the footer and templates lists earlier versions with their date and author. Picking one shows what restoring it would add, remove, change or move compared with what is on screen. For pages, restoring saves the version as the page's draft, and the published page only changes when you publish. If you have unsaved edits, the builder asks first and keeps them in the browser so you can restore them afterwards. For the header, footer and templates, restoring loads the version into the editor, and you save or publish it as usual. Every save of the header library, footer, widget areas and template overrides is now kept as a version, including saves through the management API. Migration `0058_document_history` adds the `document_history` table, the 30 newest versions of each document are kept, and `/api/document-history` lists them for the people who can edit the theme. `document-history` is now a reserved plugin API namespace. Publishing the header, footer or a template is recorded in the audit log as `design.part_published`, with the part as target and the new revision as detail. Resetting a template to the theme's version is recorded as `design.part_reset`. ([#302](https://github.com/JustFlows/justflows-ce/issues/302))
- **Plugin blocks can tell the page builder how to insert, preview and edit them.** `PluginBlockDefinition` in `@justflows/sdk` takes new optional fields, all described in [docs/BLOCK-CONTRACT.md](docs/BLOCK-CONTRACT.md). `keywords` are matched by the block library search, and the search now also matches descriptions. `parents` limits where a block may be placed, using the same nesting rule as dragging, the Layers panel and paste. `defaults` sets the props a new block starts with, after checking them with the block's own `validateProps`. `deprecated` takes a block out of the library while pages that use it keep working. `actions` adds one-click changes to the block's actions menu and, optionally, its canvas toolbar. They are one undo step and are refused on locked blocks. `preview` chooses between the block's own render and a placeholder, and sets sample props and a minimum height. `supports.containerLayout` lets a plugin container become a row, column or grid. `migrations` upgrade props stored at an older `version` before the block renders or previews, and before the builder shows it, so the next save stores the current version. `apiVersion` names the contract version (`BLOCK_API_VERSION`, now 1). A block with an unsupported `apiVersion` or a gap in its migrations is refused when the plugin activates, with the reason. The builder now inserts plugin blocks at their registered version with their schema defaults; before, they always started at version 1 with no props. A plugin preview now always shows its state: loading, an empty render, a failure or an 8-second timeout with Try again, or "Unavailable block" when the plugin is switched off. Before, these left the block blank. `GET /api/blocks` returns the contract fields. The SDK API check now also fails when a member of `PluginBlockDefinition`, `PluginBlockField` or `BlockPattern` is removed or becomes required. ([#305](https://github.com/JustFlows/justflows-ce/issues/305))
- **The builder canvas shows pages as the site does, labels where it can't, and never loses a block it can't show.** A Hero, Call to action or other core block with a missing setting now gets the same default on the canvas as on the page; before, a Hero added through the API or a pattern could show left-aligned in the builder and centred on the site. Tab headings, the table of contents, code blocks and grids now carry the same classes as on the page, so theme styles apply to them in the builder too. Plugin blocks keep their own markup on the canvas, including their classes, sectioning elements, ARIA attributes, simple SVG icons and layout styles, so they look as they do on the page; the preview still removes scripts, handlers, forms, CSS that loads anything, and positioning. Blocks that show something only the served page knows (site logo, title and menus, breadcrumbs, content lists, the table of contents, search and account forms, login links, the language switcher, the colour scheme toggle, embeds) show a "Preview" tag on hover that says why. A block whose plugin or theme is switched off now offers recovery in its settings: what is stored (type, provider, version, id, settings and nested blocks), Try again after switching the extension back on, Copy data, Download data, Manage extensions, Replace with another block (keeping its id and every matching setting) and Remove; Replace and Remove always ask first and say what would be lost. Deprecated blocks show a note on the canvas and offer their replacement. A block whose stored version could not be upgraded shows its stored settings with a note saying so. If drawing one block on the canvas fails, only that block shows a notice with Try again; the rest of the builder keeps working and the document is not changed. Saving keeps blocks whose extension is off exactly as stored, and they show again unchanged once it is back. A new test renders every core block with both the builder and the public renderer and fails on any difference. [docs/BUILDER-PREVIEW.md](docs/BUILDER-PREVIEW.md) lists every deliberate difference and the recovery options. ([#306](https://github.com/JustFlows/justflows-ce/issues/306))
- **The page builder is easier to use with a keyboard, a screen reader, touch and high contrast, and checks pages for common accessibility problems.** A new Checks tab lists problems in the document as you edit: links and buttons without text, empty headings, low text contrast from colours set in the builder, images without alt text, buttons without a link, skipped heading levels, extra level-1 headings, headings or buttons hidden on phones, reading orders that differ from what the screen shows, meaningful icons without a label, and tables without a header row. Each item says whether it is a problem, something to review, or a check that could not run (colours from the theme, plugin blocks, Custom HTML), and selecting it opens the block and the settings tab that fixes it, with focus on the field to change. The tab shows how many problems there are, and the panel says that the checks help but do not prove a page is accessible. The checks are `checkAccessibility` in `@justflows/blocks`. Every block on the canvas can now be reached with Tab and selected with Enter or Space from its name. Press `?` or Shortcuts in the toolbar for every keyboard path in the builder; grid placement is the one action without a shortcut, and uses the Grid placement fields instead. Canvas toolbar buttons are at least 24 by 24 pixels, and 44 by 44 on touch screens. In Windows high contrast and other forced-colours modes, the selected block and focused controls keep a visible outline. The canvas uses the page's language and writing direction, so Arabic, Hebrew and other right-to-left content reads and aligns as it will be published, and arrow keys in Layers follow the direction. Messages with a number use each language's plural forms: "1 block" instead of "1 blocks", and the right forms for 1, 2–4 and 5 or more in Polish, Russian and Ukrainian. [docs/BUILDER-ACCESSIBILITY.md](docs/BUILDER-ACCESSIBILITY.md) lists the keyboard paths, what the checks do and don't do, and a manual test checklist. ([#307](https://github.com/JustFlows/justflows-ce/issues/307))
- **The page builder stays fast on long pages.** Editing one block, typing in it, or undoing now redraws only that block and its section instead of every block on the page; on a 1,000-block page one edit went from redrawing 1,000 previews to 2, and selecting another block from 1,000 to at most 4. Moving the drop target during a drag redraws no canvas rows. Sections far outside the view are not laid out or painted until they come near, while find in page, selection, focus and drop targets keep working. Plugin block previews are requested together, up to 50 per request through the new `POST /api/blocks/preview/batch`, identical previews share one answer, and answers are kept until the block list reloads; a page with 120 plugin blocks now opens with 3 preview requests instead of 120, so it no longer runs into the preview rate limit. The animation library loads only when a block has an animation and reduced motion is off, and the keyboard shortcuts and "Save as" dialogs load when first opened. Each preview batch is recorded in the browser's Performance panel with the block types it covered. Budgets for small, medium and large pages are checked by tests and listed in [docs/BUILDER-PERFORMANCE.md](docs/BUILDER-PERFORMANCE.md). ([#308](https://github.com/JustFlows/justflows-ce/issues/308))
- **The page builder loads the formula renderer only for pages with formulas.** KaTeX, about 259 KB of script plus its stylesheet and fonts, used to load with the builder for every page. It now loads the first time the builder meets a formula, on the canvas or when you insert one; until it is ready the formula shows its LaTeX source. Public pages are unchanged and still typeset formulas on the server. ([#318](https://github.com/JustFlows/justflows-ce/issues/318))
- **Core blocks look on the builder canvas exactly as on the page.** Image, Video, Audio, File, Heading, Paragraph, Quote, Button, Hero, Call to action, Section, Container, Group, Columns, Column, Grid, Divider, Spacer, Notice / Callout, Details, Cover, Media & Text, Features, Link list, Code, Custom HTML, List, List item, Accordion, Buttons, Card, Icon, Table, Tabs, Tab panel and Social links are now drawn by the page's own renderer instead of a separate copy in the builder, with their spacing, colours and style preset on the block itself as on the page, so a setting can no longer look different in the two. Blocks inside them can still be selected, edited and dragged as before, and text is still edited in place: the editor now works inside the page's own heading, paragraph or button, which the renderer marks with `data-jf-inline` like plugin blocks. On the canvas a Details block stays open, a Cover's background video does not autoplay, a Spacer shows its height, an empty Code, Custom HTML or Link list block shows a hint, and checklist items show their checkboxes as on the page. Media is still replaced by double-clicking it or with the Replace button under it. Only the blocks that depend on the visitor or on third-party content keep their labelled stand-ins. ([#311](https://github.com/JustFlows/justflows-ce/issues/311))
- **A slow plugin block can no longer hold up the site.** Every plugin block now has to finish drawing within a time limit, 1 second by default (`JF_PLUGIN_RENDER_LIMIT_MS`). A block that takes longer is stopped, even in an endless loop, and paused for a minute, then longer if it happens again; public pages leave it out and render the rest, and the builder shows "This block took too long to draw" in its place. Admin → Health has a new **Slow blocks** list with every block type that took 250 ms or more, how often it was stopped and whether it is paused, and the management API's diagnostics include the same list. ([#316](https://github.com/JustFlows/justflows-ce/issues/316))
- **Email logos come from the media library.** Settings → Emails now picks the logo and the dark-mode logo from the media library, or uploads them there, instead of asking for an address. Sent emails, test emails included, load library logos from a full address on the site's primary domain, because email programs cannot load relative images; external HTTPS addresses still work, and anything else is left out. The dark-mode logo is now used: mail apps that follow dark mode show it. ([#317](https://github.com/JustFlows/justflows-ce/issues/317))
- **Agents and integrations get the builder's accessibility checks.** `GET /api/manage/v1/content/{id}/accessibility`, and the same for template parts and templates, returns the issues the builder's Checks tab shows, each with a code, severity, block, field and message, behind the same read permission as the document. The assistant has `content_accessibility_check`, `template_parts_accessibility_check` and `templates_accessibility_check`, and `content_create` and `content_update` now return the issues for the blocks they save. As in the builder, plugin and theme blocks are reported as not checked, and the checks help but do not prove a page is accessible. ([#313](https://github.com/JustFlows/justflows-ce/issues/313))
- **Custom roles can be allowed to work on site design.** Two new capabilities, `design:read` and `design:manage`, cover templates, the header and footer, widget areas, menus, patterns, reusable blocks, style presets, global styles and choosing the home and blog pages. Give them to a custom role under Users → Roles to let it open or change site design without making it an editor. Built-in roles keep the access they had: administrators and editors hold both, authors and contributors can read. The admin, the management API and the assistant's tools check the same capabilities, and the builder's buttons follow them. API keys made before this keep working: a key with `content:read` reads design and one with `settings:manage` changes it, as long as its owner holds the design capability. ([#314](https://github.com/JustFlows/justflows-ce/issues/314))
- **Site-wide design changes are recorded in the audit log.** Publishing global styles, a widget area or the widget layout, creating or publishing a menu, and saving, importing or deleting a pattern now add `design.styles_published`, `design.widgets_published`, `design.menu_saved` and `design.patterns_changed` entries with the person, the site and the part changed, never the content. Drafts are not recorded until they are published. [docs/BUILDER-SECURITY.md](docs/BUILDER-SECURITY.md) lists who may change each design document, the limits, how content is cleaned and previewed, and every design audit action. ([#309](https://github.com/JustFlows/justflows-ce/issues/309))
- **Builder 2.0 has a user guide, release evidence, and upgrade and rollback drills.** [docs/BUILDER-GUIDE.md](docs/BUILDER-GUIDE.md) explains page versus site-wide edits, layouts, tablet and mobile values, where styles come from, drafts and publishing, conflicts, revisions, blocks that cannot be shown, and troubleshooting. [docs/BUILDER-RELEASE.md](docs/BUILDER-RELEASE.md) maps every Builder 2.0 acceptance criterion to its tests, the manual checks still to run, or a ticketed limitation, and gives the rollout and rollback plan. New database tests walk through building, saving, publishing and restoring a page, reusable blocks, the footer, and a plugin switched off and on, through the real routes on PostgreSQL, MySQL and MariaDB. An upgrade drill fills a database at the previous schema the way the previous version wrote it, applies the Builder 2.0 migrations, and checks that every document reads back and renders the same. `scripts/builder-rollback-drill.mjs` runs the previous version's renderer on documents saved by Builder 2.0: no block or text is lost, while the new layout, tablet and mobile, and preset settings are ignored. ([#310](https://github.com/JustFlows/justflows-ce/issues/310))

### Changed

- **Your account moved to Users.** Your password, active sessions, passkeys and two-factor settings are now under **Users → Your account** (`/admin/users/me`) and on your own user page, instead of under Security. Every admin role can open it. Roles that cannot list users see only that option under Users. The old `/admin/security/account` address redirects there, so existing links keep working.
- **Multisite is off unless `JF_MULTISITE=true`.** Set it in `.env` and restart to use workspaces, extra sites, public signup and platform domains. Unset, `false` or any other value turns all of it off without deleting data. Only the root site (the first one created) is served, and other sites' hostnames answer "Site not found" until multisite is back on. `/api/platform/*`, `/api/signup`, `/api/account/workspaces` and the management API's `/tenants` and `/sites/:id/quotas` answer 404. Nobody is a platform operator, so the admin hides the Platform screens, and the account page lists no workspaces. `ctx.tenancy` refuses plugin calls, and the deleted-site purge job does not run. The server logs a warning at boot when other sites exist while multisite is off. **Installations that serve more than one site must add `JF_MULTISITE=true` before upgrading.** See [docs/MULTISITE.md](docs/MULTISITE.md).

### Fixed

- **Custom roles see the admin pages their capabilities allow.** The admin sidebar and page guard checked role names only, so a custom role (for example a read-only viewer) saw almost nothing even when its capabilities let it read the shop, bookings, helpdesk or users. A plugin's pages now open for any role that holds one of the capabilities that plugin declares, and Users opens with `users:read`. Pages the server still limits by role keep their role rule, and every request is still checked on the server.
- **Plugin database transactions recover from deadlocks more reliably.** A plugin transaction that hits a deadlock or serialization failure is now retried up to five times instead of three, with a short random pause before each retry, so transactions that collided do not meet again in the same order. MySQL and MariaDB report such deadlocks under contention for the same rows when plugins use locking reads, which they need to see rows committed while they waited for a lock. ([#328](https://github.com/JustFlows/justflows-ce/issues/328))
- **Opening a published entry no longer makes a draft by itself.** An entry with no blocks, such as a product another plugin created, was filled with its content type's starting pattern on opening. The editor counted that as an edit, and on a published entry autosave saved it as a new draft a few seconds later, showing _Published — Draft_ without any change. Only drafts start from the pattern now; a published entry opens as it is stored. ([#327](https://github.com/JustFlows/justflows-ce/issues/327))

- **Existing content can be added to a menu when its stored UUID has historical version or variant bits.** The menu picker could list an item successfully and then reject the same item with `Invalid UUID` while saving. Menu saves now accept the canonical UUID shape supported by the database while still rejecting malformed identifiers and links to another site's content. No matching Public Roadmap issue currently exists.
- **The builder canvas applies the theme's page rules.** On the page, content sits inside `block-content` (and `block-content--page` for pages), and every theme styles content through those classes: pages drop the side padding and width limit of sections, posts get their text styles. The canvas had neither class, so sections were narrower and indented and post text looked different in the builder. The canvas now wraps the content in the same classes, taken from the template's Post content block or, without one, as the page would. ([#306](https://github.com/JustFlows/justflows-ce/issues/306))
- **Sections in a Row container sit side by side on the page too.** A container set to Row showed its sections next to each other in the builder, but on the page they stacked, because themes give `.jf-section` a full width. Items in a row now take their own width, as in the builder. ([#299](https://github.com/JustFlows/justflows-ce/issues/299))
- **Admin messages with a number read correctly in every language.** About 50 messages outside the builder, in Health, Security, Tools, Comments, Menus, Trash, Permalinks, Users, AI, Media, Marketplace, updates and storage, said "1 files" or "update(s)". Each now has the forms its language needs: one and many in English, Dutch, German, French and Spanish, and separate forms for 1, 2–4 and 5 or more in Polish, Russian and Ukrainian. A few translations that read wrongly were fixed on the way, such as "{count} or {total}" in the Polish content list. ([#312](https://github.com/JustFlows/justflows-ce/issues/312))
- **The real-database tests now run in CI, on MariaDB too.** The CI database job set one flag for all its suites, while each suite checks its own, so three of its four steps ran no tests and still passed. `scripts/run-database-suites.mjs` now creates a throwaway database per suite, runs each with its own flag, and fails when a suite runs no tests. CI runs it on PostgreSQL, MySQL and now MariaDB, including the Builder suites that had never run in CI. The content scheduling and search suites are left out until their test fixtures are updated ([#319](https://github.com/JustFlows/justflows-ce/issues/319)). ([#310](https://github.com/JustFlows/justflows-ce/issues/310))
- **A deeply nested block document can no longer crash the server.** A page, header, template, pattern or menu nested thousands of levels deep fit in an ordinary request, and cleaning or rendering it overflowed the stack. Saves of documents more than 64 levels deep or with more than 20,000 blocks are now refused with `413 document_too_large` on every document route, the management API and the assistant's tools, and the cleaner and renderers stop at that depth instead of failing. Ordinary documents are unchanged. ([#309](https://github.com/JustFlows/justflows-ce/issues/309))
- **Menu errors no longer reach the browser verbatim.** A failed menu save answered with the full internal error, including database messages. Invalid input is now named, and anything else is logged and answered with a generic message. ([#309](https://github.com/JustFlows/justflows-ce/issues/309))
- **Design saves no longer show database errors.** A failed save of a template, template part, the header library, a reusable block, a style preset, a pattern, global styles or a CSS provider answered with the internal error text, which could name the database host or a table. These routes, in the admin and the management API, now log the error and answer with a generic message. Problems you can fix are still named; a refused pattern import now lists the fields at fault (`patterns.0.title: …`) instead of raw JSON. ([#315](https://github.com/JustFlows/justflows-ce/issues/315))
- **Editors can discard theme customizer drafts again.** `DELETE /api/themes/customize` was caught by the administrator-only theme delete route declared before it, so editors were refused and an administrator's request looked for a theme named "customize". It now reaches the customizer. ([#314](https://github.com/JustFlows/justflows-ce/issues/314))
- **Pages in right-to-left languages are written right to left.** Public pages set only `lang` on `<html>`, so pages in Arabic, Hebrew, Persian, Urdu and other right-to-left languages rendered left to right. They now also get `dir="rtl"`; other languages are unchanged. Themes that use the core page layout need no change. ([#307](https://github.com/JustFlows/justflows-ce/issues/307))
- **A crafted block type can no longer inject markup into a published page.** When a page contained a block type that no active block handled, the public renderer wrote the type into an HTML comment without checking it, so a type containing `-->` could close the comment and add markup. Anyone who could edit content could store such a type. Only well-formed block types are named in the comment now; others render as `<!-- missing block -->`. ([#306](https://github.com/JustFlows/justflows-ce/issues/306))
- **A code block's language is one clean class.** A language with spaces or other characters became several stray classes, and an empty language left an empty `language-` class. Only a single well-formed name becomes `language-<name>`, on the page and in the builder. ([#306](https://github.com/JustFlows/justflows-ce/issues/306))
- **Images and media in block settings are picked from the media library or uploaded, not only typed as a URL.** The Hero background, the image or video of Cover and Media & Text, and the source of Video, Audio and File blocks now use the same picker as the Image block: Select opens the library, Upload stores the file in the library and uses it, and Paste URL still takes any address. Video, audio and file pickers only list and accept that kind of file and show file names. Plugin block fields of type `media` get this picker too, as the SDK already promised; before, they were a plain text box. Link fields stay plain URL fields.
- **Blocks nested more than four levels deep no longer disappear from published pages that use a reusable block.** The reusable block resolver counted every level of ordinary nesting toward its limit for nested reusable blocks, so deeper content in such a page was dropped. Only reusable blocks inside reusable blocks count now. ([#304](https://github.com/JustFlows/justflows-ce/issues/304))
- **"Where it is used" counts for style presets work on PostgreSQL and on documents stored as JSON text.** The usage query compared JSON columns directly, which PostgreSQL refuses, and looked for text that stored documents spell differently. It now uses one bounded scan per table on every database and checks each match exactly. ([#301](https://github.com/JustFlows/justflows-ce/issues/301))
- **Insert in the pattern library inserts again instead of opening a page.** Some patterns, such as Shop's storefront, make whole cards clickable with a link stretched over the card. In the preview that link grew past its card and covered the dialog, so clicking Insert, or almost anywhere else, followed the link to `/shop`. The pattern preview is now view-only: its links and buttons can't be clicked or focused, and nothing in it can draw outside the preview box. On the builder canvas, each block now keeps such positioned content inside itself, so it can't cover other blocks or the builder's controls.
- **Two people editing the same published page can no longer overwrite each other's draft without warning.** Unpublished changes to a published page are kept in one draft, and the server only checked the version of the published page, so the second save replaced the first editor's draft. The editor response now includes the draft's version (`workingRevision.version`). Saves and publishes can send it back as `expectedWorkingVersion`, with `0` meaning "there was no draft". When it no longer matches, the request is refused with 409 and `code: "draft_conflict"`, plus the name of whoever last changed the draft, when known. A mismatch with the published page's own version now carries `code: "version_conflict"`. Clients that do not send the field behave as before. ([#302](https://github.com/JustFlows/justflows-ce/issues/302))
- **Saving the header, footer or a template no longer overwrites a newer save by someone else.** Every save of the header library, the footer, a widget area or a template override now increases a `revision` number. Migration `0057_document_revisions` adds the column to `template_parts` and `theme_templates`. `GET` and `PUT` on `/api/headers`, `/api/template-parts/:part` and `/api/templates/:slug` return it, and a `PUT` can send the number it started from as `expectedRevision`, with `0` meaning "nothing saved yet". When it no longer matches, nothing is written and the answer is 409 with `code: "document_conflict"`. The theme builder sends it and, on a conflict, says that someone else saved first. You then choose between loading the latest version and saving yours over it as a draft. These parts have no revision history yet, so the confirmation warns that the other person's changes will be lost. Requests without `expectedRevision`, including the management API, save as before. ([#302](https://github.com/JustFlows/justflows-ce/issues/302))
- **Restoring a page revision no longer replaces someone else's unsaved draft.** The restore endpoint accepts `expectedVersion` and `expectedWorkingVersion` and refuses with 409 when either is out of date, just like a save. ([#302](https://github.com/JustFlows/justflows-ce/issues/302))
- **Saving or deleting two reusable blocks or patterns at the same moment keeps both changes.** Each save read the whole list and wrote it back, so the second save could drop the first. The list now only changes if nobody else changed it in the meantime; otherwise it is read again and the change applied again. This also covers the assistant's reusable block tools. ([#302](https://github.com/JustFlows/justflows-ce/issues/302))
- **Updating a plugin deletes its older versions.** Every version ever installed stayed in `packages-installed/` and on Security → File integrity. After a successful update, a Marketplace install, or an uploaded package that replaces the plugin, the other version folders of that plugin are removed. Deleting a plugin removes all of its versions, not only the current one. A failed activation after an update keeps the previous build.
- **Other sites always run the main site's plugin version.** Only the main site installs plugins and decides their version, but another site loaded scripts, styles, templates, admin screens and editor panels from its own copy of the plugin row. That copy was refreshed only when someone opened the site's plugin screens, so a site could keep an old version, and its files broke once the update removed that version. Other sites now take the version and install path from the main site's row. Their Extensions screen no longer shows a plugin version, since only the main site manages it.
- **The setup key field in the setup wizard has its label again.** The help box was inside the field wrapper, so the "Setup key" label was not connected to the input for screen readers or label clicks.

## [0.4.3]

### Added

- **The setup wizard skips the database step when the host already created the database.** A hosting integration, such as the Plesk extension, writes `DB_PROVISIONED=true` next to complete `DB_*` settings in `.env`. The wizard then says the host set up the database and goes straight to the site details. The server reads the connection from `.env`, so the database password never reaches the browser. The setup key is still required, and the status endpoint only reveals that a database is provided and its driver. **Use a different database** switches back to the form, and so does a failed connection. Without the marker, `DB_*` lines (for example from a copied `.env.example`) are ignored as before. ([#288](https://github.com/JustFlows/justflows-ce/issues/288))

## [0.4.2]

### Added

- **Administrators and members can sign in with passkeys.** Staff add them under Security → Your account and members on the account page. Both need the current password, and each passkey can be renamed or revoked. Revoking one signs out every other device by default. A passkey works passwordless, through a button or the email field's autofill, or as the second factor after a password. The first passkey creates recovery codes, which can be regenerated. With a recovery code, or a password reset followed by one, a lost passkey does not lock the account. When everything is lost, an administrator can remove a user's passkeys, authenticator app and recovery codes from Edit user. Security → Passkeys sets a per-role policy (allow, require or disallow), user verification, attestation (`none`, or `direct` with an AAGUID allow-list), and the RP ID and extra origins. Behind a reverse proxy, those follow `TRUST_PROXY`. Verification uses Node's built-in crypto and needs no new dependency. Challenges are single-use and expire after five minutes, and a backwards signature counter is refused. Every step is rate limited and recorded in the audit log, and Security Center counts passkeys as administrator MFA. Migration `0056_webauthn` adds the credential and challenge tables. ([#105](https://github.com/JustFlows/justflows-ce/issues/105))
- **A plugin can back the object cache with a shared store.** `ctx.cache.registerStore` (new `cache:store` permission, SDK 0.1.9) offers a store that Admin → Tools lists as a cache driver (`CACHE_DRIVER=plugin:<pluginId>.<storeId>`), so several application processes share cache entries and invalidations. It is honoured only from the main site and is built only when selected. Until it is ready, and during an outage, the cache is bypassed rather than failing requests: a failed read is a miss, a failed write is skipped, and after a lost invalidation the cache stays bypassed until the store is cleared. Tools and Site Health show the store's status. ([#18](https://github.com/JustFlows/justflows-ce/issues/18))
- **Adding a site to an isolated workspace can reuse an existing administrator.** Admin → Platform → Add a site offers the administrators of the workspace's sites, including sites on a separate database. The account is copied onto the new site with its password, so it is not typed in again. After that the accounts are separate. The management API takes `adminFrom: { siteId, userId }` in place of `admin`; plugins cannot copy accounts.
- **Owners who forgot their site address can have it emailed.** `POST /api/signup/find-sites` with `{ email }` mails the address the sites in every workspace it owns. Each site is listed with its address (its primary domain, custom or not) and its admin sign-in address under that site's own admin path. The installation's address is not in the email. The answer is always the same 202 and never contains sites, so it does not reveal whether an address has an account. It is limited to three requests per address per hour and five per day, and only answers on the main site. The new "Your sites" email template (`core.owned-sites`) is listed only on the main site.

### Fixed

- **Saving Tools → Performance suite no longer leaves the site down when Node was started with flags.** The restart started the server again without Node's own flags, such as a TypeScript loader, `--env-file`, or a heap size, so the new process could crash at once or run without its settings. It now keeps them, except debugger and watch flags.
- **A plugin page no longer shows a Settings button that leads to an empty page.** The admin menu now says whether a plugin's Settings page has a settings form or sub-pages, and the plugin page header only links to it when it does.

### Changed

- **The recommended Permissions-Policy allows passkeys on the site itself.** It now sends `publickey-credentials-get=(self)` instead of `()`. A saved policy that still has the old shipped value is upgraded when read. An edited one is left as it is. Recovery codes now back up passkeys as well as the authenticator app, so turning off the authenticator keeps them while the account still has a passkey. ([#105](https://github.com/JustFlows/justflows-ce/issues/105))
- **The unimplemented `redis` cache driver and `CACHE_REDIS_URL` are gone from core.** An unknown `CACHE_DRIVER` now falls back to `filesystem` instead of failing at startup, and Tools no longer rewrites `CACHE_REDIS_URL`. ([#18](https://github.com/JustFlows/justflows-ce/issues/18))

## [0.4.1]

### Added

- **Content can be restricted by role, by user, or by a plugin rule.** A content type can set a default visibility rule and an entry can override it for all its translations, with allow and deny lists and a Check access tool that shows which rule decided. A hidden entry answers 404 and is left out of lists, totals, search, menus, sitemaps, feeds, and exports, and pages with a rule are never cached or exported. Plugins add rule types with `ctx.visibility.registerRule` in SDK 0.1.8. A rule that is missing, fails, or gives an invalid answer denies. Files in a hidden entry stay reachable at their direct URLs. ([#283](https://github.com/JustFlows/justflows-ce/issues/283))
- **Security regressions run against real shared databases.** CI now exercises prior-to-current schema upgrades, durable job claims across workers, transactional quota-style concurrency, and plugin schema upgrades on PostgreSQL and MySQL. The focused `test:security` command also covers upload admission, media/storage reservations, image jobs, durable job failure handling, and the trusted-proxy boundary. ([#268](https://github.com/JustFlows/justflows-ce/issues/268))
- **CI fails on a committed credential, and a release needs a valid SBOM.** The security job runs the tracked-file secret scan, and packaging stops if the SBOM is missing, describes another version, or omits a direct dependency. ([#267](https://github.com/JustFlows/justflows-ce/issues/267))
- **Operators have an incident response guide and an extension trust reference.** The guide covers evidence, containment, trusted reinstall, secret rotation, restore, and notification. The reference states what SDK permissions and signatures constrain, what same-process code can still reach, and that untrusted extensions are not supported. `SECURITY.md` now states the supported versions and how reports are handled. ([#198](https://github.com/JustFlows/justflows-ce/issues/198))
- **A plugin update that adds permissions needs an administrator's approval.** Upload, Marketplace install, and manual updates show the new permissions and stop before the installed version is replaced. Approvals are recorded in the audit log, and automatic updates wait for a manual update instead of adding permissions on their own. ([#261](https://github.com/JustFlows/justflows-ce/issues/261))
- **The installation root can back up and restore its sites independently.** Admin → Tools creates one portable file for the root site or a separate file for every subsite in its workspace, reading each site through its owning database without crossing tenant boundaries. A validated file can be restored into the selected root site or subsite without changing other sites. Existing media is staged for rollback, database replacement is transactional, and failed restoration puts the target site's previous media back. ([#257](https://github.com/JustFlows/justflows-ce/issues/257))
- **Backup jobs can deliver archives to FTP/FTPS, email, or an external S3-compatible bucket.** Admin → Tools stores destination credentials encrypted, never returns them to the browser or includes them in portable archives, and reports delivery failures. Email attachments are limited to 10 MB; larger backups remain available through local download, FTP, or S3. ([#19](https://github.com/JustFlows/justflows-ce/issues/19))
- **Admin Tools can create, validate, and restore a portable site backup.** The cancellable backup job reports progress and produces database-independent JSON with a versioned manifest, SHA-256 integrity checking, content and design configuration, plugin/theme inventory, and original media from local or S3 storage. Missing media stops creation instead of producing an incomplete backup. Restore is limited to a clean target, preserves its administrator and secrets, rewrites site ownership, stages media, and rolls back database and staged-file changes on failure. ([#256](https://github.com/JustFlows/justflows-ce/issues/256))
- **Security Center reports backup evidence.** Backup readiness now shows automatic backup state on the installation root and warns about a failed or stalled schedule. It never passes on a created backup alone. A new guide covers archive protection, recovery objectives, and restore drills. ([#265](https://github.com/JustFlows/justflows-ce/issues/265))
- **Shop fetches Stripe payment methods automatically.** Payments settings can activate or deactivate overridable methods on the current test or live Stripe account and provide proper controls for checkout, capture, subscriptions, wallets, fraud handling, and Radar review behavior. Active methods are individual checkout choices with bundled logos and constrain Stripe to the selected method; Apple Pay and Google Pay stay inside Stripe's express-wallet flow.
- **Security Center checks installed versions against signed advisories.** The feed is verified against the pinned release key on every read. A tampered, replayed, expired, or unreachable feed shows as unknown rather than clear, and a withdrawn version shows as a failure with a recovery path that keeps site data. ([#262](https://github.com/JustFlows/justflows-ce/issues/262))
- **Shop handles Stripe refunds, disputes, and Radar signals.** Refunds carry Stripe reasons and Shop metadata and reconcile failed webhooks; disputes expose deadlines and accept evidence uploads/submission; orders show Radar risk, early fraud warnings, and reviews, with optional auto-refund and capture blocking. Dispute submission is also available as a capability-protected agent tool. ([#240](https://github.com/JustFlows/justflows-ce/issues/240))
- **The security program has a published threat model, release runbook, and extension review requirements.** They cover actors and trust boundaries, the path from private report to advisory with release evidence, and what a Marketplace listing does and does not mean. ([#258](https://github.com/JustFlows/justflows-ce/issues/258), [#263](https://github.com/JustFlows/justflows-ce/issues/263), [#266](https://github.com/JustFlows/justflows-ce/issues/266))
- **Shop manages Stripe webhook endpoints and replay.** Stripe linking registers the exact supported event list and securely stores rotating signing secrets. The idempotent inbox hydrates sparse events, covers payments through Connect/payout lifecycle events, exposes failed deliveries for admin replay, and reports webhook failures in Diagnostics. ([#239](https://github.com/JustFlows/justflows-ce/issues/239))
- **Shop subscriptions can use Stripe Billing.** Sites can choose Shop-managed off-session renewals or Stripe Billing for new subscriptions. Billing mode synchronizes catalog and promotion objects, supports trials, quantities, prorations and Customer Portal, and drives Shop renewal orders and subscription states from signed Stripe webhooks without duplicate scheduling or dunning. ([#238](https://github.com/JustFlows/justflows-ce/issues/238))
- **Shop customers can save Stripe payment methods.** A signed-in customer's first Stripe checkout creates and attaches the per-site test or live Stripe Customer with their current profile and billing address. Card checkout has an explicit save-for-later choice, SetupIntents let customers add or remove reusable methods, safe card details appear in customer and admin views, and subscription renewals can charge off session with SCA recovery. Customer export and deletion cover the Stripe mapping. ([#237](https://github.com/JustFlows/justflows-ce/issues/237))
- **Shop supports Stripe's regional and delayed methods.** Eligible local bank methods, SEPA Direct Debit, and buy-now-pay-later methods appear through Stripe based on currency and billing country. Delayed payments stay pending until a signed webhook succeeds or fails, and SEPA mandates are disclosed and recorded. ([#236](https://github.com/JustFlows/justflows-ce/issues/236))
- **Shop supports Stripe express wallets.** Stripe Payment Element checkout can show Apple Pay, Google Pay, and Link through Express Checkout, and Payments settings can register the site's wallet domain in test and live mode. Wallet orders use the same webhook-authoritative lifecycle as card orders. ([#235](https://github.com/JustFlows/justflows-ce/issues/235))
- **Shop offers Stripe Checkout and Payment Links.** A shop can use hosted or embedded Stripe Checkout instead of Payment Element, with exact order totals and webhook-driven completion. Staff can issue a fixed one-off Stripe Payment Link for a named customer's unpaid order. ([#234](https://github.com/JustFlows/justflows-ce/issues/234))
- **Concurrent file integrity scans share one run.** Requests that arrive during a scan wait for its result instead of hashing every installed tree again. Route tests now cover who can read and run Security Center checks. ([#264](https://github.com/JustFlows/justflows-ce/issues/264))
- **Shop accepts Stripe Payment Element checkout.** Stripe.js keeps card details off the Justflows server, supports SCA/3DS and configurable payment methods, and offers automatic or manual capture. Signed Stripe webhooks remain authoritative for paid orders. ([#233](https://github.com/JustFlows/justflows-ce/issues/233))
- **Shop Stripe payments have a reliable API foundation.** The Shop plugin can create and read Stripe PaymentIntents and safely reconcile, capture, void, and refund them through a pinned, idempotent Stripe client with bounded retries and typed provider failures. ([#232](https://github.com/JustFlows/justflows-ce/issues/232))
- **A plugin can have its own sidebar section.** Menu items with `domain: "plugin"` are listed in a section for that plugin, above Extensions. `adminSection` in the manifest names it and sets its icon, which can be an emoji or an image from the plugin's admin app. ([#146](https://github.com/JustFlows/justflows-ce/issues/146))
- **A plugin can add a card to Platform → Workspace.** `workspacePanels` in the manifest embeds a plugin admin screen there, and the admin bridge passes `workspaceId`. ([#146](https://github.com/JustFlows/justflows-ce/issues/146))
- **A content editor section can embed a plugin admin screen.** An `editorPanels` entry with `app` shows that screen for the entry being edited, including a draft, and the admin bridge passes `contentId`. ([#146](https://github.com/JustFlows/justflows-ce/issues/146))
- **Plugins hear about new comments.** The `comments.created` action runs when a visitor or moderator comment is stored as pending or approved. Spam and trash do not run it. It carries ids and the status, but no email, IP address, or comment text. ([#146](https://github.com/JustFlows/justflows-ce/issues/146))
- **A website's Features list can turn a plugin off.** A plugin that registers the website flag `<plugin id>.enabled` gets a switch; off hides that plugin's admin pages on the website. A flag registered with `whenUnset: "off"` stays off until a plan or an operator turns it on. ([#146](https://github.com/JustFlows/justflows-ce/issues/146))
- **A hosted site can read its plugin's main-site secrets.** `ctx.network.mainSiteSecrets` reads them, so a subsite can use a connection the main site saved. It cannot write them. ([#146](https://github.com/JustFlows/justflows-ce/issues/146))
- **A plugin admin screen can use the whole content area.** `bridge.setLayout("fill")` keeps the sidebar and section tabs and gives the frame the rest. A sidebar section icon can be an image. ([#146](https://github.com/JustFlows/justflows-ce/issues/146))
- **SDK: plugin blocks load their own scripts and styles only where they are used.** `assets.blocks` in a plugin manifest maps one of the plugin's block types to scripts and stylesheets, and `assets.markup` does the same for pages containing given markup (`#id`, `.class`, `.class-prefix*`, or `[attribute]`), such as a page the plugin fills through an HTML block. The host adds them only to pages that render that block or contain that markup, including in the header, footer, or a widget area, with content-hashed URLs that browsers cache for good. Per-page stylesheets are linked before `/theme.css`, so the theme and Additional CSS still override them. ([#195](https://github.com/JustFlows/justflows-ce/issues/195))
- **Themes load block-specific code only where it is used.** `assets.blocks` in `justflows-theme.json` maps any block type, core or plugin, to scripts and stylesheets that load only on pages rendering that block. They are served with content-hashed URLs that browsers cache for good, and only declared files are reachable. ([#195](https://github.com/JustFlows/justflows-ce/issues/195))

### Fixed

- **User administration fails closed at the site boundary.** Reading, updating, or deleting a user from another site returns not found and leaves that account unchanged; display-name-only updates no longer report success or emit update side effects for an inaccessible account. ([#259](https://github.com/JustFlows/justflows-ce/issues/259))
- **Client-IP controls trust named proxies instead of path positions.** `TRUST_PROXY` now accepts `false`, named ranges, and explicit addresses/subnets, while ignoring `true` and numeric hop counts that can become spoofable when request paths have different lengths. A site still configured with one of those values boots on `loopback`, logs a warning, and passes the Security Center check with a note that the value is ignored, so updating never takes it offline and asks nothing of the operator. A proxy on another machine still needs its address set, or visitors appear as that proxy. A resource-limit matrix documents which throttles, uploads, quotas, image jobs, and background jobs are database-shared or intentionally per process, including bounded failure behavior and real-database verification commands. ([#260](https://github.com/JustFlows/justflows-ce/issues/260))
- **Extension updates cannot silently downgrade installed code.** Manual and automatic Marketplace update paths now refuse an equal or older SemVer before downloading the archive. The extension trust guide documents fail-closed registry behavior, signing-key rotation and revocation, and the deliberate recovery path for a withdrawn release. ([#261](https://github.com/JustFlows/justflows-ce/issues/261))
- **Platform signup settings keep the separate database.** Opening Admin → Platform from the menu showed **Current database** until the page was refreshed, and saving there moved new signups onto the installation database. The form now shows the stored choice, and a save that leaves the choice out keeps it.
- **Stripe checkout retries reuse the failed order.** Retrying the same cart after a failed Stripe payment updates the existing order and payment row instead of creating a duplicate. Newly created or action-required PaymentIntents remain pending until Stripe reports success or an actual failure, and Stripe webhook amounts remain in minor units so successful payments reconcile instead of staying pending. Stock reserved by a failed order stays available to its cart's retry but not to other shoppers. Successful payments empty their cart and clear its retry pointer, including legacy orders and repeated notifications, so later purchases are not blocked. Payment timelines and documents use the actual gateway instead of a Mollie fallback; processing or authorized provider payments remain protected from replacement. ([#233](https://github.com/JustFlows/justflows-ce/issues/233))
- **Plugin installs and updates work on a release install.** A release runs the server as one bundled file, and the installer looked for its archive worker next to that file, where it was missing, so every `.jfpkg` install or update stopped with "Archive processing failed". The bundle now ships the worker files beside it, a hosting build copies them into the installer too, and the server log records why a worker fails. ([#208](https://github.com/JustFlows/justflows-ce/issues/208))
- **A translation keeps the dates of the entry it translates.** A new translation takes its group's creation date, and when it is published for the first time it takes the group's publish date, so every language shows the same date in lists, feeds, and on the page. Migration `0052_translation_group_dates` gives existing translations their group's dates and leaves `updated_at` alone.
- **A workspace page shows its limits panel once.** The limits editor and plugin workspace panels now keep distinct identities while navigating between workspaces. ([#23](https://github.com/JustFlows/justflows-ce/issues/23))
- **A subsite's Security Center shows only checks that belong to that site.** Installation details such as the Node.js version, core updates, debug mode, the install wizard, session-cookie policy, public URL, trusted proxy, file integrity, and web-server setup stay on the main site. ([#198](https://github.com/JustFlows/justflows-ce/issues/198))
- **The Security Center opens a focused security event view.** Administrators can review site-scoped authentication, MFA, session, API key, privilege, extension, update, integrity, and security-configuration events without unrelated content activity. The server enforces the event category and keeps the complete audit trail available separately. ([#251](https://github.com/JustFlows/justflows-ce/issues/251))
- **Security event email alerts are opt-in per site.** Administrators can send the site's administration address a redacted alert for high-value authentication, privilege, API-key, extension, update, integrity, and security-configuration events. Audit rows provide a durable cross-worker delivery claim, alerts are capped at ten per site per hour, attempts and failures use the existing email delivery log, and in-app events remain available when mail is disabled or unavailable. ([#252](https://github.com/JustFlows/justflows-ce/issues/252))
- **Security events have an explicit lifecycle.** A Settings button on the audit log opens a dedicated page for email notifications and retention controls. Administrators can export up to 5,000 redacted site-scoped events, apply the configured retention window, or permanently delete security events with an exact confirmation phrase while retaining a count-only deletion marker. Audit storage is bounded per site, write failures are visible, and the interface documents that local logs are not tamper-proof and do not yet provide an external sink. ([#253](https://github.com/JustFlows/justflows-ce/issues/253))
- **Self-hosting security guidance covers the full deployment boundary.** Operators get verified guidance for TLS and public URLs, explicit proxy trust, edge-origin restrictions, least-privilege OS/database/object-storage access, secret rotation, supported runtime updates, writable directories, and Docker, nginx, Apache/LiteSpeed, Passenger, and direct-Node differences, plus an external verification checklist. ([#254](https://github.com/JustFlows/justflows-ce/issues/254))
- **Edge protection has a provider-neutral integration guide.** Operators can place a CDN, WAF, bot layer, or DDoS service in front of Justflows with explicit origin lockdown, proxy trust, cache exclusions, route-aware WAF and bot policy, upload/WebSocket handling, privacy-safe evidence, failure and rollback decisions, synthetic verification, and a supported no-paid-provider baseline. Application throttling is explicitly not presented as upstream capacity protection. ([#255](https://github.com/JustFlows/justflows-ce/issues/255))

### Changed

- **The admin loads only the code the open screen needs.** Every admin screen is its own download, fetched the first time you open it, and the page builder, math formulas, and animations load only with the screens that use them. Opening the dashboard now downloads about 154 KB of compressed JavaScript instead of 546 KB, in 5 requests instead of 10, and the screen keeps its server-rendered content while the rest loads. ([#195](https://github.com/JustFlows/justflows-ce/issues/195))
- **Public pages load only the scripts they use, and browsers keep them.** A page gets the menu, notice, sign-in, animation, and interactive-block scripts only when it contains that markup, so a plain page loads 1 KB of core script instead of 8 KB, and the math formula stylesheet loads only on pages with a formula. Only the colour-scheme script still runs before the page shows; the menu and notice scripts no longer hold up the first paint. Core scripts, `theme.css`, and `theme.js` use content-versioned URLs that browsers cache for good, so a repeat visit makes no revalidation requests for them, and `theme.js` is left out when the theme has no scripts. A page cached before an update still gets working scripts. ([#195](https://github.com/JustFlows/justflows-ce/issues/195))
- **Core no longer names any plugin.** The Helpdesk and Shared files sidebar groups are gone; a plugin gets its own section with the `plugin` menu domain and `adminSection`. A menu domain the host does not know falls back to Extensions instead of stopping activation. Core's catalogs no longer carry Shop menu labels or product block strings, the menu editor labels plugin content types with their own names, and the default theme's contact page uses an email button instead of a plugin form. `ctx.ai.complete` takes the plugin's own `system` role; core keeps only the rule that the text is data. ([#146](https://github.com/JustFlows/justflows-ce/issues/146))
- **A signed release archive includes a core file manifest.** The archive lists the files an update replaces, and an update can check those files after it copies them. Uploads, storage, themes, plugins, and installed extensions stay out of that manifest. An installation without the manifest stays unverified. ([#120](https://github.com/JustFlows/justflows-ce/issues/120))

## [0.4.0]

### Added

- **Admin → Security opens on a Security Center.** The page lists checks this installation can answer: Node.js version, core updates, debug mode, the install wizard, administrator authenticators, device sessions, API key expiry, the session cookie, the public URL, trusted proxies, and the response-header policy. Each row is pass, warning, fail, not verified, or not applicable, and says whether it is configuration or a deployment check. Backups stay not verified. An update check that has not finished is not shown as up to date, and a header result stays on Header grade. It is not a grade for the site. ([#198](https://github.com/JustFlows/justflows-ce/issues/198))

- **Admin → Security → File integrity compares installed extensions with the baseline from their trusted install.** Changing, removing, or adding a file is reported, and that extension is not loaded. An older install with no baseline stays unverified and still runs. Reinstalling from a trusted package is how a modified extension is restored. Core files can be checked against a signed manifest that ignores uploads, storage, and installed extensions. A development checkout without that manifest stays unverified. ([#120](https://github.com/JustFlows/justflows-ce/issues/120))

### Fixed

- **Content, media, and API keys follow the caller's own access.** A read-only role receives published content only. Drafts, archived items, scheduled items, and working revisions stay with people who can edit that content or who created it. Translating an entry checks the source and the new language before anything is saved. Changing, rotating, revoking, or deleting an API key requires that key's access to sit within the caller's own, including its scope. Deleting media requires the media delete capability. Site-wide preview requires permission to edit content on that site, and a session from another site is refused. ([#205](https://github.com/JustFlows/justflows-ce/issues/205))

- **Sign-in, recovery, and first-run setup fail closed.** An authenticator record that cannot be read is not treated as turned off, and setup or disable will not replace it. Each authenticator step and recovery code can be used once, even when two requests overlap. A password reset changes the password and revokes sessions together, or leaves both as they were. A new sign-in is issued only after its device session is stored. In production the installation token is required even when the request address is loopback. ([#206](https://github.com/JustFlows/justflows-ce/issues/206))

- **Private files, trash, and runtime data stay out of public delivery.** Direct requests for private storage, update backups, rollback data, and trashed uploads are refused, including on an existing install whose document root is the application. Uploads are no longer served by a public filesystem alias; a web server may hand off a file only after the app has checked the host and the site. Public upload reads are limited to 600 a minute per address. Files still on disk remain available after switching to object storage, and a public bucket is not used for private files. Trashing media, restoring it, or changing private storage drops the site's CDN cache. A core update keeps `storage/` and a configured private or export folder, and it does not discard the last recoverable release until the new snapshot is in place. Admin → Security → Web server shows the file to copy for each host. The application refreshes the site-root `.htaccess` and does not rewrite nginx, a reverse proxy, Passenger, or Docker. ([#207](https://github.com/JustFlows/justflows-ce/issues/207))

- **Package and core archives are checked before they can change the installation.** A plugin package is inflated and parsed in a separate worker that can be stopped, and a malformed TAR is rejected before any file is written. A core update reads the signed version from the ZIP, checks the signature, and only then extracts. Absolute paths, links, special files, duplicate names, and an incomplete listing are refused. The production image uses Info-ZIP `unzip`. ([#208](https://github.com/JustFlows/justflows-ce/issues/208))

- **A public page reports one rate-limit policy.** Redirects, static export, and permalinks share a single allowance of 600 requests a minute, so the response carries that policy once. Search and preview links keep their own tighter allowance under a separate name. ([#209](https://github.com/JustFlows/justflows-ce/issues/209))

## [0.3.9]

### Added

- **SDK: plugins translate their own admin menu labels.** An `adminMenu` entry's `labelKey` is now looked up in the plugin's own `adminApp.locales` catalogs before core's, and a new `labels` field takes per-locale labels straight from the manifest, for plugins without an admin app. The sidebar, page heading, and browser title use the label for the admin language, so a plugin no longer needs a key in core's catalogs. Forms and Cookie Consent now use it, so core's catalogs hold no plugin menu labels. ([#192](https://github.com/JustFlows/justflows-ce/issues/192))

- **SDK: plugin pages name their roles, plugins adjust their settings form, and network handlers can link to a site.** An `adminMenu` entry takes `roles`, the roles that may open that page (a role the plugin registers, for example); without it the page keeps the administrator and editor rule. The `plugin.settings.schema` filter lets a plugin drop fields or fill `select` options for the current site. `ctx.network.site(siteId?)` returns one live site and its public address from any site, the main site when no id is given. `ctx.captcha.verify` without an action now expects the plugin's own name (`helpdesk` for `justflows.helpdesk`). ([#189](https://github.com/JustFlows/justflows-ce/issues/189))

- **SDK: image fields, image helpers, and live previews for plugin blocks.** A plugin block field can be `images`, a list of images added by upload, from the media library, or by URL, with alt text and a caption. For `media` and `images` fields the host adds the media library's responsive derivatives as a `responsive` prop. The SDK now exports `renderResponsiveImage`, `applyResponsiveProp`, `escapeHtml`, and `safeMediaSrc`, so a plugin renders images the way `core.image` does. The page builder previews a plugin block with the block's own render, sanitized like an HTML block, instead of showing its type name. ([#190](https://github.com/JustFlows/justflows-ce/issues/190))

- **SDK: plugins shape a public page's title, canonical link, and site identity.** New `html.title`, `html.canonical`, and `site.identity` filters, and `html.head` now receives the page's content type and fields, description, canonical URL, share image, origin, and whether it is indexable (`PublicPageContext`). ([#191](https://github.com/JustFlows/justflows-ce/issues/191))

- **SDK: plugins add sections to the content editor.** `editorPanels` in a plugin manifest adds content editor sections with text, textarea, URL, image, and checkbox fields, labelled per admin language. Values are saved in the entry's fields. A panel can be limited to content types that are included in search engines. ([#191](https://github.com/JustFlows/justflows-ce/issues/191))

### Removed

- **The Cookie Consent screen left core.** Its page, route, nav rule, and strings (`nav.consent`, `consent.*`) are gone from the admin; Cookie Consent 1.1.0 ships the same screen as its own admin app in all 8 admin languages. Update Cookie Consent to 1.1.0 together with this release, because an older plugin has no screen on this core. ([#186](https://github.com/JustFlows/justflows-ce/issues/186))

- **Forms code left core.** Core no longer answers `/justflows-forms/*`: the CORS headers, preflight, CSRF exemption, and submit rate limit, the static-export pass-through and `.htaccess` / nginx rules, the reserved slugs, the admin nav rule, and `nav.forms` are gone. Forms 0.3.0 serves its endpoints as its own routes under `/api/forms/`, which static export already passes through, and registers its own CSRF opt-out and rate limit. Update Forms to 0.3.0 together with this release, and re-run the static export so exported pages use the new endpoints. ([#188](https://github.com/JustFlows/justflows-ce/issues/188))

- **Helpdesk code left core.** Core no longer builds the admin Support button, points the public support popup at another site, changes Helpdesk's settings form, or gives the Support agent role access to Helpdesk pages. Helpdesk 0.2.0 does all of this itself with the SDK additions above. Update Helpdesk to 0.2.0 together with this release; until then other sites show no admin Support button and Support agents cannot open Helpdesk. ([#189](https://github.com/JustFlows/justflows-ce/issues/189))

- **Gallery code left core.** Core no longer renders the Gallery block, skips the Gallery plugin's code, or ships a Gallery editor and preview in the page builder. Gallery 0.3.0 registers its block itself with the SDK additions above; existing galleries keep their images, captions, layout, columns, and lightbox. Update Gallery to 0.3.0 together with this release; until then galleries do not show on public pages. The builder's Gallery layout, columns, and lightbox labels are now the plugin's own English labels. ([#190](https://github.com/JustFlows/justflows-ce/issues/190))

- **SEO output left core.** Core no longer reads the SEO plugin's settings to write meta descriptions, Open Graph and Twitter tags, JSON-LD, the title template, the site title and tagline override, or extra sitemap paths, and the SEO plugin is no longer a runtime special case (`hostCooperative` is gone). Without an SEO plugin a page still gets its plain `<title>`, a canonical link, and a basic `/sitemap.xml`. SEO Toolkit 0.2.0 adds the rest through the new filters; update it together with this release, because an older version leaves pages without those tags. ([#191](https://github.com/JustFlows/justflows-ce/issues/191))

- **The SEO fields left the content editor's core.** The SEO section (SEO title, meta description, canonical URL, social image, and feed exclusion) is now SEO Toolkit 0.3.0's own editor panel, in all 8 admin languages; existing values are kept. Without SEO Toolkit the editor no longer shows an SEO section. ([#191](https://github.com/JustFlows/justflows-ce/issues/191))

### Fixed

- **The root `pnpm typecheck` passes again.** A `@justflows/plugin-api` test for `operatorKey.ensure` used untyped hook handler parameters, so the test typecheck failed although the tests passed. ([#194](https://github.com/JustFlows/justflows-ce/issues/194))

## [0.3.8]

### Fixed

- **Opening DevTools no longer gets visitors banned on Apache.** The site-root `.htaccess` denied every `.map` and `.mjs` file, so Chrome's sourcemap requests were refused and logged as `client denied by server configuration`, which Fail2Ban's `apache-auth` filter counts as failed logins. Sourcemaps and plugin ES modules are now reachable; dotfiles, source, config, and data files stay blocked. Existing installs pick this up on upgrade while the file's managed first line is intact. No matching Public Roadmap issue currently exists.

## [0.3.7]

### Added

- **Customer account plugins.** Signed-in customers stay on the core `/account` page. Shop already adds customer details, orders, and subscriptions there. `justflows.quotes` is a Shop plugin. It adds a Shop quotes section and stores quotes for one customer on this site, with staff sending and the customer accepting or declining. Accepting opens a Shop order on this site and stores that order id. Opening a quote uses Shop's invoice design (logo, colour, font, and paper). The note and footer on a quote are edited separately from invoices and packing slips. `justflows.shared-files` adds a Files section and shares a private folder with one user on this site, or asks that user to upload. Payment links stay in Shop. Shared files can be used on its own. Shop quotes can be installed only when Shop is already installed, and turned on only when Shop is active. Each plugin allows multisite and keeps its rows on the site that created them. No matching Public Roadmap issue currently exists.

- **Plugin calls accept a hyphen in the plugin id.** `ctx.plugins.call` can reach `justflows.shared-files`. The caller still needs `platform:tenancy` to name another site, and the called plugin still checks the session. No matching Public Roadmap issue currently exists.

- **Incoming mail routing.** A reply is added to the existing ticket on the one site whose ticket carries the reply token in the subject, `[SUP-9-replytoken]`. The ticket number alone is not enough, because another site can use the same number. ([#184](https://github.com/JustFlows/justflows-ce/issues/184))

- **Incoming mail.** Settings → General can read an IMAP mailbox. The main site, and a website whose plan allows its own mail settings, each use their own mailbox. A website without that permission is read from the main site's mailbox, and while that mailbox is on, its replies are sent there. A message is filed on the site that claims it, otherwise on the one site whose address it was sent to. The same message is not filed twice. `POST /api/mail/inbound` still accepts a pushed message. ([#184](https://github.com/JustFlows/justflows-ce/issues/184))

- **SDK: network-wide plugin hooks.** A plugin with the new `platform:network` permission can register a hook with `{ network: true }`. That handler then runs on every site while the plugin is active on the main site, also on sites that never activated it; the plugin's other hooks, routes, and jobs stay per site. `ctx.network.mainSiteSettings.get()` reads the plugin's main-site settings from any site, and `ctx.network.sites()` lists every site from the main site. Files those hooks load from `/ext/<plugin id>/` are served on every site. A route can return `revalidate: "network"` to drop every site's page cache. SDK 0.1.7. No matching Public Roadmap issue currently exists.

- **SDK: `page.viewed` action and `req.trustedOrigin`.** `page.viewed` fires after a visitor receives a public page (not a preview, an error page, or the static exporter's crawl) with the path, user agent, referrer, and host. Plugin routes get `req.trustedOrigin`, which says whether the `Origin` header is the site or an origin the host's CORS allow-list vouches for. No matching Public Roadmap issue currently exists.

- **Helpdesk sensitive replies.** On a ticket, staff can mark a reply or a file as sensitive. The text is encrypted, the customer email does not include it, and Reveal opens it for staff who are allowed. Each reveal is recorded. ([#184](https://github.com/JustFlows/justflows-ce/issues/184))

- **Helpdesk database.** When Helpdesk is installed, the main site chooses the current Justflows database or a separate PostgreSQL, MySQL, or MariaDB database. Database can later move the records: Helpdesk backs them up, creates its tables in the new database, restores and checks every table, and switches only when that matches. The old copy stays, and a destination that already has different records is left unchanged. ([#184](https://github.com/JustFlows/justflows-ce/issues/184))

- **Helpdesk shows Shop orders from the other sites in the workspace.** On a ticket, staff see that customer's orders from every active site in the same workspace, including a shop that lives on another hostname. The order stays on the site that took it, and the support site lists its number, status, total, and items. Opening the order in Shop still happens on the site that owns it. ([#184](https://github.com/JustFlows/justflows-ce/issues/184))

- **Helpdesk operations.** The Helpdesk plugin now counts SLAs in business hours, pauses them while a ticket is pending, assigns by round-robin, load, or language, reminds quiet customers, raises untouched new tickets, and destroys expired sensitive data. The support popup can search public answers and send a request. A site can escalate a ticket to the platform desk, and the main site can write an internal note back. Shop order events are stored for guest order lookup, and a failed payment can open a ticket. Guests who later sign in with the same verified email keep their tickets. Public tickets accept a +1, staff can mask text before publishing, and reports include first-response time and satisfaction. ([#184](https://github.com/JustFlows/justflows-ce/issues/184))

- **Helpdesk plugin.** Adds the first-party `justflows.helpdesk` plugin: ticket intake, a staff inbox in the admin sidebar, a customer portal, private-by-default visibility, direct handover, private file uploads, guest links, encrypted sensitive replies, per-site quota meters, REST/MCP for the core actions, and diagnostics checks whose failures show under Admin → System → Diagnostics. Activating Helpdesk publishes themed pages at `/support`, `/my-tickets`, `/public-tickets`, and `/request-sent`, with editable blocks and matching patterns, and keeps those pages out of shared caches. Sending a ticket opens `/request-sent` instead of an API address. A ticket address such as `/support/tickets/…` is the themed Ticket page, which the owner can edit, and a reply returns to that page so refreshing does not send it again. The support form fills in the name and email of a signed-in visitor, and the visitor chooses the priority, type, category, and any custom fields. My tickets is an account page: a visitor who is not signed in is sent to sign in, and a signed-in visitor sees their own requests. Deleting Helpdesk with “Remove all data” also removes the Support pages it created. The Settings button on Helpdesk configures guests and signed-in customers, files, retention, the public-site support popup, the support button in other sites' admin, and whether deleting the plugin removes its tickets and files. The popup greeting is one line per language the site has turned on, and the button uses the language of the page. The staff inbox follows the admin language. Opening a ticket leaves the inbox for `/admin/plugins/justflows.helpdesk/tickets/<id>`, so the address is that ticket. On a ticket, staff can close and reopen it and change its status, priority, type, visibility, category, subject, and assignee. The Desk tab adds categories, teams, canned replies, saved views, custom fields, SLA targets, automations, and a CSV export. Each of those records can be edited and removed. Guests can confirm an email, ask for a fresh link from Find a request, and close, reopen, or rate their own request. The main site's own admin does not show that button, and other sites do not have the switch. The main site can optionally send that button, and its own public popup, to another site in the installation. Left unset, support stays on this site. Support lives on the themed pages, so there is no separate support address. CAPTCHA places are chosen there too; the provider itself stays under Settings → Discussion → Spam protection, and a configured provider is checked on the support form. On a ticket, the order number opens that order in Shop. The Network tab lists tickets on the other sites of the installation. Suggest reply drafts a reply with the site's assistant. Inbound mail to the host can open a ticket or add a reply when the subject names one. A package can be checked against an Ed25519 signature when the installer is given a trusted public key. ([#184](https://github.com/JustFlows/justflows-ce/issues/184))

- **Functional core blocks.** Adds nested lists/checklists, editable tables, Details and Accordions, image/video Covers and Media & Text, Buttons, Cards, Icons, dismissible notices, and keyboard-accessible Tabs. Adds live Site Logo/Title/Tagline, Navigation, Breadcrumbs, Social Links, Table of Contents, and published Content Query blocks with filters, sorting, pagination, and display controls. Includes structured editor controls, safe rendering, responsive styling, and public interactions. ([#27](https://github.com/JustFlows/justflows-ce/issues/27))

- **Media blocks.** Adds Video, Audio, and File/download blocks with URL and caption settings, playback controls, video poster and sizing, safe public rendering, and builder previews. Same-page anchor URLs are now preserved for theme navigation. ([#27](https://github.com/JustFlows/justflows-ce/issues/27))

- **Space Voyage theme.** Adds the complete editable Planet Jumping homepage: exact reference video assets, preloader and docking logo, canvas portal and pointer tilt, Mars → Earth → Venus video transitions with frozen backgrounds, planet facts, custom cursor, and responsive layouts. Adds bounded active-theme client scripts served through `/theme.js`; existing saved homepages can insert the updated landing pattern. No matching Public Roadmap issue currently exists.

### Changed

- **Quotes.** Quotes is part of the shop: it is listed with Shop, and accepting a quote opens a Shop order. It cannot be installed until Shop is installed on this site, and it cannot be turned on until Shop is active. A customer can add a note when they decline, including on a quote they already declined. Staff see that note and can start a follow-up, which opens a new quote they can edit and send. The new-quote form stays closed until Create quote. A quote can include custom text from the admin. The customer sees it on the quote and on the quote document. Creating a shop order from a quote gives a pay link on this site, including the port used locally. Opening that link starts the Mollie payment, and the same link starts a new payment if an earlier attempt was not completed. After leaving checkout, the customer pays again from their account: the order shows Pay while it is waiting for payment or the last attempt failed. The customer still pays from the quote. In the admin, Quotes copies that payment link instead of opening checkout, so staff do not pay the customer's order. A quote can include several lines. Staff add a published product from this site's shop, or a custom line with its own title and price. They choose the customer by name or email. The email to the customer links to that quote on this site. No matching Public Roadmap issue currently exists.

- **Shared files sidebar.** Shared files is its own item on the left sidebar. Uploads use this site's storage from Settings → Storage, so an S3 connection on that site stores the file there. Folders stay on the site that created them. No matching Public Roadmap issue currently exists.

- **Analytics lives entirely in its plugin.** Core no longer records page views, serves `/justflows-analytics/collect` or `/api/analytics`, renders the Analytics admin page or the Google tag, or ships the `analytics_summary` tool and the `analytics:read` capability. The Analytics plugin (0.2.0) now does all of that itself through the SDK, and adds a main-site network tag for every site's public pages and admin. Installs with Analytics need plugin 0.2.0 after this update. **SDK:** `analytics.head` is now seeded with `""`; a tag plugin appends at a priority below 100 and a consent plugin gates it at the default priority. `analytics:read` is no longer a core capability and `analytics` is no longer a reserved API namespace. No matching Public Roadmap issue currently exists.

- **Operator keys.** A plugin asks the host, through the `operatorKey.ensure` hook, to create a 32-byte key in the installation `.env` when that key is missing. The name has to belong to the calling plugin. An existing valid key is left unchanged, the value is not returned, and it is not stored in the database. Helpdesk uses this for `JUSTFLOWS_HELPDESK_KEK`, so sensitive replies work without anyone editing `.env`. ([#184](https://github.com/JustFlows/justflows-ce/issues/184))

- **React Router version stays off admin pages.** Technology scanners read `window.__reactRouterVersion` from the administration bundle and reported the exact React Router release. That value is no longer set, and the version token is removed from React Router's license banner. The copyright notice stays. No matching Public Roadmap issue currently exists.

- **Dependency maintenance.** Update pnpm to 12.15.0, Turborepo to 2.11.10, and workspace dependencies to current stable releases, including Vitest 5, EJS 7, React 19.3, and Vite 8.3. Refresh transitive dependencies and the `ip-address` security override.

- **Helpdesk reports.** Opening Helpdesk shows Reports. That screen is the statistics: ticket counts, open tickets, first-response time, and satisfaction. Inbox is the next tab. Reports also show the last two weeks, unassigned tickets, tickets past their target, and shop contact rate. The inbox applies saved views and can change several tickets at once. The Network tab can open a platform ticket, the main site can share its popup, and public answers can be searched. Account pages and blocks can start a ticket for an order or a product. ([#184](https://github.com/JustFlows/justflows-ce/issues/184))

- **Helpdesk desk tools.** Reply mail includes a token that files an inbound reply on that ticket. Staff can bulk-set priority, assignee, tag, or close, and a canned reply can set those fields too. Customers are a tab, agents choose which notices they get, and reminder mail can be stopped. The popup can be limited to pages. A message can be split, tickets can be linked, a public thread can be saved as an article, and files can be dropped on a reply. The order list shows item names and tracking when Shop sends them. ([#184](https://github.com/JustFlows/justflows-ce/issues/184))

- **Helpdesk Shop orders.** On a ticket, the Shop list no longer shows Refund and Return. The order number opens that order in Shop. ([#184](https://github.com/JustFlows/justflows-ce/issues/184))

- **Content type configuration.** Adds a table overview and a dedicated two-column editor for labels, descriptions, cache policy, system fields, and custom fields, with expandable field settings, ordering controls, and unsaved-change protection. Per-type settings now control plural labels, dashboard shortcuts, editor selection, historical revision capture, previews, public search, SEO metadata/sitemap inclusion, and comments; existing types inherit their previous behavior. No matching Public Roadmap issue currently exists.

- **Block settings show only what applies.** All 51 core blocks have explicit sidebar rules. Duplicate and ineffective generic controls are hidden; theme styling shows curated controls and existing overrides instead of the complete theme variable catalog. Block-specific fields follow their controlling choice: video-only Cover controls, numbered-list settings, checklist state, pagination, query layout, navigation, account links and colour-scheme variants. Captioned images retain text alignment and colour controls. Blocks with a schema-owned style variant hide generic styling controls that would overwrite it. Existing generic values stay accessible for clearing, and hiding controls never deletes saved content. Plugin blocks can declare their own `inspector` switches. ([#73](https://github.com/JustFlows/justflows-ce/issues/73))

### Fixed

- **Quotes menu.** The Quotes tab in Shop shows the label once. The icon is no longer the word “quote” next to Quotes. No matching Public Roadmap issue currently exists.

- **Account page save.** Saving an account page, such as Quotes, no longer fails when the page already stores the locked private cache policy. A public cache policy is still refused. No matching Public Roadmap issue currently exists.

- **Failed core update recovery.** Installs dependencies and builds in staging before replacing live files. Backs up core files and dependencies, restores them when activation or migrations fail, and skips restart on failure. Keeps the previous release under `.updates/previous-release` for recovery. Applied database migrations are preserved. No matching Public Roadmap issue currently exists.

- **Theme preview stays next to the admin.** With a custom domain set as the primary address, opening the theme builder sent its preview to that domain. The frame then left the address the admin was opened on, and the browser showed the preview as unreachable. A `?preview=1` request now stays on the address it was opened on, so the editor's session and the live preview stay together. No matching Public Roadmap issue currently exists.

- **A plugin can add the hosts its pages load to the Content Security Policy.** The Stripe Buy Button adds `https://js.stripe.com` and Stripe's checkout frames and API, so the button script is no longer blocked on a site that uses the default policy. The host only accepts `https://` origins. No matching Public Roadmap issue currently exists.

- **Security headers include a connected custom domain.** The admin stays on the platform address while the public site is served from the custom primary domain. Those are different sites to the browser, so `script-src 'self'`, `connect-src 'self'`, and `frame-ancestors 'self'` blocked the admin from loading that domain's scripts, calling its extension endpoints, and framing the public site. Connected addresses are now added to those policies. The public page then omits `X-Frame-Options: SAMEORIGIN`, which cannot name the platform address and was still refusing the theme preview. `Cross-Origin-Resource-Policy` is `cross-origin` when the site's addresses are not the same site, so the browser does not drop the response after the policy allows it. A domain that is still waiting for DNS is not added. No matching Public Roadmap issue currently exists.

- **Static export no longer publishes a homepage that refreshes to itself.** After a custom domain is made primary, the platform address redirects visitors there. The exporter only kept the path of that redirect, so `/` was saved as a page that immediately refreshed to `/`. The crawl now stays on the host it fetched, and a redirect that does not change the path is left on the live app. No matching Public Roadmap issue currently exists.

- **Own-DNS domains get a certificate without a perfect address match.** A domain connected with records at the customer's DNS provider is added to the pull zone once its TXT record is present, and Bunny's free HTTP certificate is requested then. The domain becomes connected when that certificate is issued. A single lookup of the CDN hostname no longer has to match the flattened ALIAS address first. No matching Public Roadmap issue currently exists.

- **Custom domain check follows the nameservers.** A bare domain whose ALIAS already pointed at the platform stayed on "does not point at the target" while a public resolver still cached the previous address, or while one lookup of the CDN hostname returned a different address from the same pool. The check now asks the domain's own nameservers and keeps the CDN addresses from several answers. No matching Public Roadmap issue currently exists.

- **Platform quota saves.** Saving website limits or defaults now accepts all displayed core, plugin, and content-type meters when the form contains more than 50 fields, including fields left unlimited. Each meter, scope, and value is still validated. ([#23](https://github.com/JustFlows/justflows-ce/issues/23))

- **Helpdesk menu.** Helpdesk is its own item in the left admin sidebar. It no longer sits in the Extensions top bar. ([#184](https://github.com/JustFlows/justflows-ce/issues/184))

- **Page builder in light and dark.** The builder's side panels, block library, inspector controls and pattern previews no longer show white boxes in dark mode. The canvas now previews the site in a chosen scheme, with a Light/Dark switch in the canvas toolbar. Previously it mixed the theme's light colours with parts of its dark palette, and preview placeholders used admin colours instead of the site's. Selection highlights and hints on the canvas follow the previewed scheme so text stays readable. No matching Public Roadmap issue currently exists.

- **Admin bundles and theme test ownership.** Splits block/validation code out of the builder chunk and separates self-contained SSR modules. Space Voyage behavior tests now live with the theme in the theme registry, so CE CI does not require external theme files. ([#27](https://github.com/JustFlows/justflows-ce/issues/27))

## [0.3.6]

### Added

- **Signed-in state on the site.** The session is shared between the admin and the site, so staff signed in at the admin are signed in on the site too. `/login`, `/register` and `/forgot-password` now redirect anyone with a session to their account page. Every sign-in link on a page — menu items, the header's sign-in buttons, footer and content links — becomes **My account** for a signed-in visitor, register links disappear, and the header's sign-in widget gains **Sign out**; cached pages stay cached (`/js/site-session.js`, `GET /api/auth/status`, readable `jf_signed_in` hint cookie). See docs/AUTH.md.
- **Themed sign-in and password pages for members.** `/login`, `/register`, `/forgot-password` and `/reset-password` now render inside the site's theme from four editable pages of the new built-in `auth` content type (Content → Sign-in), each with an **Account form** block (`core.auth-form`). They are never cached, indexed, exported, searched or listed. Existing sites get the pages on first visit; a missing or renamed page falls back to the plain form. See docs/AUTH.md.

- **Public signup email protection.** Platform → Public signup supports email and domain allow/block lists, disposable-email blocking, and optional allow-list-only signup. Explicit blocks take priority; domains cover subdomains. Checks run before workspace provisioning. ([#23](https://github.com/JustFlows/justflows-ce/issues/23))

- **Categories, tags and custom taxonomies.** Content → Categories & Tags manages terms per taxonomy: add, rename, re-slug, nest categories, and delete (child categories move up a level). Every site gets `category` and `tag` for posts. Administrators can add their own taxonomies and choose which content types use each one. The editor sidebar has a picker per taxonomy, saved with the entry, where editors can also create new terms. A post's first category now fills `%category%` in permalinks, and term archives such as `/category/news` list its entries. Changing a post's category or a term's slug redirects the old URLs. Also available through the management API (`/taxonomies`, `/content/{id}/terms`) and MCP tools (`taxonomies_*`, `terms_*`, `content_terms_get`, `content_terms_set`). Adds migration `0047_taxonomy_content_types`. The `taxonomies` plugin API namespace is now reserved for core.
- **Durable plugin job queue.** `ctx.jobs.enqueue()` now stores each run in the new `job_queue` table, so enqueued work survives a restart, and every call is its own run with its own payload (before, a second call replaced a pending run's payload). Server processes claim due runs with a lease and heartbeat, so a run executes on one process at a time and one interrupted by a crash is picked up again. Failed runs (a thrown error or `success: false`) are retried after 1, 5, 25 and then 60 minutes up to `maxAttempts`, and stay listed under Diagnostics → Job queue, where administrators can retry them; payloads are never shown. A `perSite` job enqueued for a site now runs only on that site. `enqueue()` returns a promise that resolves once the run is stored. Adds migration `0048_job_queue`; without it, runs stay in memory as before.
- **Agents and keys cannot change other workspaces, whatever a plugin does.** The host now refuses workspace operations (`ctx.tenancy`: listing, creating, suspending, reactivating and deleting workspaces, adding sites) and limit changes (`ctx.quotas.set`) when an AI agent, API key or connected app is behind the call: MCP and assistant tool calls, management API requests, and key requests to plugin routes, including the hooks they trigger. These operations also run only on the installation's root site now. Before, a plugin with `platform:tenancy` active on a hosted site could manage every workspace, and raise its own workspace's limits.
- **AI agents can use plugins, where the plugin allows it.** A plugin route can now be offered to agents as an MCP tool with the new `mcp` route option (`name`, `description`, `capability`, optional `inputSchema` and `annotations`). The tool runs the route's own handler with the agent's session, so the plugin's checks apply unchanged. It is listed only on sites where the plugin is active and only to sessions with its capability, non-read-only calls are audited, and the route's rate limit applies per agent. Routes without the option are never offered. See docs/AI.md.
- **API keys follow new plugins.** A key with `site:admin` now also holds every capability plugins register, including plugins installed after the key was made, as long as its owner still has them. Before, a "Full admin" key only held the capabilities that existed when it was created, so it could never use a plugin installed later. Core capabilities are never widened this way. Plugin capabilities can still be ticked on a key one by one.
- **API keys work on plugin routes.** A management API key (`Authorization: Bearer jfk_…`) now authenticates plugin routes (`/ext/<plugin>/…` and plugin API aliases such as `/api/shop/v1/…`), with the management API's checks: the switch under Settings → API, revocation and expiry, the key's site, IP and Origin allowlists, and its rate limit. Failed attempts are audited. Plugins see `role: "api-key"` and the capabilities the key may use. Keys limited to content types, locales, sites or ownership are refused on plugin routes, because those routes do not check scopes. Key requests skip CSRF and ignore a session cookie sent with them.
- **Plugin tables upgrade with the plugin.** `ctx.databases.ensureSchema()` now adds declared columns and indexes that existing plugin tables lack, on PostgreSQL, MySQL, and MariaDB, and reports them as `columnsAdded` and `indexesAdded`. Added columns are nullable and not unique; types are never changed and nothing is dropped. A unique index that existing rows break fails the call instead of being skipped. Before, only missing tables were created, so a column added in a plugin update never reached existing installations.

### Fixed

- **Content list includes older pages.** Load all bounded catalog pages before applying admin filters, and align the content API cursor with its newest-first ordering so records are not skipped. No matching Public Roadmap issue currently exists.

- **Rate-limit the install request.** `POST /api/install` checks the setup key, but had no request limit, so on a fresh site the key could be guessed without pause. It now allows 20 requests per 15 minutes per IP.
- **Member sign-in closes with the site.** While the site is in maintenance mode or not yet public, `/login`, `/register`, `/forgot-password`, `/reset-password` and the account pages show the maintenance or under-construction page, and the member side of the auth API answers 503 before looking up any account. Before, all of them stayed reachable. The public content API now also answers 503 during maintenance (it already answered 404 while the site was not public). Only the staff pages under the admin path, the management API and MCP stay open. See docs/AUTH.md.
- **A custom admin path now hides the admin sign-in too.** Before, `/login` stayed open to staff and returned the hidden admin path after a successful sign-in, so moving the admin neither stopped password guessing nor kept the path secret. Staff now sign in, request a reset and reset their password only at `<admin path>/login`, `/forgot-password` and `/reset-password`, in the admin's own design; `/admin/*` answers 404 once the path is moved. The API enforces it: a staff account on the member pages gets exactly the answer an unknown account or a wrong password gets, before any two-factor prompt; the member pages never mail staff a reset link; and a reset link only works on the surface it was mailed for. Staff invitations, sign-out and the workspace owner's site links point to the admin's sign-in. This applies on the default `/admin` path as well, so staff who bookmarked `/login` must now use `/admin/login`. See docs/AUTH.md.

- **Workspace suspension schedules full cleanup.** Suspension starts a stable retention clock; reactivation cancels it. The purge job processes suspended and deleted workspaces, cleans plugin tables and queued payloads, and retries failed plugin, upload, domain-provider or database cleanup. Plugins receive a required `workspace.beforePurge` gate and a final `workspace.purged` action. Shop stops linked subscriptions and mandates without assigning a replacement plan. ([#23](https://github.com/JustFlows/justflows-ce/issues/23))

- **Constrain agents to site APIs.** Disable arbitrary `mcp.tools` handlers, replace disk-backed MCP documentation with an embedded guide, reject foreign site selectors, preserve the selected database during internal dispatch, and block delegated platform, cache and infrastructure diagnostics operations. Direct filesystem and source-code access remains forbidden, including `themes/` and `plugins/`, with no custom-development exception. ([#159](https://github.com/JustFlows/justflows-ce/issues/159))

- **Filter security-sensitive AI output.** MCP and assistant tool results, including plugin results, redact credential fields, environment-file text, private keys, authorization values and known installation secrets. MCP content-type resources use the same filter, and block documentation is embedded without disk reads. ([#159](https://github.com/JustFlows/justflows-ce/issues/159))

- **Hide unavailable security overview.** When security headers are disabled for a site, Security shows only allowed tabs and blocked security URLs open the first allowed security page, such as Your account. ([#23](https://github.com/JustFlows/justflows-ce/issues/23))

- **Sub-sites send email through the platform.** A sub-site never uses the host's sendmail any more (it failed with `spawn /usr/sbin/sendmail ENOENT` where the host has none). Its Sendmail choice is now **Platform mail**: email goes through the root site's transport and sender address, under the sub-site's own sender name, with replies to its reply-to address or administration email. The new **Own email settings** feature (`feature.ownMail`, on by default) under Platform → Defaults → Features decides whether a sub-site may use its own SMTP or plugin transport; when it is off, the sub-site's email settings are hidden and ignored. The root site is unchanged.

- **Count active plugins for site limits.** Inactive plugins made available by the root no longer consume a subsite’s allowance. Activation checks the site’s active count before running the plugin, and quota labels now say Active plugins. ([#23](https://github.com/JustFlows/justflows-ce/issues/23))

- **Broken links no longer block static export deploys.** A page that returns 404 or 410 during the crawl is now reported as a warning in the export log and the run summary's new `warnings` list instead of failing the run. Before, one broken link (for example in the footer) failed every run, so object-storage exports were never uploaded and pages were never served with `X-Justflows-Render: static-export`.

## [0.3.5]

### Added

- **Durable plugin event dispatch.** Plugins with an outbox can opt into `ctx.hooks.emit(name, payload, { durable: true })`: webhook deliveries are persisted before isolated listeners run, queue failures propagate for retry, and the host avoids queuing twice. Ordinary actions keep their existing behavior. ([#28](https://github.com/JustFlows/justflows-ce/issues/28))
- **Structured plugin API guard errors.** Routes may opt into `structuredErrors: true` so CSRF, rate-limit and dispatcher failures share their versioned `{ error: { code, message } }` contract. Legacy plugin errors stay compatible. ([#20](https://github.com/JustFlows/justflows-ce/issues/20))

- **Plugins can ship up to 40 admin pages, and Settings sub-pages.** `adminApp.routes` allows 40 routes instead of 20. A plugin route under `settings/` (for example `settings/backups`) is linked from the plugin's Settings page when the plugin lists it in `admin.menu`, also as an unlisted item. Admin menu labels `nav.shopSubscriptions` and `nav.shopBackups` are in all admin languages.

- **Widget areas: sidebars that plugins and themes can fill.** Appearance → Widgets shows every area at once: drag widgets from the palette (Content, Menu, Recent posts, Search, and plugin widgets) onto an area, reorder them, and expand one to edit its settings, with draft and publish and per-language replacements. Add and delete areas of your own. Choose per content type which area shows and where: left, right, or above the content. Set the sidebar width and gap under Styles → Layout (site-wide or per layout target), or give one area its own width. Core ships a `sidebar` area; themes declare more in `justflows-theme.json` (`widgetAreas`, defaults in `widgets/<key>.json`) or place one with the `core.widget-area` template block, and plugins add areas with default blocks and content types through the `widgets.areas` filter. Also available through the management API and MCP tools (`widget_areas_*`, `widget_layout_update`). The `widgets` plugin API namespace is now reserved for core.

- **Set Cache-Control per content type or individual post.** Inherit site settings, disable caching, or configure a validated header. Per-post overrides live under Advanced and follow drafts and revisions. Mandatory private types have no override control. Policies govern live pages, shared page caches and static exports. Adds migration `0046_content_type_cache_control`. ([#23](https://github.com/JustFlows/justflows-ce/issues/23))

- **Customize frontend account pages in the page builder.** The core `account` content type seeds a default page with editable headings, layout and account-section blocks. Personal data stays request-scoped. Authentication and exclusions from caches, public APIs/search, sitemaps and static exports follow the content type, including renamed URLs and pagination. Adds migration `0045_account_pages` for existing sites. ([#23](https://github.com/JustFlows/justflows-ce/issues/23))

- **Workspace owners have a frontend account.** `/account` on the root site lists only the signed-in owner's workspaces, sites, subscriptions and resource limits. Owners can rename workspaces and sites, create sites within their plan's allowance and access each site's sign-in. Root owners land here after login; no root admin access is required. ([#23](https://github.com/JustFlows/justflows-ce/issues/23))

- **Show the workspace's root owner.** Workspace details display the owner's name, email and user ID with links to their user page. ([#23](https://github.com/JustFlows/justflows-ce/issues/23))

- **Plugins can set limits for another workspace or site.** `ctx.quotas.set(key, limit, { tenantId } | { siteId })` and `ctx.quotas.get(key, target)` reach a given workspace or site, with `platform:tenancy` and only from the installation's root site; `ctx.quotas.meters()` lists every meter. Calls without a target behave as before. Shop's subscription plans use this to apply platform limits to a subscriber's workspace.
- **New workspaces name their administrator to platform plugins.** The `tenancy.workspaceCreated` action carries `workspace.created`'s fields plus the first administrator's email; listening requires `platform:tenancy`, so `workspace.created` stays free of personal data. Shop uses it to give new workspaces a default plan.
- **Plugins can take back a role they gave.** `ctx.users.removeRole(target, role, actor)` removes one of the plugin's own additional roles, never the primary role (`users:manage`). Shop uses it when a membership subscription ends.

- **Measure local and external storage for the platform and each website.** Diagnostics and Platform → Website show media, private files, and static exports, with local/external totals and a separate logical record total. Physical usage includes staging, trash, retained exports, and earlier private-storage connections. Measurements run in the background; unreadable storage stays unknown. Adds machine-readable storage snapshots to the root diagnostics and site APIs. ([#23](https://github.com/JustFlows/justflows-ce/issues/23))
- **Enforce a combined storage allowance per website.** The `storage.bytes` limit, editable as Total storage in site Limits and Platform Defaults, caps local plus external physical bytes. Media uploads and derivatives, private-file writes and storage copies, S3 trash/restore moves, and local/remote static-export writes check the remaining allowance under a database-backed site lock shared across workers. Existing files stay when limits are lowered; new growth is refused, and a configured cap fails closed when usage cannot be measured. Category limits still apply. Adds migration `0043_storage_quota_locks`. ([#23](https://github.com/JustFlows/justflows-ce/issues/23))

- **Static exports can use the existing S3 / OVH storage connection.** Tools → Static site export selects local files or object storage (`STATIC_EXPORT_STORAGE_DRIVER=local|s3`). Object storage reuses the installation’s `STORAGE_S3_*` connection without changing media storage. Each site has a separate export prefix based on its stable site id, so changing its domain preserves the exported files. Local output remains available for staging and preview. ([#24](https://github.com/JustFlows/justflows-ce/issues/24))
- **Serve exported pages from a private bucket through the existing CDN origin.** The app signs S3 reads and streams exported public pages with their content type, cache policy, and conditional/range response headers, so Bunny can keep using the app as its origin. Admin, API and plugin routes, authenticated visits, query-string requests, and export crawls stay on the live app. Missing objects or storage failures fall back to live rendering. ([#24](https://github.com/JustFlows/justflows-ce/issues/24))

### Changed

- **Give plugin APIs neutral public URLs.** Plugins declare `apiNamespace` and use `ctx.http.url()` or the SDK’s `pluginApiUrl()` helper to expose `/api/<namespace>/…` URLs. The host preserves legacy aliases and the same site, authorization, CSRF, rate-limit and request-body policies. Shop’s frontend uses `/api/shop/…`, including checkout and private account actions. ([#23](https://github.com/JustFlows/justflows-ce/issues/23))

- **Provide a default frontend user account at `/account`.** Every signed-in user sees core profile details and server-rendered sections from active plugins through the typed `account.sections` hook; root workspace owners also see their workspaces and initial limits. The former `/platform-account` URL redirects here. Account pages and APIs bypass browser, page, static-export, service-worker and proxy caching and send private/no-store headers. Shop contributes customer details, orders and subscription actions. ([#23](https://github.com/JustFlows/justflows-ce/issues/23))

- **Publish object-storage exports only after uploads complete.** Content-hash HTML objects are uploaded before a single deployment pointer switches the served routes. Upload failures report an export failure and preserve the previous deployment. Removed routes stop being served from the export; old immutable objects remain until Clear export. Configured CDN caches are purged for the site after deployment. ([#24](https://github.com/JustFlows/justflows-ce/issues/24))
- **Clear export also removes the current site’s deployed objects.** In object-storage mode, Clear removes the deployment pointer, exported objects, and interrupted uploads from that site’s reserved namespace, then clears its local output. Other sites, media uploads, and private plugin files are preserved. See docs/STATIC-EXPORT.md for configuration, storage layout, and origin behavior. ([#24](https://github.com/JustFlows/justflows-ce/issues/24))

### Fixed

- **Separate plugin databases preserve UTC timestamps.** PostgreSQL and MySQL/MariaDB plugin connections now use the same timestamp policy as the main database, including transactions. Shop backups moved across dialects no longer fail checksum validation because the host timezone shifted their timestamps. ([#23](https://github.com/JustFlows/justflows-ce/issues/23))

- **Times on PostgreSQL no longer move by the server's time-zone offset.** A time written without a zone (such as `2026-10-02 09:30:15`, the form core and plugins use for UTC) was read in the server process's time zone before it was sent, and `TIMESTAMP` columns were read back the same way, so on a server not running in UTC every such value was off by its offset. They are now UTC, as on MySQL and MariaDB. Servers running in UTC (the Docker images) were not affected; data written by an earlier version on a server in another zone keeps its offset.

- **Link workspace subscriptions to their root-site owner.** Workspaces retain their root billing user; Shop links a customer's single owned workspace when assigning or activating a plan and retries previously unapplied limits. Adds migration `0044_workspace_owner`. ([#23](https://github.com/JustFlows/justflows-ce/issues/23))

- **Workspace administrators also receive a root-site account.** Workspace creation creates a Subscriber account on the installation's root site for billing, including workspaces with isolated users or a separate database. Existing root accounts are reused without changing their password or permissions. ([#23](https://github.com/JustFlows/justflows-ce/issues/23))

- **Check trashed media references without reloading every page and menu per file.** Trash listings load and serialize reference documents once per site operation. ([#108](https://github.com/JustFlows/justflows-ce/issues/108))
- **Batch permalink generation for lists, navigation, search, sitemaps, and exports.** Share permalink settings, category relationships, and locale-specific home resolution instead of querying for every link. ([#96](https://github.com/JustFlows/justflows-ce/issues/96))
- **Reuse SEO settings between page identity and metadata rendering.** Read related plugin settings together while retaining legacy values and locale fallback. ([#9](https://github.com/JustFlows/justflows-ce/issues/9))
- **Batch comment moderation and trash deletion writes.** Preserve per-comment audits, spam training, approval notifications, and cache invalidation. ([#50](https://github.com/JustFlows/justflows-ce/issues/50))
- **Batch historical revision pruning and reuse each site's retention setting.** Keep historical-only deletion guards and the existing prune limit. ([#65](https://github.com/JustFlows/justflows-ce/issues/65))
- **Avoid repeated content scans when building redirect history and legacy aliases.** Index identities and count alias sources once while retaining ambiguity checks. ([#100](https://github.com/JustFlows/justflows-ce/issues/100))
- **Avoid repeated manifest scans and deployment-pointer reads during object-storage exports.** Reuse indexed file metadata and one validated pointer read. ([#24](https://github.com/JustFlows/justflows-ce/issues/24))
- **Read home, blog, and error-page selections once when deleting a content batch.** Home resolution also reuses an already loaded page when its locale and status match. ([#72](https://github.com/JustFlows/justflows-ce/issues/72))

- **Audit entries for accounts visitors create themselves.** A plugin creating a user without a signed-in actor (Shop's account creation at checkout) now records the audit entry with no actor; on PostgreSQL the empty actor id made the audit insert fail silently.

- **Identify pages served from object-storage static exports.** Exported responses include `X-Justflows-Render: static-export`, so operators can distinguish an exported page from live fallback and check Bunny's `CDN-Cache` header separately. ([#24](https://github.com/JustFlows/justflows-ce/issues/24))

- **Verify a domain's TXT challenge after its nameservers have switched.** Nameserver checks accept the exact `_justflows.<domain>` verification token at the authoritative DNS provider without requiring a switch back. Missing or incorrect tokens still fail; Justflows does not publish the challenge or permit DNS edits before ownership is proven. ([#23](https://github.com/JustFlows/justflows-ce/issues/23))

- **Object-storage exports contain HTML only.** Images, media, styles, scripts, and other non-HTML resources keep their existing URLs instead of being copied into the export bucket. Full and incremental S3 exports stop downloading assets; the next successful deployment removes previously referenced duplicate asset objects from the export namespace without touching the original media. ([#24](https://github.com/JustFlows/justflows-ce/issues/24))
- **Admin exports run in the background and report progress through status polling.** The Run action returns immediately instead of holding a request open throughout the crawl and uploads, avoiding long export requests timing out at a CDN or proxy. Unexpected HTML API responses now show an actionable message instead of a JSON parsing error. Existing synchronous CLI clients remain supported. ([#24](https://github.com/JustFlows/justflows-ce/issues/24))

- **Block access to export metadata through shared upload storage.** The `/uploads` handler rejects the reserved `static-export` namespace, including encoded paths, so deployment metadata and stored export objects cannot be fetched through upload URLs. ([#24](https://github.com/JustFlows/justflows-ce/issues/24))

## [0.3.4]

### Added

- **Plugins can attach files to emails.** `ctx.mail.send({ attachments: [{ filename, content, contentType }] })` sends up to 5 files (PDF, PNG, JPEG, CSV, plain text, calendar; 10 MB each, 15 MB together) through SMTP, sendmail, or a plugin transport (`message.attachments`). The delivery log keeps only their names, types, and sizes, so a delivery retried from the admin is sent without them. Shop uses this to send invoices and credit notes as PDF. See docs/EMAIL.md.
- **Private file storage for plugins.** `ctx.files` (permission `files:private`) stores files for one site that are never public, such as products sold as downloads, and a plugin route answers `{ file: { key } }` to have the host stream one, with `Range` support and without revealing the storage address. Settings → Storage sets an S3-compatible connection (AWS, OVH, Cloudflare R2, MinIO, …) on the root site for every site; a site may save its own when its plan allows `feature.ownStorage`; with it off, the Storage page is removed from that site's admin. Without one, private files go to the installation's `STORAGE_DRIVER=s3` bucket under `.private/` (not when `STORAGE_S3_PUBLIC_URL` makes it public; `/uploads` never serves that folder) or to `PRIVATE_STORAGE_PATH` on disk. Each site has its own folder. A changed storage starts a background copy of existing files; downloads keep working meanwhile. New limits `files.count` and `files.bytes` count private files per site. Adds migration `0042_private_files`. See docs/PLUGINS.md and docs/MULTISITE.md.
- **Plugin routes can take file uploads.** A route registered with `binaryBody: { maxBytes }` receives the raw request body as a `Buffer` (up to 1 GiB) instead of JSON, with CSRF and rate limits unchanged.
- **Plugins can read date ranges and page through their rows.** `ctx.databases.find()` accepts `range` (`gt`, `gte`, `lt`, `lte` per column) and `after`, a keyset cursor that continues after the last row of the previous page in `orderBy` order. Together they read any number of rows in a period, 500 at a time. Works on PostgreSQL, MySQL, and MariaDB. See docs/PLUGINS.md.
- **Plugins can read one published page with its blocks.** `ctx.content.getPublished({ type, slug, locale })` returns a published entry and its blocks, in the visitor's language when a translation is published, or `null`. It requires `content:read` and is optional on the SDK type, so plugins on older hosts keep working. Shop uses it for its shared product layout. See docs/PLUGINS.md.

### Fixed

- **Plugin admin pages can open PDFs in a new tab.** Tabs opened from a plugin's admin page no longer inherit its frame sandbox (`allow-popups-to-escape-sandbox`), so Chrome shows PDFs and printable pages there instead of blocking them (`ERR_BLOCKED_BY_CLIENT`).

## [0.3.3]

### Added

- **A website can connect its own domain.** Settings → Domains adds a domain by DNS records (a TXT check plus a CNAME) or, with Bunny DNS, by pointing the domain's nameservers at the platform. A background check verifies DNS, attaches the hostname, and issues the certificate before the domain is served. A connected domain can become the primary address, and the site's other addresses then redirect to it. A domain that is never verified is released; one that stops pointing here is no longer served. With nameservers, the website manages its own MX, TXT, and other records. Adds migration `0039_custom_domains`. ([#23](https://github.com/JustFlows/justflows-ce/issues/23))
- **Offer custom domains as a paid feature.** Platform → Custom domains turns the feature on, chooses Bunny.net or this server, sets your own nameservers, and holds an upgrade link. Each website's access comes from the limits `feature.customDomains`, `domains.custom`, and `feature.managedDns`, which Defaults and plugins can set per plan. Plugins with `platform:tenancy` can refuse a domain with the `domain.beforeAdd` gate and react to `domain.added`, `domain.activated`, `domain.failed`, and `domain.removed`. `/api/domains/tls-allowed` answers Caddy's on-demand TLS check. See docs/MULTISITE.md. ([#23](https://github.com/JustFlows/justflows-ce/issues/23))

- **Dropdown plugin settings from core lists.** A plugin setting can be a `select`, with its own choices or with `optionsSource: "timezones"` or `"countries"`, filled in from the same lists as Settings → General. Saving refuses a value that is not listed. Core now has one ISO country list. Plugins can read the site's time zone and that country list with `ctx.i18n.timeZone()` and `ctx.i18n.countries()`. See docs/PLUGINS.md.
- **Plugin jobs can run for every site.** A job registered with `perSite: true` runs once for each site where the plugin is active, inside that site's context and database, and receives `siteId`. One site's failure does not stop the others. Background jobs are now described in docs/PLUGINS.md.
- **Plugins can write their tables atomically.** `ctx.databases.transaction()` runs several row calls as one transaction, and `insert()`, `update()`, and `increment()` give plugins a unique-key claim, compare-and-set, and a guarded counter in one statement. `find()` and `findOne()` accept `orderBy` and `lock`. Works on PostgreSQL, MySQL, and MariaDB, on the shared database or a plugin's separate one. See docs/PLUGINS.md.

### Changed

- **Plugin row filters match `null` with `IS NULL`.** `ctx.databases.find()`, `findOne()`, and `delete()` used to compare `null` with `=`, which matched nothing. An invalid column name in a filter is now an error instead of being dropped from the filter.
- **Only active hostnames route.** A hostname a website is still verifying, or one that failed its checks, is not served. Hostnames that already existed, and ones an operator adds on a website page, stay active. ([#23](https://github.com/JustFlows/justflows-ce/issues/23))
- **Connecting a domain by nameservers needs a TXT check first.** Add the `_justflows` TXT record at the domain's current DNS provider, then change the nameservers. A domain that already uses the platform's nameservers connects with DNS records instead. DNS records can be edited once the domain is verified. Adds migration `0040_security_hardening`. ([#23](https://github.com/JustFlows/justflows-ce/issues/23))

### Fixed

- **Plugin admin pages keep their language and route after a reload.** The host delivers context when hydration attaches, even if the plugin iframe loaded before its handlers. Later language and catalog changes reach the frame too. ([#69](https://github.com/JustFlows/justflows-ce/issues/69))

- **Plugin updates accept dropdown settings.** The package installer now accepts `select` settings and preserves their fixed choices and core country or time-zone sources, allowing Shop 0.1.3 to install. Startup logs now report an active plugin's missing module or registration failure.

- **Transactions on a plugin's separate database.** A plugin's separate database ignored transactions and reported no changed rows; both now work as on the main database.
- **A website's settings stay inside that website.** Installation SMTP credentials are only used with the installation's own mail server, and a site that sends through its own server enters its own password. Only the main site can allow private AI provider addresses. Removing or reinstalling a theme, or switching CSS provider, on one site no longer changes the files another site uses. ([#23](https://github.com/JustFlows/justflows-ce/issues/23))
- **Plugin routes answer only on sites where the plugin is on**, and a sign-in only counts on the site it was made for. ([#23](https://github.com/JustFlows/justflows-ce/issues/23))
- **A site that cannot be looked up is not served.** When the site list, a site's own database, or its plugin list cannot be read, the request gets a temporary error instead of single-site behaviour. ([#23](https://github.com/JustFlows/justflows-ce/issues/23))
- **Managing users does not grant more access than you have.** Someone with user management can assign roles, custom roles, permissions, and scopes only within their own access, and cannot change or remove an administrator. A permission they hold only partly, such as for their own content, cannot be given to anyone else. API keys are limited to their own permissions and scope.
- **Uploaded packages must be pinned or marketplace-signed.** A signature inside the package's own manifest is no longer accepted.
- **Outbound requests check the address they connect to.** Webhooks, AI providers, and agent downloads refuse private addresses in every IPv6 form, at connection time. A webhook response is read only up to a small limit and within the delivery timeout.
- **Uploads are bounded.** Each site has a limit on uploads in progress, oversized uploads are refused before and while they are read, uploads accept only a few small form fields, image processing runs a few at a time, and generated image sizes count toward media limits from the moment the upload is accepted.
- **Static export only crawls the site being exported.** A website other than the main site cannot choose the address the exporter connects to, and the exporter reaches the site through this application rather than the site's own DNS. ([#23](https://github.com/JustFlows/justflows-ce/issues/23))
- **Removing an unverified domain leaves the CDN alone.** Only a hostname this installation attached is detached when a domain is removed or expires. Adds migration `0041_domain_provider_attachment`. ([#23](https://github.com/JustFlows/justflows-ce/issues/23))
- **Dependencies:** multer 2.4.0, qs 6.16.0, ip-address 10.7.3, and esbuild 0.25.12 for drizzle-kit.

## [0.3.2]

### Added

- **Turn site features on or off, and cap each kind of content.** A website can limit users, posts of each type, custom content types, media files, media megabytes, plugins, and custom roles. It can also turn off comments, theme upload, design, roles, responsive images, security sections, PWA, redirects, and the other site admin sections. Off hides that menu and blocks the feature. An empty number means no limit. A feature left on stays available. Defaults copy onto a website when it is created. ([#23](https://github.com/JustFlows/justflows-ce/issues/23))
- **Set the limits a new workspace or website starts with.** Platform → Defaults stores a number for each limit. Content types a plugin has already created, such as a shop's products, are included. A new workspace and a new website copy those numbers when they are created. An empty field means no limit. Workspaces and websites that already exist keep the limits on their own pages. ([#23](https://github.com/JustFlows/justflows-ce/issues/23))
- **Platform has its own place in the admin menu.** Workspaces and Sites are the tabs at the top of that section. Settings no longer includes Platform. ([#23](https://github.com/JustFlows/justflows-ce/issues/23))
- **Assign limits to a workspace or a website.** A platform operator sets how many sites a workspace may have, and how many users, content entries, and megabytes of media a website may have. An empty field means no limit. New items are refused at the limit; existing items stay. Plugins register their own meters and call `ctx.quotas.check` before they create a record. A plugin with `platform:tenancy` can set the same limits. See docs/MULTISITE.md. Adds migration `0038_quota_limits`. ([#23](https://github.com/JustFlows/justflows-ce/issues/23))

### Fixed

- **Remove a workspace even when its separate database was never provisioned.** Permanent deletion tolerates missing site or workspace tables and an already missing separate database, then removes the workspace from the platform database. Other database errors still stop deletion. ([#23](https://github.com/JustFlows/justflows-ce/issues/23))
- **Turning a plugin off on another site clears that site's plugin menu.** Shop screens such as Import products stayed under Extensions after deactivate because the shared module was not unloaded and a short admin-app cache kept those routes. That site's menu now drops inactive plugins immediately. ([#23](https://github.com/JustFlows/justflows-ce/issues/23))
- **Turning a plugin off on another site can delete that site's plugin data.** Another site cannot uninstall a plugin. When `deleteDataOnUninstall` or `deleteContentOnUninstall` is on, deactivate there runs the same site-scoped cleanup as a remove: the `deleteData` hook, owned pages and posts, and that site's rows. Tables stay for other sites. ([#23](https://github.com/JustFlows/justflows-ce/issues/23))
- **A turned-off site feature removes its control.** Create user roles, custom theme upload, the assistant, and responsive image tools stay out of that website's admin when the switch is off. The server still refuses the action. ([#23](https://github.com/JustFlows/justflows-ce/issues/23))
- **Saving the signup database updates the connection workspaces already use.** Changing the host, port, database name, or username on Platform → Workspaces writes that connection, and workspace rows that still point at the previous one pick up the new values. Test connection checks the login. A signup that cannot reach the database does not leave a workspace behind. ([#23](https://github.com/JustFlows/justflows-ce/issues/23))

## [0.3.1]

### Fixed

- **An update comes back after it restarts.** The update installed dependencies from a lockfile that named sharp's Linux binary but did not include the file, then restarted. The new process could not start, and the site stayed on the temporary error page. The update now installs that binary for the machine it is running on before it restarts. Release archives lock the binary as well, so a later install can find it.

## [0.3.0]

### Added

- **A full-admin agent can edit the whole site.** MCP tools now cover the header library, the footer, page templates, theme appearance, reusable blocks, patterns, error pages, permalinks, trash, analytics, comment rules, cookies, and email templates. A page's header is set with `content_set_header`. Each tool calls the management API with the same capability check as the admin. A full-admin key sees every one of these. Zip uploads, webhook secrets, API keys, and applying a core update stay in the admin. ([#159](https://github.com/JustFlows/justflows-ce/issues/159))

### Fixed

- **Theme and plugin images use the responsive variants.** A shop card, a theme HTML tile, or any other plugin image that points at an upload is now served as AVIF or WebP, with a sized JPEG fallback, the same way an image block is. A hero background is included. Turning responsive markup off in Tools still serves the original. ([#103](https://github.com/JustFlows/justflows-ce/issues/103))
- **An uploaded theme keeps its Customizer section.** Controls declared in the theme package show in the Customizer, and the block inspector shows the fields that package named. The theme's own colours, fonts, and sizes are the starting values. A theme already installed picks this up from its package without being uploaded again. ([#165](https://github.com/JustFlows/justflows-ce/issues/165))

## [0.2.9]

### Added

- **A plugin can be offered to other sites.** On Plugins, the main site turns on “Allow on other sites” for each plugin. Another site can then activate or deactivate it. It is not turned on there until that site does so. That site cannot install a plugin, open the Marketplace, or remove a plugin. Only the main site can remove one. ([#23](https://github.com/JustFlows/justflows-ce/issues/23))
- **Edit a website from Platform.** A platform operator opens a website from the workspace list. Its page shows the site id and the website's name, description, address, domains, status, and database connection. Those fields can be changed there. Moving a website onto a different database stays a separate step. ([#23](https://github.com/JustFlows/justflows-ce/issues/23))
- **Manage a website's users from Platform.** The website page links to a Users page where a platform operator lists, adds, edits, and removes that site's accounts, changes their role, and sets a new password. It works for websites with isolated users and on a separate database: the accounts are read from and saved to the database that website uses. If that database cannot be reached, the page says so and changes nothing. Each change is logged in the website's audit log and in the platform audit. ([#23](https://github.com/JustFlows/justflows-ce/issues/23))
- **Remove a deleted website completely.** On Platform, a website that is suspended or already marked deleted can be removed at once. Pages, users, and files go with it. A shared database is not dropped. The same cleanup runs on its own after a number of days set on that page. 0 leaves deleted websites in the list until they are removed there. The platform workspace cannot be removed. ([#23](https://github.com/JustFlows/justflows-ce/issues/23))
- **Delete a customer website from its settings.** An administrator of a site created later can delete that website under Settings. They confirm by typing the hostname. The platform site cannot be deleted this way, and a shared signup database is left in place. ([#23](https://github.com/JustFlows/justflows-ce/issues/23))
- **Multi-site workspaces with a database choice.** One installation can serve many hostnames. Each workspace uses the current database or a separate database, with isolated users or shared users and per-site roles. Unknown hosts are refused. Platform operators suspend and reactivate a workspace without affecting the others. Public signup assigns `slug.example.com` on the current database. A separate database is chosen only by a platform operator who supplies the connection. Plugins read the current workspace and, with `platform:tenancy`, create and manage workspaces through `ctx.tenancy` and `/api/manage/v1/tenants`. See docs/MULTISITE.md. Adds migration `0037_tenancy`. ([#23](https://github.com/JustFlows/justflows-ce/issues/23))
- **Store uploads in S3, R2, or MinIO.** `STORAGE_DRIVER=s3` now stores media in an S3-compatible bucket, signed with AWS Signature V4. Set `STORAGE_S3_BUCKET`, `STORAGE_S3_REGION`, `STORAGE_S3_ACCESS_KEY_ID`, `STORAGE_S3_SECRET_ACCESS_KEY`, and `STORAGE_S3_ENDPOINT` for anything other than AWS. The older `S3_*` names are still read. Media URLs stay `/uploads/...`: Justflows streams them from the bucket, or redirects to `STORAGE_S3_PUBLIC_URL` when set. `STORAGE_S3_PREFIX` lets several installs share a bucket. `pnpm storage:sync` copies existing local uploads into the bucket. Before this, the setting was read but ignored. See docs/MEDIA.md.

### Fixed

- **A manual restart no longer tells every host to use Plesk.** On this kind of server the notice says to restart the Justflows service. Plesk is mentioned only when the app is running under Passenger.
- **Saving performance settings finishes the restart.** The save stopped the app and systemd started it again, but the page only watched a health check that stays unfinished until the app has loaded, and it gave up before that. It then said to restart the app in Plesk. The app now loads as soon as the process starts, and the page waits until that load has finished.
- **An update reloads the running app.** Applying an update, or saving the server cache, only asked Phusion Passenger to reload. A site started by systemd kept serving the previous version. Justflows now restarts itself under systemd, Docker and other containers, Kubernetes, PM2, forever, supervisord, OpenRC, s6, runit, launchd, nodemon, and a Windows service. When nothing is supervising the process, it starts the app again.
- **A sub-site uses its own name and pages.** The public site read the first website in the database, so a sub-site showed the workspace name in the browser title, header, and description, and could serve that website's pages, comments, and mail name. Those now come from the website the visitor opened. ([#23](https://github.com/JustFlows/justflows-ce/issues/23))
- **Deactivating a plugin removes its admin pages from that site.** Shop stayed active on the main site, and its screens (Import products, Bulk edit, Attributes, and the rest) stayed in the top menu of a site that had turned Shop off. That site's menu now lists only plugins that site has turned on. ([#23](https://github.com/JustFlows/justflows-ce/issues/23))
- **Activating a plugin on the main site creates its tables in every site database.** Shop tables were created only in the main site's database, so a site on its own database had none. The main site now creates those tables in each site database when the plugin is activated there, and again when the server starts with that plugin already active. Another site still cannot create or delete them. ([#23](https://github.com/JustFlows/justflows-ce/issues/23))
- **Another site shows the plugin version the main site installed.** A site on its own database kept the copy from when the plugin was first offered, so Plugins there still said Shop 0.1.1 after the main site updated to 0.1.2. That site now shows and activates the main site's current package. It stays off until that site turns it on. ([#23](https://github.com/JustFlows/justflows-ce/issues/23))
- **A website on the platform domain is a subdomain.** Opening it from Platform showed the domain kind as custom. A hostname under the signup domain, such as `dirkswebsite.justflows.com`, is a subdomain. A hostname outside that domain stays a custom domain. ([#23](https://github.com/JustFlows/justflows-ce/issues/23))
- **A customer site can turn static export off.** Tools on that site has its own switch. Turning it off stops new exports and automatic rebuilds of that website. It does not change the installation, and files already exported stay until that site clears them. ([#23](https://github.com/JustFlows/justflows-ce/issues/23))
- **An agent stays on the website it was connected to.** The MCP address shown in the admin is that site's own `/api/mcp`. A key or sign-in for one website is refused on another, so it cannot read or change the other site. ([#23](https://github.com/JustFlows/justflows-ce/issues/23))
- **Customer sites no longer show the server folder or the recovery environment variable.** Clearing a static export says it removes this website's export. The admin-path recovery instructions stay on the platform site. ([#23](https://github.com/JustFlows/justflows-ce/issues/23))
- **CDN settings stay on the platform site.** A customer site can clear its own cached pages. It cannot change the CDN connection. ([#23](https://github.com/JustFlows/justflows-ce/issues/23))
- **A saved page shows on the public site without waiting for the CDN.** When revalidation clears pages, content, menus, theme, CSS, or site context, the CDN drops that site's cached pages as well. Each site connects its own CDN under Settings → CDN, where it can test the connection and purge the site by hand. Bunny.net is the first provider. The API key is encrypted and is not shown again. `BUNNY_API_KEY` and `BUNNY_PULL_ZONE_ID` still apply to every site without its own connection. ([#23](https://github.com/JustFlows/justflows-ce/issues/23))
- **The admin sidebar on a customer site.** Every admin page asked the installation for updates, which a customer site is not allowed to see, so the browser reported 403. The sidebar now receives only the installed version. ([#23](https://github.com/JustFlows/justflows-ce/issues/23))
- **A site icon shows on the public site.** The public page was kept at the CDN for 30 days, so the icon saved in the admin never appeared on the website. Public pages are no longer stored there unless browser cache is turned on. A customer site's address no longer replaces the installation address. ([#23](https://github.com/JustFlows/justflows-ce/issues/23))
- **Each site keeps its own object cache.** Menus, theme, and published pages were stored under keys that omitted the site, so one site could be served another's cached page. Those entries now include the site id and are written to `.cache/<siteId>/`. Removing a website removes that folder. ([#23](https://github.com/JustFlows/justflows-ce/issues/23))
- **Installation settings stay on the platform site.** Static export and responsive-image settings are written to the installation `.env` and apply to the whole process. A customer site no longer shows those forms. Its export still runs into its own folder. ([#23](https://github.com/JustFlows/justflows-ce/issues/23))
- **Public signup can use a separate database.** Platform → Public signup stores one database connection. Every new signup creates its workspace there, and this installation keeps the platform site and the routing. The password is encrypted and is not shown again. ([#23](https://github.com/JustFlows/justflows-ce/issues/23))
- **Signing in at a renamed admin address.** The redirect from that address back to the login page was cached, so a correct password and authenticator code landed on the login page again. That redirect is no longer cached. ([#51](https://github.com/JustFlows/justflows-ce/issues/51))
- **Each site keeps its own admin address.** The custom admin path was remembered for the whole installation, so a customer site's `/admin` showed the under-construction page after the main site moved to another path. Each site now uses only the path saved on that site. ([#23](https://github.com/JustFlows/justflows-ce/issues/23))
- **Public signup from another site.** Creating a workspace through `POST /api/signup` no longer requires the admin CSRF cookie. The marketing site can submit the form. Signup stays rate limited. ([#23](https://github.com/JustFlows/justflows-ce/issues/23))
- **Public signup settings on PostgreSQL.** Saving the signup domain stored the JSON as a string, so Platform showed an empty form after refresh. The saved domain is read back into the form. ([#23](https://github.com/JustFlows/justflows-ce/issues/23))
- **Plugins and themes on PostgreSQL.** Saving a plugin wrote `0` into the boolean `safe_mode` column, so the plugins and themes pages failed before they could reach the Marketplace. Language defaults had the same integer/boolean mismatch.
- **Fresh PostgreSQL install.** The consolidated baseline indexed `audit_log.occurred_at` before that column existed, and three later tables used `varchar` foreign keys against `sites.id` and `users.id`. A new PostgreSQL database can finish installation. The matching columns are added in the compatibility step, and those foreign keys are `uuid`.
- **Admin menu on a second site.** The sidebar stayed on Dashboard because the signed-in role was loaded from `127.0.0.1`. That address is not a site once another hostname exists, so every other menu item was hidden. ([#23](https://github.com/JustFlows/justflows-ce/issues/23))
- **Installation pages stay on the main site.** Updates, diagnostics, platform, and the server cache are hidden from a site created later. That site keeps its own content, users, and settings. ([#23](https://github.com/JustFlows/justflows-ce/issues/23))
- **Each site's files stay in its own folder.** Trashed media moves into `uploads/<siteId>/.trash/` instead of a shared trash; items trashed earlier still restore. A static export from a second site crawls that site's hostname and writes to `static-export-sites/<hostname>/` instead of the main site's `static-export/`, and auto-rebuild queues each site separately. "Save as new theme" forks go to `packages-installed/sites/<siteId>/themes/`. The `STATIC_EXPORT_*` settings can only be changed on the main site. See docs/MULTISITE.md. ([#23](https://github.com/JustFlows/justflows-ce/issues/23))
- **Deleting a saved theme.** Deleting a theme made with "Save as new theme" failed with "Theme install path is invalid".
- **Trashed media could be downloaded through Apache.** The generated root `.htaccess` now refuses `.trash` paths; existing installs pick it up on their next start.

## [0.2.8]

### Added

- **Connect Claude, ChatGPT, Cursor and other AI agents over MCP.** Justflows now runs an MCP server at `/api/mcp`, switched on under Settings → API ("Let AI agents connect over MCP"). It also needs the management API switch. Cursor, Claude Code, Claude Desktop and VS Code connect with an API key. claude.ai and ChatGPT connectors sign in through OAuth 2.1 and a Justflows consent screen where the user can narrow the permissions. Settings → API → Connect an AI agent shows the MCP URL, creates a key with a Content editor, Full admin, or Read only preset, gives copy-ready setup for each client, and warns when the site is not on public HTTPS. Connected apps lists OAuth grants with last use and one-click revoke, under Settings → API for administrators. See docs/AI.md. ([#159](https://github.com/JustFlows/justflows-ce/issues/159))
- **MCP tools come from the management API.** Agents can discover the site, its content types and blocks, and create, edit, schedule, publish and trash content of any type. They can upload media from a URL and set alt text, manage menus, moderate and reply to comments, manage content types, change settings, languages and redirects, activate plugins and themes, clear the cache, and run a static export. Each tool calls the management API handler in-process with the same capability and scope checks. A session sees only the tools it can use, and users & roles tools stay off unless the key or grant turns them on. Agent-written blocks are validated against the block registry. New entries are drafts, and updates need the current version. Every agent change is audit-logged, and revision history shows "via Claude". Plugins add tools through the new `mcp.tools` filter (SDK: `McpToolDefinition`). ([#159](https://github.com/JustFlows/justflows-ce/issues/159))
- **Bring your own AI key: an assistant in the admin.** Settings → AI stores site-wide Anthropic, OpenAI, or OpenAI-compatible (OpenRouter, Azure OpenAI, Mistral, Groq, Ollama, LM Studio) keys. The API also supports personal keys for users with the new `ai:use` capability (administrators and editors by default); these take precedence for them. Provider configuration lives only under Settings → AI, with no AI controls on Security → Account. Keys are encrypted, write-only, and never sent to the browser. The assistant panel streams answers, uses the same tools as the MCP server as the signed-in user, runs read-only tools automatically, and asks for approval with a before/after preview before every change. The content editor's AI menu rewrites, shortens, or expands selected text, writes the excerpt and SEO metadata, writes image alt text, drafts from a brief, and translates into a linked draft. Every suggestion is reviewed before saving. Optional per-user daily limit. Conversations stay in the browser. Adds migration `0036_ai_byok`. ([#159](https://github.com/JustFlows/justflows-ce/issues/159))
- **Management API: media details and content search.** `PATCH /api/manage/v1/media/{id}` changes alt text, caption, and focal point. `GET /content` accepts `search` and `author` filters. ([#159](https://github.com/JustFlows/justflows-ce/issues/159))
- **Bulk edit from a plugin's content list.** When a plugin lists a content type (like Shop → Products) and ships a `{path}/bulk-edit` admin page, selecting rows shows a "Bulk edit" button next to Delete. The selection is handed to the plugin page through `sessionStorage` (`jf.admin.bulkSelection`). An `adminApp` route nested under one of the plugin's own pages (for example `products/bulk-edit` under `products`) no longer needs its own `adminMenu` entry: it stays out of the sidebar and uses the parent page's section.
- **Plugin and theme updates.** Plugins, Themes, and Marketplace show "Update available" when the Marketplace has a newer build that works with this version of Justflows, with an "Update to vX" button and "Check for updates". An active plugin is switched to the new build without a restart. If the new build fails to activate, the plugin is marked as an error and the reason is shown. Each plugin or theme has an "Auto-update" switch: a background job checks twice a day and installs updates within the same major version. Major updates wait for an administrator, and `JUSTFLOWS_DISABLE_AUTO_UPDATE=1` turns automatic updates off. Beta builds are only offered when beta installs are allowed. Updates go through the same signature, digest, and commercial-listing checks as installs, and are audit-logged.

### Changed

- **Database migrations `0001` through `0036` are consolidated into one `0036_baseline` file per dialect,** down from 51 files to 3. Fresh installs run the full baseline. Existing sites run only the parts of the baseline they have not recorded yet: a site on `0012_baseline` or any later migration skips everything it already applied, so earlier steps (like the `user_role` enum that `0034` removes) are never replayed. The baseline is then recorded once in `_migrations`, and later schema changes continue at `0037`.

## [0.2.7]

### Added

- **Polish, Ukrainian, and Russian.** Added public-site and admin interface translations, including navigation, comments, search, app installation prompts, and error and maintenance pages. All three languages are available in the admin language selector and server-rendered admin pages. Ukrainian and Russian are also offered in the installation language picker.

- **Demo mode.** The Demo mode plugin adds a Demo role and a demo sign-in for trying the site. That account can edit content. It is not an administrator, so settings, users, plugins, and themes stay closed to it, and the plugin never edits the administrator account. On a schedule it deletes the content, media, and comments that demo user created, then asks the plugins an administrator selected to restore their own data through the `justflows.demo.targets`, `justflows.demo.snapshot`, and `justflows.demo.restore` hooks.
- **SDK: `ctx.content.deleteCreatedBy(userId)`.** Permanently deletes content that user authored, media they uploaded, and comments they wrote, and drops their unpublished working revisions on other entries. It does not delete the user, and it refuses an administrator. Requires `content:delete`.
- **Placeholder images.** Justflows ships neutral placeholder images for a generic image, a featured image, a thumbnail, an avatar, and the social share image. Featured Image and Post List show the placeholder when a post has no image, an Image block without an image shows the generic one, and a page with no share image falls back to the site logo and then the share placeholder. Settings → Placeholders replaces any placeholder with your own image or turns them all off, and Featured Image and Post List can each turn them off. `og:image` is now an absolute URL.
- **SDK: `ctx.media` placeholders.** `ctx.media.placeholder(kind)` and `placeholderHtml(kind)` return the site's placeholder from a block's `render()`. `ctx.media.registerPlaceholder()` ships a default for a plugin's own kind, and the `media.placeholder` filter replaces or clears one. See docs/PLUGINS.md.
- **Shop page.** `/shop` lists published catalog products. A sidebar can hold search and category and tag filters. Products show in a grid by default, or as a list. Commerce → Shop page turns the sidebar, search, each filter, the default layout, and the visitor layout switch on or off.
- **Shop blocks choose from the catalog.** Product list and Related products show all products, products related to a product, products you pick, or products from chosen categories or tags, with a sort order and a product count. Gallery, Buy box, Breadcrumbs, and the details accordion can show a picked product on any page. Breadcrumbs follow the product's category, and every shop block field has a label and help text.
- **SDK: richer plugin block fields.** A block schema field can set `label`, `help`, `optionLabels`, `optionsUrl` (choices loaded from a same-origin route), `multiple` (a checklist saved as a string array), and `showWhen` (hide the field unless another prop matches). See `PluginBlockField` and docs/PLUGINS.md.
- **Product pages sell the catalog item.** A product detail page shows that product's price, stock, and variations. Choosing an option such as size updates the price, SKU, and stock, and Add to cart stores the selected variation. Related products come from the catalog. The product template no longer repeats the blog title and date.
- **Shop cart page.** `/shop/cart` lists each product with its photo, options, unit price, and line total. Quantities can be changed or removed, the subtotal follows the catalog tax display, and checkout stays closed until every line can be sold. Shipping is left for checkout. The cart template no longer shows the blog date and excerpt.
- **Shop checkout page.** `/shop/checkout` collects contact, shipping, and billing, then prices delivery, tax, and discounts from the shop settings. Country lists follow the selling and shipping countries. Guest checkout closes when the shop requires an account. Enabled payment methods are offered without collecting card details, and a placed order is stored as awaiting payment.
- **Shop registers a Customer role.** Activating the Shop plugin adds a `customer` user role with no administration access. It appears in New User Default Role, user invites, and the user editor, and can be the role new registrations receive. Deactivating Shop removes it from those lists.
- **Shop → Customers can add a customer.** The form collects the sign-in account, phone, company, tax ID, invoice address, and shipping address. The new account is also created under Admin → Users with the customer role. Plugins that declare `users:manage` can create users only in a role they registered.
- **Shop → Customers can edit a customer.** Open a customer to change their name, phone, company, tax ID, invoice address, and shipping address. The sign-in address stays on the user account.
- **Shop → Customers can import customers.** CSV, JSON, and XML files create or update customers, including invoice and shipping addresses. A new email also creates a user with the customer role. A matching email updates the shop record and leaves the existing sign-in alone.
- **Shop → Payments connects the provider accounts.** Turn on Stripe, PayPal, Mollie, Adyen, Square, bank transfer, cash on delivery, or check. Sandbox and live secrets stay in plugin secrets and are not returned to the browser. The page lists payment attempts, captures, cancellations, refunds, and disputes. Another plugin can add a gateway, including Justflows Payments, through the `justflows.shop.payments.gateways` filter.
- **Shop → Payments has a page per provider.** Open Mollie and choose Mollie checkout or the methods active on that profile. Checkout offers one of those, not both. Each method is its own choice and sends the customer straight to that method. Payment method logos at checkout can be turned on or off.
- **Mollie payments include the shop order.** Starting a Mollie payment sends the Justflows user id, the shop customer and order ids, billing and shipping addresses, the visitor's language, a cancel link, and the order lines with tax. The ids are stored in the payment's metadata.
- **Shop → Shipping calls DHL, PostNL, and DPD.** Test connection asks DHL Express for live rates, PostNL for delivery options, and DPD to sign in and list pickup points. Sandbox mode uses each carrier's test host. PostNL and DPD do not return a contract price, so the rate on the zone is still what the customer pays for those two.
- **Shop → Shipping covers zones and carriers.** Add shipping zones by country, postcode, or the rest of the world, then offer flat rate, free shipping, local pickup, or a carrier service. DHL, DPD, and PostNL are included. Another plugin can add a carrier through the `justflows.shop.shipping.carriers` filter. Carrier API keys stay in plugin secrets and are never sent back to the browser.
- **Plugins can keep pages out of the static export.** The new `staticExport.exclude` filter lists paths the exporter leaves to the live app, such as a cart, checkout, or account page. Those paths are never crawled, even when linked. Copies from earlier runs are removed, and the generated `.htaccess` and `_nginx.conf` route them to the app. With `STATIC_EXPORT_ORIGIN_URL` set, links and form actions that point at them go to that origin. Shop uses it for its cart, checkout, order confirmation, customer account, and order tracking pages. See docs/STATIC-EXPORT.md. ([#24](https://github.com/JustFlows/justflows-ce/issues/24))
- **Admin → Users opens a user page.** Click a user's name or row to open `/admin/users/<id>`. The page shows the account ID, role, created and last-updated dates, whether two-factor sign-in is on, the user's effective capabilities, and their authored content with counts by status and links to the 10 most recently updated items. Editors with `users:read` can now open this page too, read-only. Administrators also see the user's 20 most recent audit entries, IP addresses included, and can download the user's personal data. `GET /api/users/:id` returns these fields.
- **Users can have additional roles.** A user keeps one main role and can also hold other built-in or plugin roles, such as a subscriber who is also a shop Customer. Tick them under Additional roles on the user page, or send `additionalRoles` to `PATCH /api/users/:id`. Additional roles only add capabilities. Admin-only checks and the last-administrator guard still read the main role, and Administrator can only be a main role. An author or contributor can still edit only their own content when the role is an additional one. Admin → Users shows the extra roles next to the main one. Adds migration `0035_user_additional_roles`.
- **Existing users can become shop customers.** Adding a customer in Shop → Customers, or importing one, with an email that already signs in now links that user and gives them the Customer role. Before, this failed with "already exists". Their password and main role stay unchanged. A signed-in user who places their first order also gets the Customer role. The other way round works too: anyone who gets the Customer role, as main or additional role, from Admin → Users, an invite, or sign-up, now appears in Shop → Customers.
- **SDK: `ctx.users.addRole()`, `ctx.users.get()`, and `session.roles`.** `ctx.users.addRole({ userId } | { email }, role, actor)` gives an existing user one of the plugin's own roles as an additional role. `ctx.users.get(userId)` reads a user with all their roles. Both need `users:manage`, like `ctx.users.create`. Plugin HTTP sessions now include `roles`, with the main role first. All three are optional on older hosts. See docs/PERMISSIONS.md.
- **Plugin errors show up in Diagnostics.** Every plugin's `ctx.logger.error()` call, every exception from a plugin hook handler, and every uncaught plugin route failure now lands in Admin → System → Diagnostics → Recent errors, tagged `plugin:<id>`. Plugins do not opt in and cannot opt out. A failing plugin route now also returns a `requestId`.
- **Beta installs from the Marketplace.** A plugin or theme can set `registry.beta: true` in `justflows.json`. Admin → Marketplace and Themes show a Beta badge on it. Install stays off until an administrator turns on Settings → Marketplace → Allow installing beta plugins and themes, and each beta install then asks for confirmation with a warning first. `POST /api/marketplace/install` enforces the same setting and returns 403 while it is off. SDK: `isRegistryListingBeta()`.
- **Shop publishes health checks.** Diagnostics shows whether Shop setup is complete and whether each enabled payment gateway has its credentials for the current mode.

### Changed

- **Core updates are verified by default.** Every release now ships `justflows.zip.sig`, an Ed25519 signature over the archive and its version, next to `justflows.zip`. Update, force reinstall, automatic updates, and uploads all refuse an archive without a valid signature. To upload a release by hand, select `justflows.zip` and `justflows.zip.sig` together. A pinned `JUSTFLOWS_UPDATE_DIGEST` or an HMAC made with `JUSTFLOWS_UPDATE_SIGNING_KEY` still lets an operator apply their own build. `JUSTFLOWS_ALLOW_UNSIGNED_CORE_UPDATES=1` turns the check off. An operator's `JUSTFLOWS_UPDATE_SIGNING_KEY` no longer blocks the Update button, because official releases carry their own signature.

- **Shop sandbox mode uses the PostNL shipping sandbox.** With Sandbox / test mode on, Test connection still asks PostNL for delivery options, and it also creates a confirmed shipment on the PostNL shipping sandbox and reads that shipment's status. Live mode does not create a shipment.

- **SDK:** A plugin declares CSRF exemption, a host rate limit, and raw-body capture on the `ctx.http` route itself (`PluginHttpRouteOptions`). The host applies that policy and no longer matches Shop cart, checkout, catalog, or payment-webhook URLs.

- **Theme layout targets come from the active plugin.** `theme.layoutScopes` adds a customizer layout section (content width and wide width) for a public prefix and the pages under it. `permalinks.typeBases` contributes that type's default permalink base. Core ships neither; deactivating the plugin removes both. Shop registers Product (`/product`) and Shop (`/shop`) while it is active.

- **Plugin content lists show one row per item.** A menu page such as Shop → Products lists the site's default language only. Other translations stay on the content editor, where the language switcher already lives.

### Fixed

- **Inactive plugin roles temporarily use the default role.** Stored primary and additional role assignments are preserved when a plugin is disabled. An unavailable primary role uses the site's default role (Subscriber if that default is unavailable too); inactive additional roles grant no access. Reactivating the plugin restores those roles automatically. ([#22](https://github.com/JustFlows/justflows-ce/issues/22))

- **Admin feedback receives focus and scrolls into view.** New or changed confirmations, warnings, errors, and action results (including newly created API keys) now receive keyboard focus across the admin and full-screen editors. Errors take priority, dialog focus stays inside the dialog, and loading or unsaved-change indicators do not interrupt editing. ([#12](https://github.com/JustFlows/justflows-ce/issues/12))

- **Shop orders reserve stock, and a paid order commits it.** Placing an order holds tracked stock for the inventory hold time: available goes down and reserved goes up. When the payment is captured, that quantity moves to committed. An unpaid hold returns to available when the hold time ends. Opening Commerce → Inventory commits stock for payments that were already captured and releases holds that have expired.
- **Shop sends order, payment, and refund emails.** Placing an order emails the customer (Order confirmed) and the store contact address (New order). Capturing a payment emails Payment received, and recording a refund emails Refund issued. Commerce → Emails lists each message that went out. A template that is switched off is not sent.
- **Mollie checkout opens Mollie's payment page.** Choosing Mollie at checkout starts a payment and sends the customer to Mollie. A test API key opens Mollie's test payment page. The order stays awaiting payment until Mollie reports it paid. Bank transfer, cash, and check still confirm on this page.
- **Shop product pages calculate tax.** When tax is on, the product price, `{{price}}`, and related products follow Prices in the catalog. A price entered excluding tax is shown with tax added when the catalog displays prices including tax. The price suffix is filled in. When the catalog shows prices excluding tax, the product page shows that net price large and the including-tax price in small text beside it.
- **A rejected Mollie key shows on Diagnostics.** Shop tested a standard API key against Mollie's organization endpoint, which only accepts an organization token, so a sandbox key from Developers → API keys was refused. The connection test now uses the current profile. Admin → System → Diagnostics lists that failure on the overview and under Plugin health checks. ([#57](https://github.com/JustFlows/justflows-ce/issues/57))
- **Product options show in the content editor menu.** Editing a product listed one Product data item for the whole catalog. Images, pricing, inventory, shipping, attributes, variations, categories, and tags are now separate menu entries, and the editor shows the one you pick.

## [0.2.6]

### Added

- **Inline images, footnotes, and math formulas in the paragraph/quote editor.**
  The inline rich-text toolbar gained an image button (upload a file, paste a
  URL, or pick from the media library), strikethrough, and a "More formats"
  menu covering inline code, highlight, subscript/superscript, keyboard
  input, language markup, footnotes, and inline math (LaTeX, rendered with
  KaTeX). Footnotes are numbered in document order and collected into a
  footnotes list at the end of the page on the public site; math renders
  identically — self-hosted, no external requests — in both the editor's
  canvas and the published page.

### Fixed

- Public navigation accessibility labels and PWA install/update prompts now use the site translation catalogs, while preserving custom install text. ([#127](https://github.com/JustFlows/justflows-ce/issues/127))
- Completed missing translation keys for builder controls, security settings, and update progress in all five admin languages. Restart messages, block counts, and language previews now respect localization; blank translations are filled, and under-construction and static error pages translate their text and declare the correct document language. ([#17](https://github.com/JustFlows/justflows-ce/issues/17))

- **Selected paragraph/heading blocks looked cluttered in the page builder.**
  A selected-and-focused text block stacked three near-identical highlight
  layers — the block row's own selection background, a redundant duplicate
  outline, and the text field's hover tint — into one oversized, muddy box
  with no visible boundary between "this block is selected" and "this is the
  text field." The editing field now renders as a clean white inset with a
  clear border, and grows a little on focus instead of hugging the text.
- **Site URL changes in Settings could revert after a restart.** Saving a new
  site URL only updated the running process's environment, not the `.env`
  file it was loaded from, so the change was lost the next time the server
  restarted and `loadConfig()` re-read the stale value from disk.

## [0.2.5]

### Added

- **Configurable public-site PWA.** Settings → PWA lets a site owner turn
  their public site into an installable, offline-friendly Progressive Web
  App: app identity and generated icons, theme/background colors, display
  mode, a validated start URL, up to four app shortcuts, an install prompt,
  a branded offline fallback, and bounded static-asset caching. Disabled by
  default; enabling requires no build step, plugin, or file edit. Disabling
  retires the service worker cleanly at its existing URL so installed apps
  recover without manual cleanup. ([#127](https://github.com/JustFlows/justflows-ce/issues/127))
- **Customizable 404 and error pages.** Theme customize → **Error pages** lets
  an admin choose, per class (404, 403, 410, 429), what renders: the theme's
  own template resolution, Justflows' built-in page, or a specific published
  page — offered once per translation group, so the matching locale renders
  automatically. The template hierarchy gains `403`, `410`, `429`, and a
  shared `error` fallback slot alongside the existing `404`; themes can ship
  `templates/403.json` / `410.json` / `429.json` / `error.json` through the
  same per-site override mechanism (draft/publish/reset) 404 already had. The
  chosen source never changes the HTTP status — a selected page still answers
  403/404/410/429, it cannot 200 a blocked or missing resource — and every
  error response is sent `Cache-Control: private, no-store`. 500 and a new,
  separate **maintenance mode** (Settings → Site visibility, distinct from
  "Site is live") always render a static, dependency-free page with an
  admin-editable heading/message and no database, cache, or plugin-runtime
  access, so they still work during a database outage; the pre-boot `server.js`
  layer's boot-failure response no longer leaks the underlying error message
  and now renders the same branded page. Both the static fallback and the
  built-in 404/403/410/429 pages are localized from the request (URL prefix,
  then `Accept-Language`) across the site's bundled languages. A real 410 now
  fires for a URL whose page was trashed (soft-deleted) rather than never
  existing, until trash retention expires it into a normal 404; the public
  site's global and search rate limiters now answer 429 with the themed page
  instead of plain JSON/text. Admin-provided heading/message text is
  sanitized before storage and HTML-escaped at render; built-in copy never
  reflects the request path, query, or headers.
  ([#92](https://github.com/JustFlows/justflows-ce/issues/92))

## [0.2.4]

### Added

- **Comment spam filtering and submission throttling.** Public comment
  submissions now go through a local heuristic scorer (links, keywords,
  repeated text, disposable email domains, a render-age token, and terms
  learned from "mark as spam") that auto-approves, holds, or auto-marks spam
  per configurable score thresholds in Settings → Discussion → Spam
  protection. Signed-in commenters get a separate rate-limit bucket alongside
  the existing per-IP one. Admins get author/domain/IP/phrase block and allow
  lists (with one-click "Block email/domain/IP" actions from the moderation
  queue), a "hold a first-time commenter" option, an "auto-approve a
  returning commenter" option, and a configurable spam retention/purge
  window. A new `comments.spamBackend` SDK filter lets a plugin attach an
  external spam-scoring service (Akismet-style) without becoming a hard
  dependency — the host always applies its own thresholds. All checks run
  server-side; blocklist/allowlist changes are audit-logged.
  ([#109](https://github.com/JustFlows/justflows-ce/issues/109))

### Fixed

- **Admin content list and menu/content pickers hid content in non-default languages.** Admin → Content, the "add items" picker in Menus, and the page picker in the menu designer all scoped their `/api/content` requests to the site's default published language, so editors couldn't find or select pages/posts written in any other language. These admin views now list content across every language; Admin → Content gained a language filter chip row (shown once the site has more than one language), and the menu content picker shows each item's locale next to its slug.

- **Replying to a comment on a translated post could fail with "Cannot reply to that comment".** The public comment thread lists comments from every translation of a post — a comment left on one language shows under every locale of that post — but submitting a reply checked the parent comment's content id against only the page currently being viewed, rejecting replies to a comment that lived under a sibling translation. Reply submission now matches the parent against the whole translation group, the same grouping already used to render the thread.

## [0.2.3]

### Added

- **Scheduled publishing and expiry.** Schedule posts, pages, custom content and
  working revisions from the editor, with browser/site timezone display, a
  filterable publishing agenda and signed draft-preview links. Database-backed
  jobs catch up after restarts and publish or expire each entry independently of
  its translations. Actual transitions update webhooks, feed hooks, sitemap and
  caches, with revision history and schedule audit entries. ([#98](https://github.com/JustFlows/justflows-ce/issues/98))

- **Force reinstall from Admin → Updates.** A "Force reinstall" button
  re-downloads and reapplies whatever the update gateway currently publishes
  as latest, even when it's the version already installed, to repair a
  corrupted core install (a bad copy, an interrupted dependency install, a
  manually edited file) without waiting on a new release. It runs the exact
  same verified pipeline as a normal remote update — checksum and signature
  checks included — and still restarts the site.

### Fixed

- **Core update dependency install could fail with `ERR_PNPM_OUTDATED_LOCKFILE`.**
  `scripts/make-zip.sh` shipped the full monorepo `pnpm-lock.yaml` in release
  archives alongside `package.json` manifests that `prepare-hosting.js` had
  already stripped `devDependencies` from for npm hosting, so
  `pnpm install --frozen-lockfile` rejected the mismatch on any host with pnpm
  on `PATH`. Release archives no longer include `pnpm-lock.yaml`, and applying
  a core update now removes a stale one left by an earlier release before
  installing, so dependency install falls through to the npm +
  `package-lock.json` the package actually ships.

## [0.2.2]

### Added

- **Diagnostics: email and storage test actions.** Admin → System →
  Diagnostics' "Test services" panel now covers **email** (sends a real test
  message through the configured transport to the site's admin address) and
  **storage** (a write/read/delete round trip against the configured uploads
  directory) alongside the existing database, cache, and jobs checks. The
  server-host reproduction commands are now copyable with one click.
  ([#57](https://github.com/JustFlows/justflows-ce/issues/57))

- **Built-in site search.** Public `/search` pages and the `core.search` block
  support locale, type, taxonomy/date filters, relevance, highlighting, and
  pagination. Admin content search uses a shared incremental database full-text
  index with access scopes; Tools adds visibility settings and index rebuild.
  The headless search API and documented plugin backend interface preserve
  live publication checks, with rate limiting and opt-in anonymous metrics stored in the database (no console or file logging).
  ([#101](https://github.com/JustFlows/justflows-ce/issues/101))

- **Automatic responsive images and modern formats.** Raster uploads now
  generate a configurable set of width-scaled variants plus WebP (and AVIF when
  enabled) alongside the untouched original, inline on upload and backfillable
  from a new **Admin → Tools → Responsive images** job with progress and
  per-file failures. Every public surface that renders an uploaded image now
  goes through one resolver — `core.image`, the **Gallery** block (grid,
  masonry, carousel, slideshow, list, and lightbox), blog-post-list featured
  thumbnails, and the Featured Image theme block — emitting `<picture>` /
  `srcset` / `sizes` with format fallback, intrinsic `width`/`height` to prevent
  layout shift, and `loading="lazy"` / `decoding="async"` defaults with an
  `eager` opt-out (`fetchpriority="high"`) for above-the-fold images; the
  exported `renderResponsiveImage` / `renderMediaImage` helpers give plugin and
  theme blocks the same output. Each asset carries a focal point, set by
  clicking the subject in the Media Library, that drives thumbnail crops and
  `object-position`. Generation, a public-markup toggle
  (`JF_IMAGE_RESPONSIVE_MARKUP` — serve originals everywhere without deleting
  variants), AVIF, quality, widths, max dimension, EXIF/GPS stripping, thumbnail
  size, and a keep-original filename allowlist are all configurable in the same
  panel and written to `.env` as `JF_IMAGE_*` with no restart. SVGs are never
  rasterised, variants live under the same `uploads/` path so CDN/S3 offload and
  static export cover them for free, and migration `0027_media_responsive`
  supports all database dialects. See `docs/MEDIA.md`.
  ([#103](https://github.com/JustFlows/justflows-ce/issues/103))

- **Headless federated management API.** Revocable API keys (Admin → Settings →
  API) authenticate a versioned `/api/manage/v1` surface that federates content
  (CRUD, publish, revisions), media, comments, menus, content types, users,
  roles, settings, languages, redirects, plugin/theme listing and activation,
  cache and static-export triggers, and diagnostics/health behind the same
  capability checks as the admin UI — no parallel business logic. Each key
  carries an explicit capability set never broader than its creator's,
  re-checked against the owner's current access on every request, plus optional
  `AccessScope`, expiry, and allowed-IP / allowed-origin lists; the secret is
  shown once and stored only as a hash with a visible `jfk_` prefix. A master
  switch and per-key / global rate limits apply without a restart, wildcard CORS
  never reaches an authenticated route, and every create / rotate / revoke and
  auth failure is audited by key id. Admin → Settings → API is now the single
  home for both HTTP-API switches — the public-content API toggle moves here
  from Admin → Settings. `GET /api/manage/v1/events` publishes the event catalog with payload
  schemas, and a key with `settings:manage` self-registers and manages its own
  webhook endpoints. The full surface is described by a `bearerAuth` OpenAPI 3.1
  document at `GET /api/manage/v1/openapi.json`. Migration `0026_api_keys`
  supports all database dialects.
  ([#135](https://github.com/JustFlows/justflows-ce/issues/135))

### Fixed

- Unknown multi-segment public URLs (for example `/foo/bar`) now render the
  site's themed 404 — the theme's `templates/404.json` when it ships one,
  otherwise the built-in Justflows 404 — instead of Express's bare
  `Cannot GET`. Single-segment paths already did this; deep paths fell through
  the public router.

## [0.2.1]

### Fixed

- Admin links and navigation now use the configured custom admin URL, including
  content lists, sidebar links, builder shortcuts, and plugin links opened in a
  new tab. Rendered links preserve query strings and fragments, so copying or
  opening a link no longer falls back to `/admin` and returns a 404.
  ([#51](https://github.com/JustFlows/justflows-ce/issues/51))

### Added

- **Redirect manager.** Administrators can create, edit and disable exact,
  prefix and restricted-regex redirects with internal, content or validated
  external destinations; import/export CSV; review slug/permalink URL history;
  and turn aggregate public 404 reports into redirects. Loop checks include
  permalink history, safe equal-status chains collapse, and mutations are
  audited. Migration `0025_redirect_manager` supports all database dialects.
  ([#100](https://github.com/JustFlows/justflows-ce/issues/100))

- **Permalink settings.** Administrators can choose post URL presets or custom
  token structures, configure content-type and taxonomy bases, and select a
  trailing-slash policy. Known previous URLs redirect to current URLs with 301s;
  reserved routes and URL collisions are checked before saving. Core public
  links, canonical tags, and sitemap entries follow the active structure.
  ([#96](https://github.com/JustFlows/justflows-ce/issues/96))

- **Visual menu designer.** Admin → Menus is now a full designer instead of a
  flat link list: a drag-and-drop item tree with indent/outdent and undo/redo, a
  live `?preview=1` iframe, and one-click design presets. Each menu carries a
  layout/design contract (`design` column, migration `0024_menu_designer`) —
  layout (`horizontal`, `vertical`, `dropdown`, `multi-level-dropdown`, `mega`,
  `footer`, `drawer`), hover/click activation, alignment, a per-menu mobile
  breakpoint with a collapse pattern (`dropdown`, `accordion`, `drawer-right`,
  `drawer-left`, `fullscreen`) and enter/exit motion, plus depth and
  items-per-level caps. A NULL `design` renders the built-in defaults, so every
  existing menu is unchanged. Edits autosave to a `draft_items` / `draft_design`
  working copy that only the preview path reads; **Publish** promotes it and
  clears the draft. New front-end: the `partials/nav-menu.ejs` renderer,
  `/js/site-nav.js` (desktop flyouts, off-canvas mobile drawer, keyboard
  navigation, `prefers-reduced-motion`), and the `.jf-nav` styles shipped in the
  default theme's `global.css`.
  ([#61](https://github.com/JustFlows/justflows-ce/issues/61))

- **Per-item menu options.** Menu items gain a style preset and per-button
  styling (background / text / border colours validated as safe CSS values,
  radius, size, full-width), an icon or image (validated as safe asset URLs), a
  badge, a description line, `title` text, and extra `rel` tokens (`nofollow`,
  `sponsored`, `ugc`, `external` — `noopener noreferrer` is always added for
  `target="_blank"`). A `mega` layout's top-level items hold multi-column
  regions whose content is authored as blocks, sanitized on write against a
  fixed safe-block allowlist (no `core.html` / `core.code` / `core.embed`) and
  rendered through the same block pipeline as page content.
  ([#61](https://github.com/JustFlows/justflows-ce/issues/61))

- **Menu item visibility rules.** An item can be shown or hidden by visitor auth
  state, role, locale, or a plugin-provided condition. The checks are enforced
  server-side (fail-closed — an unknown or deactivated condition hides the item),
  and a menu that uses any auth/role/condition rule bypasses the shared public
  cache so every request resolves against the real session; the cacheability
  test itself is cached and invalidated on every menu save, so menus without
  rules cost nothing extra. Device targeting (`desktop` / `tablet` / `mobile`)
  is presentation-only, applied with the shared `data-jf-devices` CSS primitive
  now emitted into `/theme.css` for every theme.
  ([#61](https://github.com/JustFlows/justflows-ce/issues/61))

- SDK: `menu.design.presets` and `menu.visibility.evaluate` filters for plugins
  and themes, `MenuDesignSeed` / `MenuDesignPreset` types, and the menu
  layout / mobile-pattern / activation / alignment enums plus the mega-menu
  safe-block allowlist exported from `@justflows/sdk` as the single source the
  host re-exports. `navigation.items` now runs after the host resolves a menu
  (visibility applied), so appended items sit alongside the author's. See
  [Hooks → Contributing a menu design preset](docs/HOOKS.md#contributing-a-menu-design-preset).
  ([#61](https://github.com/JustFlows/justflows-ce/issues/61))

- **Platform support for syndication feeds.** The RSS 2.0 / Atom 1.0 / JSON Feed
  1.1 feature itself ships in the first-party **SEO Toolkit** plugin
  (`justflows.seo`, via the plugin registry); this release adds the host and SDK
  surfaces it needs, all of them generally useful:
  - `ctx.content.listPublished(query?)` — a plugin can read published entries
    (by type / locale / author / date; scheduled and expired excluded), requires
    the `content:read` permission.
  - `ctx.i18n.defaultLocale()` / `ctx.i18n.locales()` — the site's configured
    locales, read-only.
  - The `html.head` filter context gains `locale` (the page's content locale),
    so a plugin can emit locale-aware `<head>` tags.
  - A manifest may declare `hostCooperative: true`. The runtime normally leaves
    the first-party ids it renders itself (`justflows.seo`, …) inactive; the flag
    means the installed module only augments (feed routes, autodiscovery) and is
    safe to activate.
  - The hard-coded `justflows.seo` settings schema was removed from the host — an
    installed SEO plugin now supplies its own. Its "SEO" nav entry points
    straight at `/admin/plugins/justflows.seo/settings` (see the plugin-path
    convention under **Changed**).
  - Content editor → **SEO** tab gains an **Exclude from RSS / Atom / JSON feeds**
    checkbox for every content type (`fields.seoFeedExclude`), shown only while an
    SEO plugin that owns feeds is active.
    Per-taxonomy feeds remain open — the `taxonomies` / `terms` tables have no
    term-assignment UI or public archive yet.
    ([#102](https://github.com/JustFlows/justflows-ce/issues/102))

### Changed

- **Plugin, theme, and css-provider ids are now `justflows.<name>` only.** The
  manifest validator (`PLUGIN_ID_RE`, exported from `@justflows/sdk`) rejects any
  other namespace at install — the platform is first-party-curated, and the
  `justflows.` prefix is what the admin URL and `/ext/<id>/…` asset mount are
  built from.

- **Every plugin admin page now lives under `/admin/plugins/<pluginId>`, and a
  manifest declares its paths _relative_ to that namespace.** `adminMenu[].path`,
  `adminApp` route `path`, and `setupPath` are now a lowercase leaf (`"orders"`,
  `"orders/refunds"`) or `""` / omitted for the namespace root — never a leading
  `/`, `admin`, the plugin id, or a `.`; an absolute path is rejected at install.
  The host composes the absolute `/admin/plugins/<id>/…` URL from `manifest.id`
  (`resolvePluginAdminPath`, exported from `@justflows/sdk`), so a URL always says
  whether a screen is core or plugin-owned. Host-rendered first-party pages
  (Analytics, Cookie Consent) moved off their old top-level routes
  (`/admin/analytics`, `/admin/consent`); the `/admin/seo` → settings redirect is
  gone (its nav entry is `path: "settings"`); the SSR prefetch table no longer
  carries any plugin-specific route. First-party plugins (`justflows.analytics`,
  `justflows.consent`, `justflows.forms`, `justflows.seo`, `justflows.shop`) must
  be repackaged and reinstalled to pick up the new manifest paths.
  ([#102](https://github.com/JustFlows/justflows-ce/issues/102))

- Hand-authored scripts and styles under `public/` (`/js/site-nav.js`,
  `/js/site-chrome.js`, …) are served with `Cache-Control: no-cache` instead of
  a day-long `max-age`. They sit at stable, unversioned URLs and are not
  content-hashed, so a long TTL pinned stale copies after an update; `no-cache`
  still keeps the file cached and revalidates cheaply against the ETag (`304`).
  Content-hashed admin bundles keep their long cache lifetime.
  ([#61](https://github.com/JustFlows/justflows-ce/issues/61))

## [0.2.0]

### Fixed

- Core updates (Admin → Updates, both the uploaded `justflows.zip` and the
  remote "Update" button) no longer hang forever on _"Updating…"_. The
  copy/migrate/`pnpm install`/build/restart pipeline used to run synchronously
  inside the HTTP request that started it, blocking the single Passenger worker
  for minutes — so the site served nothing (the browser's request, `/admin`,
  everything 499'd) and, if the process was recycled or OOM-killed mid-run, the
  admin page was left with a request that never resolved. The work now runs in a
  detached worker process (`apps/server/dist/lib/core-update-worker.js`); the
  request returns immediately and both the caller and the admin UI follow
  progress through `.updates/status.json` (new `GET /api/updates/status`). A file
  lock rejects a second concurrent update with `409`, a run whose worker has
  died self-heals instead of wedging the UI, the admin page re-attaches to a running
  update after a reload, and its `fetch`es carry timeouts. Dependency install
  now uses `pnpm --frozen-lockfile` (matching the workspace) instead of
  `npm install` at the repo root, falling back to npm only when pnpm is not on
  `PATH`. The one transitional upgrade to this build runs the pipeline in the
  foreground (still writing status) when the worker cannot be bootstrapped from
  the archive.

## [0.1.9]

### Added

- Plugin-owned admin apps. A plugin can declare `adminApp` in its manifest and
  ship a self-contained HTML build; the host serves it at
  `/ext/<pluginId>/admin/**` and mounts each declared route in a same-origin
  `<iframe>` inside the admin shell (`PluginHostPage`). The two sides talk only
  over `postMessage` via the new `@justflows/admin-bridge` package — no shared
  React runtime, no core page, no core route. See
  [PLUGINS.md → Ship your own admin app](docs/PLUGINS.md).
  ([#24](https://github.com/JustFlows/justflows-ce/issues/24))

### Changed

- **Forms is now a fully standalone plugin.** The host no longer implements it:
  `lib/forms-public.ts`, `routes/forms.ts` (`/api/forms`), the
  `/justflows-forms/submit` endpoint, the `justflows.forms.form` render
  special-case and `/js/jf-forms.js` injection in `public-site.ts`, the
  `plugin-runtime` activation skip, the `admin-menu` / `plugins-db` fallbacks,
  and the admin-UI `FormsPage` + `BlockInspector` picker were all removed. The
  plugin (`plugin-registry-service/plugins/forms` v0.2.0) ships its own block,
  submit route, admin app, and public enhancement script. The additive,
  permission-gated `ctx.mail.send()` SDK API lets Forms send submission
  notifications through the host-configured transport without exposing mail
  credentials; a multi-form site loses the block's form picker until a generic
  plugin-block inspector lands.
  ([#24](https://github.com/JustFlows/justflows-ce/issues/24))

- Static / edge export. A new exporter
  (`apps/server/src/lib/static-export/`) crawls the site's own running server
  over loopback and writes every published page, its assets, locale variants,
  `sitemap.xml`, `robots.txt`, `favicon.ico`, the themed `404`, and the
  `/theme.css` build to `STATIC_EXPORT_DIR` (default `./static-export`), plus a
  `_static-export.json` manifest with per-file `sha256` and `Cache-Control`
  advice, plus a Cloudflare Pages / Netlify `_headers` file derived from the
  active Performance suite browser-cache settings. Run it from Admin → System →
  Tools → “Static site export”, `pnpm export:static`, or
  `justflows export static`. A master
  `STATIC_EXPORT_ENABLED` switch, output directory, public base URL,
  dynamic-endpoint origin, crawl limits, and auto-rebuild are editable from the
  Tools page and written to `.env` (`STATIC_EXPORT_*`), applied without a
  restart. **Clear export** (Tools card / `pnpm export:static -- --clear`)
  deletes the whole output folder; disabling the feature or auto-rebuild leaves
  files on disk. `STATIC_EXPORT_AUTO=1` re-runs a targeted incremental export (and
  prunes removed pages) after publish, unpublish, delete, menu, theme, or
  settings changes, debounced via the existing `cache.revalidated` action.
  Every same-origin sub-resource a page references is downloaded — `/theme.css`,
  `/js/*`, uploads, and plugin / custom-theme scripts and assets on their own
  paths (`/ext/<plugin>/…`, `/themes/<theme>/…`); only `/admin`, `/api` and the
  auth/submit endpoints are skipped. A targeted incremental run also fetches any
  asset a rebuilt page _newly_ references (an image or gallery block added to a
  page) even though it skips re-downloading unchanged ones — previously those
  files 404'd on the static host until the next full export. The
  `staticExport.assets` filter adds URLs the scanner cannot see. Plugins can now ship client-side assets first-class: a
  `manifest.assets` block (`{ dir?, scripts?, styles? }`) makes the host serve
  `<dir>/**` at `/ext/<id>/**` — no `ctx.http` route or `html.head` filter —
  and **concatenate every active plugin's scripts/styles into one
  content-hashed `/jf-plugins.<hash>.{js,css}` bundle** added to each public
  page (`PLUGIN_ASSETS_BUNDLE=0` for one tag per file). A marketplace plugin's
  front-end lands in the export automatically as that single bundle
  (`plugins/hello-world` demonstrates it). Pageview analytics keep counting: the
  Analytics plugin ships a `jf-analytics.js` beacon via `manifest.assets`, so it
  rides the `/jf-plugins.<hash>.js` bundle into the export with no
  analytics-specific code in the exporter. The exporter only stamps every page
  with a generic `window.__JF_ORIGIN__` hint; the beacon acts on that stamp
  (absent on the live server render, where views are counted server-side) and
  POSTs to the `/justflows-analytics/collect` ingest endpoint (rate-limited,
  CORS). The Cookie Consent runtime ships the same way, and its two calls (the
  record beacon and the cookie-disclosure fetch) resolve against
  `window.__JF_ORIGIN__` too, so a split-origin export still reaches them. Two
  additive `PluginHttpResponse` fields back this: `revalidate: true` runs the
  site-wide cache revalidation that `PUT /api/plugins/<id>/settings` does (so
  saving Consent settings regenerates the export under auto-rebuild, not only
  after a manual full export), and `cors: true` adds
  `Access-Control-Allow-Origin` for a vouched-for export origin on a public read
  the runtime fetches cross-origin (the Consent cookie-disclosure route). The
  Forms enhancement script ships the same way. Form blocks now
  submit in place: `jf-forms.js`
  posts by `fetch()` and shows the confirmation without leaving the page
  (native `<form>` POST is the no-JS / CAPTCHA fallback); `/justflows-forms/submit`
  gained a JSON response mode and CORS for allowed origins
  (`APP_URL` / `STATIC_EXPORT_BASE_URL` / `STATIC_EXPORT_ALLOWED_ORIGINS`, plus
  `localhost` off production). Keep the submit endpoint reachable via a hybrid
  proxy or `STATIC_EXPORT_ORIGIN_URL` (which also rewrites `<form action>` to an
  absolute URL). Object-storage/CDN deployment is documented (`aws s3 sync` /
  `rclone` / `rsync` + manifest-driven invalidation) with additive
  `staticExport.routes` / `staticExport.assets` / `staticExport.formAction` /
  `staticExport.completed` / `staticExport.deploy` SDK hooks. See
  `docs/STATIC-EXPORT.md`.
  ([#24](https://github.com/JustFlows/justflows-ce/issues/24))

- The page builder now has a categorized block-pattern library with theme-width
  previews, editable insertion, six accessible token-driven section starters,
  local and optionally synced site patterns, locale variants and RTL-aware UI,
  validated JSON import/export, additive theme SDK registration, required-block
  checking, `ctx.patterns.register()` contributions with automatic plugin
  lifecycle cleanup, and a bounded, sanitized opt-in marketplace directory.
  ([#110](https://github.com/JustFlows/justflows-ce/issues/110))

- Admin → System → Diagnostics completes the developer-tooling workflow with
  plugin scheduler status and safe failed-job retries, non-destructive database,
  cache, and scheduler test actions, copyable CLI reproduction guidance, and an
  additive `ctx.diagnostics.register()` SDK for permission-gated, namespaced,
  sanitized plugin health checks. This builds on the debug toolbar, request
  traces, support bundles, and core diagnostics shipped in 0.1.8.
  ([#57](https://github.com/JustFlows/justflows-ce/issues/57))

### Fixed

- Core updates (Admin → Updates, both the uploaded `justflows.zip` and the
  remote "Update" button) no longer hang forever on _"Updating…"_. The
  copy/migrate/`pnpm install`/build/restart pipeline used to run synchronously
  inside the HTTP request that started it, blocking the single Passenger worker
  for minutes — so the site served nothing (the browser's request, `/admin`,
  everything 499'd) and, if the process was recycled or OOM-killed mid-run, the
  admin page was left with a request that never resolved. The work now runs in a
  detached worker process (`apps/server/dist/lib/core-update-worker.js`); the
  request returns immediately and both the caller and the admin UI follow
  progress through `.updates/status.json` (new `GET /api/updates/status`). A file
  lock rejects a second concurrent update with `409`, a run whose worker has
  died self-heals instead of wedging the UI, the admin page re-attaches to a running
  update after a reload, and its `fetch`es carry timeouts. Dependency install
  now uses `pnpm --frozen-lockfile` (matching the workspace) instead of
  `npm install` at the repo root, falling back to npm only when pnpm is not on
  `PATH`. The one transitional upgrade to this build runs the pipeline in the
  foreground (still writing status) when the worker cannot be bootstrapped from
  the archive.

- Static export on a proxied host (Passenger, Plesk) no longer fails with
  _"The site at http://127.0.0.1:3000 is not installed yet — nothing to
  export."_ The crawl origin now resolves to `STATIC_EXPORT_CRAWL_URL` (new,
  editable on the Tools page) or, on production, `APP_URL` — the site's real
  domain — falling back to loopback only in development or when neither is set.
  The production bootstrap wrapper (`server.js`) answered `/api/healthz` without
  the `installed` flag the full app includes, so over the public URL the export
  read the site as uninstalled; the wrapper now mirrors the full app's healthz
  shape. As a belt-and-braces measure the readiness check no longer trusts a
  bare `/api/healthz`: an unclear health result is cross-checked against `/`,
  which only redirects to `/install` when the site genuinely is not set up, so
  an installed site behind any intercepting layer still exports. The exporter
  also retries once against `APP_URL`, and the failure message now names every
  origin it tried.
  ([#24](https://github.com/JustFlows/justflows-ce/issues/24))

## [0.1.8]

### Changed

- Database migrations no longer ship a separate `.mariadb.sql` file. The runner
  resolves MariaDB to `NNNN_name.mariadb.sql`, then the MySQL file, then the bare
  `.sql` (`migrationFileCandidates` in `run-migrations.ts`) — the DDL for the two
  has been byte-for-byte identical in every tracked migration. The redundant
  `0013`–`0016` `.mariadb.sql` files are removed (MariaDB now reads the identical
  `.mysql.sql`); `0012_baseline` keeps its three-file set. Existing installs are
  unaffected: those migrations are already recorded in `_migrations` and never
  re-read, and a fresh MariaDB install applies the same statements as before. A
  future migration adds a MariaDB-specific file only if the DDL must diverge.

- Per-theme customization documents (Customizer mods, homepage design, blog
  design, plus their draft copies) move out of `site_settings` into a dedicated
  `theme_designs` table — one row per (site, theme, kind) with a `doc` /
  `draft_doc` pair, the same shape as `template_parts`. `site_settings` is for
  site-level preferences, not theme/plugin configuration (plugins already use
  `plugin_data`). Migration `0015_theme_designs` adds the table; a one-time
  application backfill on boot (`theme-designs-migrate.ts`) copies the legacy
  `theme_mods.* / theme_home.* / theme_blog.*` (and `*_draft.*`) rows over and
  deletes them, draft-only customizations included. No API or UI change.

### Added

- Themes gain a WordPress-style **template hierarchy**. A theme ships one JSON
  block document per slot under `templates/` (`index`, `front-page`, `single`,
  `single-<type>`, `page`, `page-<slug>`, `singular`, `archive`, `404`, …) and
  shared chrome under `parts/`; the renderer resolves a request to an ordered
  candidate list (`template-hierarchy.ts`) and uses the first that exists, so a
  theme now owns page structure without touching the core EJS. New context
  blocks — `core.post-title`, `core.post-content`, `core.post-meta`,
  `core.post-excerpt`, `core.featured-image`, `core.template-part` — render the
  current request's content inside a template. Theme builder → **Templates**
  edits any template visually; edits are stored per-site in the new
  `theme_templates` table (migration `0023_templates`, draft/publish/reset like
  `template_parts`) and a per-slug override still yields to a more specific theme
  file. The bundled Default theme ships `index` / `front-page` / `single` /
  `page`. `demo/home.json`, `demo/blog.json`, and `demo/footer.json` stay as
  back-compat fallbacks for the `front-page` / `home` / `footer` slots. New CLI:
  `justflows theme templates` and `justflows theme scaffold <slug>`; new SDK
  exports: `TEMPLATE_SLOTS`, `TemplateDocSchema`, `ThemeTemplatesManifestSchema`.

- Admin → Emails adds a versioned system-email design and template editor with
  global branding, typed variables, locale variants, draft/publish workflow,
  desktop/mobile/plain-text previews, sanitized test sending, safe built-in
  render fallbacks, and core account, password, two-factor, security, and
  administrative templates. Published template/version identity follows each
  delivery into the existing privacy-masked mail diagnostics, while security
  templates remain mandatory. Access is gated by a dedicated
  `email-templates:read` / `email-templates:manage` capability pair, separate
  from `mail:read` / `mail:manage`, so administrators can grant template editing
  per user or per custom role without exposing the mail delivery log.
  ([#63](https://github.com/JustFlows/justflows-ce/issues/63))

- Admin → Content → Trash adds recoverable, site-scoped deletion for every
  built-in and custom content type, media, comments, and menus. Restore keeps
  revisions and relationships intact and reports slug collisions explicitly;
  configurable per-site retention drives a daily purge job, while manual purge
  and empty-trash actions are administrator-only. Referenced media requires a
  confirmation before permanent deletion, and trash, restore, and purge actions
  are audited. ([#108](https://github.com/JustFlows/justflows-ce/issues/108))

- Admin → Settings → Outgoing mail adds separate From, Reply-To, and envelope
  sender identities, provider transport registration, full test-transport
  responses, privacy-masked delivery/dead-letter logs, manual retry,
  per-type suppression, delivery limits, and SPF/DKIM/DMARC guidance. Transport
  secrets and retry payloads remain encrypted at rest; `mail:read` and
  `mail:manage` capabilities control operational access. ([#104](https://github.com/JustFlows/justflows-ce/issues/104))

- Admin → Users now supports site-local custom roles with a capability editor,
  safe built-in defaults, assignment guards, audit events, SDK hooks, and
  capability-first enforcement across the user and content APIs.
  ([#22](https://github.com/JustFlows/justflows-ce/issues/22))

- Per-user capability grants and explicit denies can be layered on a role,
  with server-enforced content-type, locale, site, and ownership scopes plus a
  human-readable effective-access preview. Policy changes revoke existing
  cookies and cannot be applied to the acting administrator's own account.
  ([#53](https://github.com/JustFlows/justflows-ce/issues/53))

- Account Security lists database-backed device sessions, marks the current
  device, revokes one session or all other sessions, and makes ordinary logout
  end only the current device. This ships the session-control slice of the
  larger identity roadmap; OIDC/OAuth, SAML, and administrator MFA policy still
  remain before that roadmap item is complete.
  ([#54](https://github.com/JustFlows/justflows-ce/issues/54))

- **SDK:** access-policy contracts (`AccessPolicy`, `AccessScope`, effective
  capability/scope helpers), access-change hooks, resolved capability and
  scope fields on authenticated plugin HTTP sessions, and a runtime capability
  registry (`ctx.capabilities.register()`). Commerce and other extension-owned
  capabilities are no longer hard-coded in core; only active plugins contribute
  their domains to the role editor and authorization policy.
  ([#53](https://github.com/JustFlows/justflows-ce/issues/53))

- First-party **Cookie Consent** plugin (`plugins/consent`): a categorized
  consent banner and preference center (necessary, preferences, analytics,
  marketing) with accept-all / reject-all parity, granular toggles, a keyboard-
  and screen-reader-accessible modal that respects `prefers-reduced-motion`, and
  a re-open trigger. Every visitor-facing string is stored per site language and
  the runtime picks the visitor's locale from `<html lang>`; translating the
  banner does not invalidate stored consent. Admin → Extensions → Cookie Consent
  also carries a full **design panel** — layout (bar / floating box / blocking
  modal), placement (top, bottom, any corner), theme-inherited or explicit
  colours (validated, applied as CSS custom properties), and panel/button radius
  and width — with a live preview. It exposes a first-party
  `window.justflowsConsent` API that the custom-code injector, Analytics, and
  other plugins can query before loading anything non-essential; gates tagged
  `<script type="text/plain" data-jf-consent="…">` snippets and off-site oEmbeds
  behind their category with a per-embed unlock; and stores versioned consent
  records (policy hash, timestamp, choices, locale, coarse device) that are
  exportable as CSV and erasable per record — or turns record logging off
  entirely so no `plugin_data` rows are written and no beacon is sent. Best-effort EU-only display uses the
  visitor's timezone — no IP lookup, no third-party dependency, all logic and
  storage first-party. A new synchronous `analytics.head` filter lets the plugin
  defer the Analytics plugin's Google Tag until analytics consent is granted,
  without blocking first paint.
  ([#113](https://github.com/JustFlows/justflows-ce/issues/113))

- **SDK:** a site cookie registry. Extensions declare every non-essential cookie
  they set through `ctx.cookies.declare({ name, category, purpose, … })` — one
  of `necessary` / `preferences` / `analytics` / `marketing` — and read the full
  resolved registry (host cookies plus every active plugin's) with
  `ctx.cookies.list()`. Operators re-classify any cookie by name in
  Admin → Extensions → Cookie Consent, stored site-wide
  (`GET`/`PUT /api/cookies`). The Cookie Consent plugin uses it to disclose
  cookies per category in the preference center and to expire a category's
  cookies the moment it is withdrawn; `window.justflowsConsent.allowed(name)`
  resolves a single cookie against it.
  ([#113](https://github.com/JustFlows/justflows-ce/issues/113))

- Admin → System → Diagnostics adds administrator-only runtime, database,
  migration, cache, plugin and typed-hook inspection; correlation IDs on every
  HTTP response; bounded sanitized error retention; a persistent production
  debug-mode warning; and explicitly confirmed, size-limited support bundles
  containing exactly the redacted information previewed in the dashboard.
  ([#57](https://github.com/JustFlows/justflows-ce/issues/57))

- **SDK:** Published compatibility and deprecation policy for plugins, themes,
  and CSS providers; their shared `engines.justflows` manifest range is enforced
  by the installer before a package leaves staging; plugins additionally receive
  explicit Justflows, SDK package, and SDK API versions through `ctx.runtime`;
  and CI snapshots the public SDK export surface so an export cannot disappear
  without review and the required deprecation cycle. Existing top-level
  `justflows` package ranges remain supported as a deprecated compatibility
  alias.
  ([#20](https://github.com/JustFlows/justflows-ce/issues/20))

- Self-service password reset. A "Forgot password?" link on the sign-in and
  registration screens emails a single-use, time-limited link
  (`JF_PASSWORD_RESET_TTL_MINUTES`, default 60) that lets an administrator or a
  user set a new password without shell access or a database edit. Tokens are
  stored only as SHA-256 hashes, bound to one account, and invalidated on use,
  on any password change, and on expiry; the request response is identical
  whether or not the address exists, and both the request and the redemption are
  rate limited per address and per IP. A completed reset revokes every session
  but establishes none, so a second factor (`#54`) still applies at the next
  sign-in. Administrators can disable the flow or restrict it to chosen roles
  under Admin → Settings, and every request, completion and failure is written
  to the audit log. When outgoing mail is not configured, the
  `justflows user reset-password --email you@example.com` CLI command is the
  documented fallback; with `NODE_ENV=development` the reset link is also printed
  to the server console. New `password_resets` table (migration
  `0017_password_resets`).
  ([#93](https://github.com/JustFlows/justflows-ce/issues/93))

- Admin Home shows a dismissible "Welcome to JustFlows" discovery panel to
  administrators: curated cards linking to the documentation, Marketplace and
  roadmap on `justflows.com`, the JustFlows Discord, and the in-app Updates page.
  The cards are static and bundled — no remote feed, no injected markup or
  scripts, no tracking — so Admin Home renders and works identically with no
  network. Each administrator can minimize or
  dismiss the panel and bring it back; the choice is stored per user (new
  `user_preferences` table, migration `0016_user_preferences`, and
  `GET` / `PUT /api/preferences`) and mirrored to `localStorage` for an instant,
  offline-safe first paint. ([#52](https://github.com/JustFlows/justflows-ce/issues/52))

- Admin → Security → Admin URL can move the administration entry path away
  from `/admin`, with reserved-path validation, a reachability check and
  automatic rollback, configurable 404/redirect behavior for the old path,
  and a `JF_ADMIN_PATH_RECOVERY` environment override for proxy/cache recovery.
  Sign-in and registration now follow the configured path: `POST /api/auth/login`
  and `/register` return a `redirectTo`, so the pre-session `/login` page no
  longer sends an authenticated non-subscriber to a stale `/admin` (which, with
  the default "not found" behavior for the old path, was a 404).
  ([#51](https://github.com/JustFlows/justflows-ce/issues/51))

- Each form built under Extensions → Forms has its own "Require a CAPTCHA on this
  form" switch in the builder. When on, the form reuses the provider and keys
  already configured under Settings → Discussion (Turnstile, hCaptcha, reCAPTCHA
  v2, or reCAPTCHA v3) — no second key to enter. The widget renders in that form,
  `/justflows-forms/submit` verifies the token server-side (reCAPTCHA v3 checks a
  form-specific action and the score threshold) before storing or emailing the
  submission, and the honeypot still runs first. The provider/verify/widget code
  is now shared between comments and forms (`apps/server/src/lib/captcha.ts`);
  the public CSP already widens whenever a provider is selected, so it covers
  both.

- The `core.color-scheme` block gains design variants beyond buttons and icons:
  a two/three-button segmented control, a single sun/moon toggle, a switch
  control, a compact dropdown, plain text labels, and icon buttons with
  tooltips — selectable per block in the page builder with a live preview and an
  "Animate the icon change" option that honours `prefers-reduced-motion`. Every
  variant reuses the existing preference engine in `/js/site-chrome.js`
  (pre-paint apply, explicit choice persisted, live OS tracking while on
  System/Auto, CSP-safe) rather than duplicating theme-state logic. The single
  toggle carries `data-jf-theme="toggle"` and the dropdown a
  `data-jf-color-scheme-select` `<select>`; both are driven by the same
  delegated listeners. Focus is now always visible on the controls.
  ([#60](https://github.com/JustFlows/justflows-ce/issues/60))

- `core.color-scheme` is also customizable per block: `size` (`sm`/`md`/`lg`),
  `radius` (`pill`/`rounded`/`square`), and overridable icons and labels
  (`lightIcon` / `darkIcon` / `autoIcon`, `lightLabel` / `darkLabel` /
  `autoLabel` — blank keeps the defaults, author values are HTML-escaped). The
  default theme now styles the widget entirely through `--jf-color-scheme-*`
  custom properties (resting / hover / active / focus colors, border, radius,
  spacing, font size) with theme-token fallbacks, so a theme or the Theme
  Customizer can restyle it without overriding rules. `--jf-color-scheme-hover-bg`
  / `-hover-fg` default to the resting colours (hover shows only the border
  highlight) until set. The builder surfaces the five colour hooks in the
  block's Theme-styling → All theme variables list, so an author can recolour
  the selected/hover state of one instance without writing CSS.
  ([#60](https://github.com/JustFlows/justflows-ce/issues/60))

## [0.1.7]

### Added

- Admin → Themes now loads every published theme from the hosted marketplace,
  shows installed, paid, and coming-soon states, installs community themes
  through the existing signed package flow, and can delete inactive installed
  themes while protecting the active and bundled themes. ([#13](https://github.com/JustFlows/justflows-ce/issues/13))

- Google reCAPTCHA v2 and v3 are now available alongside Cloudflare Turnstile
  and hCaptcha under Settings → Discussion. Public comment forms load the
  selected checkbox or score-based integration and verify its single-use
  response server-side before accepting a submission; v3 also enforces the
  expected action and configurable minimum score.
  ([#49](https://github.com/JustFlows/justflows-ce/issues/49))

- Header builder in the theme customizer (Theme builder → Header): a library of
  named headers, one marked the site default and shown on every page. Each page
  picks its header from a dropdown in the page builder — the site default, a
  named header, or _None_ — instead of editing header chrome inline; the choice
  persists immediately via `PUT /api/content/:id/header-ref`, independent of the
  page's Save. Every header carries a base config plus sparse per-language
  overrides (exact locale merged over the base). Draft/publish mirrors the
  footer.

- New `template_parts` table (migration `0012`) — site-wide chrome documents
  (header library, footer blocks) are design artifacts and now have their own
  table instead of JSON rows in `site_settings`. A one-time boot backfill moves
  existing `template_part.*` / `template_part_draft.*` settings across.

- Plugin/theme header designs via hooks: `header.templates` (contribute named
  headers that appear in the per-page picker, `build()`-rendered at request
  time), `header.resolve` (own a page's header per request), `header.config`
  (adjust the resolved header before render). New SDK types `HeaderConfig`,
  `HeaderTemplate`, `HeaderBuildContext`, `HeaderResolveContext`. See
  `docs/HOOKS.md`.

- Built-in header and language-switcher blocks now offer full locale, short
  locale, flags, flag and locale, or flag and country-name styles. Each style
  uses an accessible dropdown; builder previews match the mobile-first,
  responsive public output.
  ([#59](https://github.com/JustFlows/justflows-ce/issues/59))

- Public comments, end to end: a `Comments` block (drop it on a post) renders
  the approved, threaded discussion and an accessible submission form.
  Visitors submit at `POST /justflows-comments/submit` — same-origin checked,
  IP rate limited, honeypot and optional Cloudflare Turnstile / hCaptcha /
  Google reCAPTCHA v2 / v3
  guarded, bodies reduced to a small safe formatting whitelist. New comments
  hold for moderation by default and the admin is emailed; commenters can opt
  into reply notifications and unsubscribe in one click
  (`/justflows-comments/unsubscribe`). Approved comments render without ever
  exposing commenter email addresses or IPs.
  ([#50](https://github.com/JustFlows/justflows-ce/issues/50))

- Settings → Discussion controls the site comment policy (on/off, hold for
  moderation, moderator email, author links, auto-close after N days, page
  size, length and reply-depth limits, CAPTCHA provider and keys); a per-post
  Discussion control overrides it either way. Admin → Comments gains
  pagination, inline reply and edit, and permanent delete from the trash.
  ([#50](https://github.com/JustFlows/justflows-ce/issues/50))

- New `comments.render` filter hook: a plugin receives the rendered
  `justflows.comments.thread` markup plus the threaded `PublicComment[]` and
  form/policy state (`CommentsBlockRenderContext`) and can restyle or fully
  replace the HTML. The submission endpoint, `comments` table, and moderation
  API are unchanged. New SDK types `CommentsBlockRenderContext` and
  `PublicComment`. Comment timestamps are also normalised across database
  drivers before rendering (Postgres returns `Date`, MySQL a string).
  ([#50](https://github.com/JustFlows/justflows-ce/issues/50))

- Every theme folder under `themes/` is registered in the `themes` table
  automatically on the admin themes/customizer load (previously only
  `justflows.default` was seeded), so a bundled or dropped-in theme is
  selectable without a `.jfpkg` upload. `syncBundledThemes` also refreshes an
  existing row's `name` / `version` / `manifest` from the folder while leaving
  its `status`, `activated_at`, and `css_variables` as the admin left them.

- Themes can ship default site chrome resolved live at render, the same way
  `demo/home.json` works: `demo/footer.json` (block document — Theme builder →
  Footer seeds its canvas from it, `GET /api/template-parts/footer` returns
  `fromThemeDefault`) and `demo/header.json` (sparse `PageHeaderConfig` merged
  over `DEFAULT_PAGE_HEADER`, used when the header library has no default entry).
  Nothing is written to the database on activation; an admin edit always wins.

- `patterns/product.json` and `patterns/post.json` double as the starting canvas
  for a new `product` / `post` content row whose editor opens empty
  (`defaultBlocksForContentType`), matched by an explicit type allowlist.

- Theme-contributed Customizer controls: a `customize` block in
  `justflows-theme.json` adds sections/controls (`color` / `range` / `select` /
  `font`, keyed by `--custom-property`) that flow to `:root` through the
  existing schema-driven mods pipeline — `schemaWithThemeControls` merges them
  onto `THEME_CUSTOMIZE_SCHEMA`, and `mergeMods` / `defaultModsFromSchema` /
  `modsToCssVariables` are now generic over section keys.

- Per-block styling without CSS. `style` (the Layout panel) gains `background`,
  `textColor`, `accent` (validated colours; `transparent` / `none` clear a
  background), `opacity` (0–100%), and `vars` — per-instance overrides of theme
  CSS custom properties written onto the block's own root element. A
  `blockControls` map in the theme manifest promotes chosen theme variables to
  first-class inspector fields per block type (dropdown / slider / colour), with
  an "All theme variables" section covering the rest. `GET
/api/themes/style-tokens` serves the list (name, current value, range bounds,
  select presets) and drives the per-block **Custom CSS** panel's variable
  reference.

- The page builder links the active theme's stylesheet into the canvas
  (`GET /theme.css?scope=<selector>` → `scopeThemeCss` confines every selector
  to one wrapper class, `:root` / `html` / `body` become the wrapper,
  `@keyframes` stay global), and block previews emit the real `jf-*` markup, so
  the canvas renders with actual theme styling.

### Changed

- Admin update discovery now follows full Semantic Versioning precedence,
  including prerelease-to-stable updates such as `0.1.7-dev` or `0.1.7-rc` to
  `0.1.7`. ([#87](https://github.com/JustFlows/justflows-ce/issues/87))

- Database migrations `0001` through `0012` are consolidated into one
  `0012_baseline` file per supported dialect, reducing the shipped migration
  footprint from 36 files to 3. Fresh installs and existing sites run the same
  ordered schema changes, completed baselines are recorded in `_migrations`,
  and subsequent schema changes continue at migration `0013`.

- The page builder no longer renders always-on header chrome; each page instead
  references a header from the new library. Existing per-page headers
  (`fields.jfHeader`) are converted to library entries once, on first boot, and
  the page is pointed at the matching entry. Posts and error pages now render
  the site-default header rather than a hardcoded default.

- The content edit screen (`/admin/content/:id`) is settings-only for every
  content type — the inline page-builder canvas is gone, replaced by an **Open
  page builder** button. Its panels (SEO, Discussion, Revisions, Advanced) moved
  from one long right-rail scroll into a left sub-nav, leaving only Publish in
  the rail.

### Fixed

- `core.html` blocks now wrap their content in a single `<div class="jf-html">`.
  Custom HTML with several top-level nodes previously had its block class,
  scoped CSS, and style overrides applied only to the first element.

### Removed

- "Saved headers" (`/api/header-presets`) — replaced by the header library
  (`/api/headers`). Old `header_presets` settings rows are left in place but
  unused.

## [0.1.6]

### Added

- Plugin registry listings declare `registry` on `justflows.json`:
  `commercialMarketplace` (internal commercial catalogue), `listed` (publisher
  visibility after internal approval), `free`, `comingSoon` (visible but not
  installable), and when paid `price.amount` / `price.currency`. Admin →
  Marketplace hides unlisted rows, shows a Coming soon badge instead of
  Install, and still sends paid listings to Justflows checkout. Explicit
  `registry` flags take precedence over legacy catalogue fields, so a free
  listing never inherits a stale paid price or commercial action.

- Plugin settings, secrets, and schema metadata are stored in `plugin_data`.
  `site_settings` is only for site options. Activation is `plugins.status`.
  Shop writes store identity to `shop_stores` and treats catalog products as
  Content of type `product`, with `shop_products.content_id` for commerce
  fields (SKU, price, stock). Creating or editing a product shows those
  commerce fields and variations; `content.created` for type `product` inserts
  `shop_products`, and saving writes `shop_products`,
  `shop_product_variations`, and `shop_inventory`. Commerce rows are keyed by
  the content translation group, so SKU, prices, and stock stay in sync across
  locales while title, excerpt, and blocks stay per translation. The product
  page layout uses tags (`{{price}}`, `{{sku}}`, `{{title}}`, and others) that
  Shop fills from catalog and content fields on `content.blocks` and
  `content.render`. Shop registers storefront blocks (gallery layouts with an optional lightbox, buy box,
  breadcrumbs, accordion, policies, reviews, related products, product list
  (inline price, CTA, swatches, tall images, overlay, simple, favorites, border
  grid, supporting text, hover CTA, and detail cards), detail shots)
  used by the Default theme **Product detail** pattern and the extra **Product
  mosaic**, **Product story**, **Product list**, and **Ecommerce storefront**
  (image tiles and feature sections) layouts. New products
  also get that Product detail page-builder layout (gallery, price, variations,
  specs). `ctx.databases.upsert` /
  `findOne` / `find` / `delete` write plugin tables; leftover `plugin.{id}:…`
  rows in `site_settings` are still read as a fallback and removed on the next
  save.

- New `theme.css` filter hook: an activated plugin can append CSS to the site
  stylesheet served at `/theme.css`, after the theme's own styles and the
  Customizer tokens but before the site owner's Additional CSS. It runs once
  per stylesheet build (not per page) so handlers may be async, and the plugin
  runtime already busts the `theme` cache on activate/deactivate, so the CSS
  appears and disappears with the plugin. The storefront component styles
  (`.jf-product-*`) moved out of the Default theme's `global.css` into the
  registry plugin's
  [`src/styles/shop.css`](https://github.com/JustFlows/plugin-registry-service/blob/main/plugins/ecommerce/src/styles/shop.css),
  which Shop registers on this hook and minifies once at build time to
  `dist/styles/shop.css`; the theme is now
  shop-agnostic. Shared rules stay in the theme — the gallery lightbox (also
  used by the core gallery block), the screen-reader utility, and the Ecommerce
  storefront pattern chrome.
  ([#28](https://github.com/JustFlows/justflows-ce/issues/28))

- Activating Shop creates the Product and Shop content types and the required
  storefront pages (Shop, Product detail, Product category, Cart, Checkout, Order
  confirmation, Customer account, Order tracking) when they are missing.
  Activating Shop also corrects the misspelled Page slug `prodcut-detail-page`.
  Plugins get `ctx.content.ensureType` and `ctx.content.ensurePage`
  (`content:create`; publishing also needs `content:publish`). Uninstall can
  call `ctx.content.deleteType` (`content:delete`) to remove those types and
  every entry. `ensurePage` updates title and excerpt when the slug already
  exists.

- Plugins can declare `setupPath` and serve a first-run step guide from
  `GET`/`POST /ext/{id}/setup`. Activating such a plugin opens that admin
  page. Encrypted `ctx.secrets` and `ctx.databases` probes support a shared
  or separate database without returning passwords. Plugins can create their
  own prefixed tables with `ctx.databases.ensureSchema()`. Shop uses this to
  collect commerce topology and store identity (all optional), then create
  `shop_*` tables on the chosen database. Topology is not a later toggle.
  After setup, `/admin/shop` is the Shop overview. Store identity and selling
  options live only on Admin → Plugins → Shop → Settings
  (`/admin/plugins/justflows.shop/settings`) and are stored on `shop_stores`.
  Every plugin implements a `deleteData` hook that the host calls on uninstall.
  Plugins may drop data silently or honour a `deleteDataOnUninstall` setting
  (Shop defaults to deleting `shop_*` tables) and a
  `deleteContentOnUninstall` setting (Shop defaults to deleting Shop and
  Product pages and posts). Shop declares `contentTypes: ["product", "shop"]`
  so the host removes those CMS types even if the plugin hook does not.
  `ctx.content.deleteType` requires `content:delete`.

- Plugins can add admin sidebar pages through the `admin.menu` filter
  (`admin:extend` required). The handler is registered in `activate()` and
  removed on deactivate. `GET /api/plugins/admin-menu` applies the filter and
  re-validates every item. Admin paths on that menu that have no dedicated SPA
  page open a generic plugin host screen instead of bouncing to the dashboard.
  A `commerce` sidebar domain exists for shop-style plugins and stays hidden
  until one of those plugins is active. After Shop finishes first-run setup it
  contributes the commerce top tabs (catalog, orders, checkout, and the other
  core merchant pages) on the generic plugin host — nested paths skip the
  setup wizard. A menu item may set `contentType` so the host lists those CMS
  entries; Shop → Products shows every Content row of type `product`.

- Admin → Menus can add any CMS content type (pages, posts, products, shop
  pages, and custom types), not only pages and posts. Saving still stores
  the content type slug; public menus resolve those links like pages.

- Admin → Updates now discovers new releases. It asks the Justflows API
  (`GET /v1/core/latest`, backed by the `JustFlows/justflows-ce` GitHub
  releases) for the latest stable version and, when it is newer than the
  running one, shows an **Update to vX.Y.Z** button that downloads the release
  `justflows.zip`, verifies it against the published `justflows.zip.sha256`,
  and installs it through the same pipeline as a manual upload. A major-version
  jump is labelled and still installs, but only on explicit confirmation. The
  gateway host (`https://api.justflows.com`) is fixed in the code and cannot be
  overridden by an environment variable, so a compromised environment cannot
  repoint core-update downloads.
  ([#87](https://github.com/JustFlows/justflows-ce/issues/87))
- Admin → Updates: **Automatic updates** toggle. When on, a daily job installs
  newer releases that keep the same major version (`0.x` → `0.y`); it never
  crosses a major boundary, since that can carry breaking changes. Every
  attempt, skip, and result is written to the audit log. The server-wide
  `JUSTFLOWS_DISABLE_AUTO_UPDATE` env var overrides the toggle.

### Fixed

- Public product pages replace `{{price}}`, `{{sku}}`, `{{title}}`, and the
  other product tags with catalog and content values. The host starts the
  plugin runtime before those filters, fills tags on the block tree before
  HTML render, then fills any tags still in the HTML.

- Admin → Plugins → Settings no longer goes blank after Save. Saving now
  returns the same schema and values as loading, and those hooks run on the
  plugin runtime instead of a separate empty registry. Reopening the page
  after a save keeps the form.

## [0.1.5] — 2026-08-27

### Added

- The install wizard lets you choose the default public-site language (installed
  as the default language) and optionally emails the full site details and
  admin credentials to the address you enter.

- Working revisions for every content type: saving a published item writes a
  draft without changing the live snapshot; visitors keep seeing the published
  version until an explicit publish copies the working revision across
  atomically. The editor lists the last five published versions and can restore
  one as a draft. Preview, compare, discard, and list status
  (“Published — draft changes”) follow that model.
  ([#65](https://github.com/JustFlows/justflows-ce/issues/65))

- Admin → Users: dedicated Edit User page (`/admin/users/:id`) — update
  display name and role, reset the account's password, and remove the user,
  giving an administrator full CRUD over accounts from one screen.
  ([#56](https://github.com/JustFlows/justflows-ce/issues/56))
- `GET /api/users/:id` and `GET /api/auth/me` (whoami) — session-scoped
  identity backing the page above and the role-aware admin UI below.
  ([#56](https://github.com/JustFlows/justflows-ce/issues/56))

### Changed

- A fresh install starts with object cache, cache revalidation, browser cache,
  and GZIP off, the site unpublished (`site_public` false), and search engines
  discouraged from indexing. Disabling object cache deletes every file in
  `.cache`.

- Site languages are any BCP 47 tag the site enables (`nl-NL`, `en-US`,
  `zh-Hant-TW`). The seeded default is `en-US`. Public URLs use the stored
  tag as-is. There is no built-in language list and no rewriting of `nl`
  to `nl-NL`. Existing `en` language and content rows are remapped to
  `en-US` on update. Admin → Languages accepts a free-form code; names
  come from the runtime.
  ([#78](https://github.com/JustFlows/justflows-ce/issues/78))

### Fixed

- Fresh install on MySQL/MariaDB dropped the default site settings (`key` is
  reserved), so Admin showed the site as live and search engines as allowed.
  Those rows now persist, so a new site stays unpublished with indexing
  discouraged.

- Fresh installs wrote `CACHE_ENABLED=0` but the running process kept serving
  page-cache hits: the cache singleton was created on the first request before
  `.env` existed (default on) and was never rebuilt. It now follows the env
  flag immediately, deletes leftover `.cache` files whenever cache is off, and
  public pages send `X-Jf-Page-Cache: BYPASS` when cache is off.

- Public navigation keeps the selected language: menu links no longer drop
  back to the default locale, and a missing translation page falls back to
  the default-language content instead of a 404.
  ([#78](https://github.com/JustFlows/justflows-ce/issues/78))
- Admin → Languages had no Remove control even though
  `DELETE /api/languages/:id` already existed. Non-default languages can
  now be deleted; the default language still cannot.
  ([#78](https://github.com/JustFlows/justflows-ce/issues/78))
- Admin → Menus listed every translation of a page or post when adding
  items, so Home appeared twice. The picker now shows only the default
  language; public menus still follow the visitor locale.
  ([#78](https://github.com/JustFlows/justflows-ce/issues/78))
- Admin → Content listed every translation as its own row. The list now
  shows only the default language; translations stay on the item editor.
  ([#78](https://github.com/JustFlows/justflows-ce/issues/78))
- Saving, autosaving, publishing, or discarding a draft no longer deletes the
  only revision row. Each distinct snapshot is kept as history (last 5) so
  authors can restore it. ([#65](https://github.com/JustFlows/justflows-ce/issues/65))
- Revision rows were never stored on MariaDB: `source` is a reserved word, so
  INSERTs into `revisions` failed, and draft saves plus the first publish never
  wrote a restore point. Those writes now quote the column and record up to
  five historical versions. ([#65](https://github.com/JustFlows/justflows-ce/issues/65))
- Core zip updates on MySQL/MariaDB no longer fail migration `0010` with
  errno 121 (`Can't create table … revisions`) when adding working-revision
  columns. The dialect files stay additive (no new foreign key or stored
  generated unique slots on a table that already has InnoDB constraints).
  ([#65](https://github.com/JustFlows/justflows-ce/issues/65))
- Admin → Users **Remove** was a dead button — its `onClick` was missing. It
  now calls `DELETE` with a confirm prompt and removes the row on success.
  ([#56](https://github.com/JustFlows/justflows-ce/issues/56))
- `PATCH /api/users/:id` and `DELETE /api/users/:id` guarded against deleting
  yourself but not against demoting or deleting the last remaining
  administrator. Both now refuse when the change would leave the site with
  zero administrators. ([#56](https://github.com/JustFlows/justflows-ce/issues/56))
- A subscriber — a role with no admin capability at all — could still sign
  into `/admin` and land on a dashboard with nothing it could actually do.
  Login and the server's own `/admin` gate now send a subscriber to the site
  instead of the admin app. ([#56](https://github.com/JustFlows/justflows-ce/issues/56))
- An editor, author, or contributor could open admin pages and click controls
  whose backing API call was more restricted than the page itself — Content
  Types, Plugins (and plugin settings), Themes, Design, Menus, Settings,
  Languages, Forms, the content editor's set-as-home/blog-page toggle, and
  the page builder's reusable-block and header-preset library — surfacing a
  raw "no access" error instead of the control simply not being there. Each
  is now hidden (or, for Settings, the whole form is read-only) for a role
  that cannot use it, matching its actual `requireRole` on the server. This
  is a UX fix, not a security one: every route involved was already
  independently enforced server-side.
  ([#56](https://github.com/JustFlows/justflows-ce/issues/56))

## [0.1.4] — 2026-08-26

### Added — server-side rendering

- The authenticated Vite/React admin now renders every route on the Express
  server and hydrates in the browser. Shared shell data and each route's initial
  reads are embedded as escaped, request-scoped state, eliminating duplicate
  startup Fetch/XHR requests while preserving API calls for later interactions.
- Production builds now emit separate `admin-ui/dist/client` and
  `admin-ui/dist/server` artifacts. Docker images, shared-hosting ZIPs,
  first-run readiness checks, and core updates require and ship both, so site
  owners never need to run a frontend build.
- Admin documents and pre-session pages explicitly send
  `X-Robots-Tag: noindex, nofollow, noarchive`. The public website remains independently
  server-rendered with its existing SEO metadata, canonical URLs, language
  alternates, sitemap, robots policy, and structured data.

Findings from a full source audit. Nothing here changes content, themes or the
public site; all of it is authentication, packaging and transport.

### Fixed — critical

- **Package installer path traversal.** `version` in a `.jfpkg` manifest was
  validated by a regex anchored only at the start, so `1.0.0/../../..` passed and
  the install path escaped `packages-installed` — into an `fs.rm()` and an
  `fs.rename()`. Reachable from plugin, theme, CSS-provider and marketplace
  installs, and it ran _before_ the signature check, so a package Justflows
  correctly refused could still overwrite files. The pattern is now anchored at
  both ends and the destination is confined independently of it.

### Fixed — high

- Package verification runs while the package is still staged, so a refused
  upload no longer stays on disk in its final install location.
- `POST /api/bootstrap` required no authentication: its origin check passed any
  request without an `Origin` header, so plain `curl` could spawn the installer.
  It now takes the setup key, with loopback exempt, and is rate limited.
- `GET /api/bootstrap/status` served up to 64 KB of the npm install log to
  anonymous callers and never checked install state. It now returns only the
  installed flag once set up, and releases the log only to a caller holding the
  setup key. The log is deleted when the install completes.
- Pages served by root `server.js` — `/login`, `/install`, `/`, `/assets/*` —
  carried no security headers at all, because they never reach Express. Under
  Passenger that was every pre-sign-in page, and the login form was framable.
- Content-Security-Policy applied only to the public site. The admin, whose
  session can install extensions and replace the core, ran with no policy. It
  now has its own strict, enforcing policy, graded by the Security screen.

### Added

- Password change (Admin → Security → Your account) and administrator-initiated
  password reset. Neither existed; a compromised credential could not be rotated
  from inside the product. Both revoke every existing session.
- Two-factor authentication (TOTP, RFC 6238) with single-use recovery codes.
  Secrets and codes are encrypted at rest.

### Added — compliance and supply chain

- **Administrative audit log.** New `audit_log` table (migration 0008) and an
  Admin → Security → Audit log screen. Records sign-ins and failed sign-ins,
  password changes and resets, 2FA enrolment, account creation, role changes and
  deletions, plugin/theme/CSS-provider installs and activations, core updates,
  security-header changes, and public-API toggles. Nothing recorded any of this
  before, so a compromise could not be reconstructed. Writes never throw into
  the action they describe. Retention defaults to 365 days
  (`JF_AUDIT_RETENTION_DAYS`), because the log holds IP addresses.
- **Subject access and erasure.** `GET /api/users/:id/personal-data` returns
  everything held about an account; `POST /api/users/:id/erase` anonymises
  comments, deletes that person's form submissions, and strips address and user
  agent from their audit entries. Content is reassigned, not deleted — erasure
  is a right over personal data, not over a site's articles. Form-submission
  retention is available via `JF_SUBMISSION_RETENTION_DAYS`, off by default.
- **SBOM and checksums.** Each release now ships a CycloneDX 1.5 SBOM (inside
  the archive and beside it) and a `.sha256` file. A zip uploaded by FTP was
  previously the one artefact nobody could verify — which sat oddly next to the
  strict signature checking applied to plugins.
- **Secret scanning in CI.** `scripts/scan-secrets.mjs`, Node builtins only.

### Fixed — compliance and supply chain

- `security.txt` was not valid under RFC 9116: the REQUIRED `Expires` field was
  absent, `Canonical` was a bare path where a URI is required, and `Policy`
  named a different repository. Now built per request so `Expires` cannot go
  stale on a long-lived process.
- GitHub Actions were pinned to mutable tags; they are now commit SHAs with the
  release recorded in a trailing comment. Added a repository-wide least-
  privilege `permissions` block, and one per job.
- The container build ran `corepack prepare pnpm@latest`, overriding the pinned
  `packageManager` — so the image used whatever pnpm shipped that day rather
  than the version the lockfile was written by. The base image is now pinned by
  digest, and there is a `HEALTHCHECK`.
- Compose files gained `no-new-privileges`, `cap_drop: ALL`, a memory limit and
  a healthcheck. `read_only` is deliberately not set, and says why: the install
  wizard writes `.env` into the application root and extension installs write
  beside it, so a read-only root filesystem would break setup.
- The release zip excluded `.env.*`, which took `.env.example` and
  `.env.production.example` with it — while README and SECURITY.md both told
  readers to consult them. The exclusions are now explicit.
- Node version drift: `engines`, `.node-version` and Docker all said 22 while CI
  tested on 26. CI now uses 22, matching the floor the project claims and the
  runtime it ships.

### Fixed — medium

- CSRF tokens are bound to the session revocation counter, so they rotate on
  sign-out and password change instead of being fixed for the life of the site.
  A related bug is fixed: when the CSRF cookie was missing but a session was
  present, the re-issued cookie was random and could never validate.
- Plugin HTTP routes are CSRF-checked, no longer receive the `Cookie` header,
  cannot overwrite security or CORS response headers, and now receive the
  caller's session so a handler can authorise.
- The reference `nginx.conf` no longer drops the `Content-Disposition` the app
  attaches to PDF uploads, repeats security headers inside every `location`
  (nginx does not inherit them), marks them `always` so they survive error
  responses, and sends `X-XSS-Protection: 0` to match the app.
- Route handlers no longer serialise exceptions into responses; the four
  unauthenticated install-wizard messages are opaque and the detail is logged.
- Marketplace requests have timeouts, and downloads are size-capped while
  streaming rather than after buffering.
- CSS-provider npm dependencies must name a published version or range — URLs,
  git references and local paths were accepted and then executed.
- The site URL is validated identically by the install wizard and by settings.
- Minimum password length is 12 everywhere; `POST /api/users` allowed 8.

### Fixed — low

- Admin → Users no longer renders a hard-coded account list or leaves **Send
  invite** disconnected. It now loads the site's users from the database and
  provides an administrator-only invitation endpoint that creates the account,
  assigns the selected role, generates temporary credentials, sends them by
  email, and reports mail-delivery failures without hiding a successful insert.
- `GET /api/blocks` needed no session. It enumerates every registered block type
  including plugin-contributed ones — a precise inventory of installed
  extensions — and ran two database queries per call.
- Sign-in was not scoped to a site, so with more than one site row the account
  chosen depended on database row order.
- `safePath()` in root `server.js` compared with `startsWith(base)` and no
  separator, which also accepts a sibling directory sharing the prefix. It now
  matches the containment check the rest of the codebase uses, and resolves
  symlinks.
- The settings read was unscoped and capped at 100 rows with no `ORDER BY`, so a
  site with enough plugin settings could silently lose `active_theme` from the
  result and fall back to the default theme.
- CSRF rejections were emitted before the security-header middleware ran, so
  those 403s went out bare. Headers are now registered first.
- Uploads had a 100 MB per-file cap and no total, so any author could fill the
  volume. Both are now limits (`JF_MAX_UPLOAD_MB`, `JF_MAX_LIBRARY_MB`), and an
  oversized file answers 413 instead of 500.
- Rate limiting had a flat window, which lets an attacker run at exactly the
  limit indefinitely. Exhausting a window now lengthens the next one, up to 8x,
  and throttled responses carry `Retry-After`.

### Fixed — PostgreSQL compatibility

Found while scoping the settings query; all three would have thrown on postgres.

- Settings reads hardcoded MySQL backtick quoting for the reserved `key`
  column, which is a syntax error in PostgreSQL. Quoting is now driver-aware.
- `UPDATE sites … ORDER BY created_at LIMIT 1` is a MySQL extension; the row is
  now addressed by id.
- The settings-write fallback used `UUID()`, `NOW()` and `ON DUPLICATE KEY`.
  It was unreachable in practice and has been removed in favour of the existing
  driver-aware helper.

## [0.1.3] — 2026-08-25

### Added

- Any page can be the site home page. Theme customize now picks which page renders
  at `/` (or turns the current theme layout into a page). Until a page is chosen,
  the previous theme homepage layout still serves `/`.
- Every page can customize its header and navigation in the page builder: show or
  hide the header, choose a menu (or none), logo and title, layout, and stickiness.
  The theme Styles tab still sets the site-wide default header menu.
- **Saved headers.** Once a page's header is built the way you want, save it by
  name and apply it to any other page in one click — layout, widgets, and
  blocks included. Applying copies the configuration rather than linking it
  live, so the two pages stay independent afterward.
- Page-builder blocks can use entrance, hover, and press animations. The inspector
  exposes the full preset list; the canvas previews them with Motion. The public
  site plays the same effects with CSS and a small in-view script.
- Site chrome blocks in the page builder: light/dark toggle, language switcher,
  and login/register. Register only renders on the public site when Settings →
  Anyone can register is on. The same widgets can be enabled on a page header.
  Any block can also be dragged into the header itself.
- A **Colors (dark mode)** palette in the theme customizer. Dark mode is no longer
  whatever the theme hardcoded — every colour is editable from the admin and is
  applied both to an explicit choice and to visitors whose device asks for dark.
- An **Auto** option on the light/dark toggle, on the `core.color-scheme` block and
  on the page header. It clears the visitor's stored choice and follows the device.
- **Custom CSS per block** in the page builder, plus a CSS class field. `&` stands
  for the block; a selector without it is scoped as a descendant, so a block's CSS
  can never reach the rest of the page. Media queries and keyframes are supported;
  `@import` and `url(javascript:…)` are rejected on save and again on render.
- **Block JSON** editing in the inspector. Any block can be edited directly as
  JSON — type, version, props, and children — which is the only way to change a
  block's type in place or set a prop no inspector field exposes.
- **Spacing, size and alignment on every block.** Padding, margin, max width,
  min height, self-alignment, text alignment, corners and shadow, on any block
  type including a plugin's. Values are steps on the theme's spacing scale rather
  than raw lengths, so a page keeps its rhythm and the whole site tightens up on
  a phone when the scale does.
- **A real design-token system.** The Customizer gains Headings (font, weight,
  line height, letter spacing, H1–H3 sizes), Spacing (one number drives the whole
  scale), Corners, Shadows, and a wide-width control. It is now schema-driven:
  adding a control adds a token, with validation derived from the control's own
  type and bounds.
- **Reusable blocks.** Save any block to the library and link to it; editing the
  saved copy updates every page that uses it. Resolved on the server at render.
- **An editable site footer.** Theme builder → Footer edits the footer as blocks,
  with its own draft and publish. A site that never customises one keeps the
  built-in footer.
- **Undo and redo in the page builder**, with ⌘Z / ⇧⌘Z. Edits made in quick
  succession collapse into one step, and a text field keeps its own undo stack.
- **A grid layout block.** `core.grid` places blocks on a column grid instead of
  stacking them: drag a block to move it, drag either edge to resize, or type
  exact column/row numbers in the inspector. Placement lives on the child, so any
  block — including a plugin's — can be placed without a wrapper. Layouts stay
  responsive: nothing drops below half width on tablets, and everything goes full
  width on phones, in source order.
- **Page JSON** in the page builder. With no block selected the inspector shows
  the whole page — every block plus the page header — instead of an empty
  placeholder, and edits apply straight back. Block ids are preserved, so this
  edits the page in place rather than re-importing it.
- **A Contact page pattern** in the default theme, with a hero, contact
  details, and a form block wired to the site's default "Contact" form.
- Theme patterns can declare `requiresBlockTypes` in their JSON so the page
  builder's Patterns panel can tell the editor a pattern needs a plugin
  that isn't installed. The Contact pattern uses it for `justflows.forms.form`:
  if the Forms extension isn't active, its pattern card shows an inline
  notice with a link to Extensions instead of silently importing a block
  that won't render anything on the public site.
- **Three new Gallery layouts**: Carousel (a swipeable, scroll-snap slider),
  Slideshow (one image at a time, cross-fading), and List (full-width
  stacked rows). Grid and Masonry are unchanged. All three, like the
  existing layouts, are pure CSS on the public site — no client-side script.
  The inspector now hides the Columns field for layouts it doesn't apply to.
- **A first-class blog page.** Theme builder → Blog can select any page as the
  site's blog index or turn the active theme's default blog layout into a new
  published page. Content lists and page settings identify the selected page,
  and deleting it clears the setting automatically.
- **A Post List block** for building blog indexes on any page. It lists published
  posts newest first in a grid or list, can show featured images, dates, and
  excerpts, and supports either a per-block page size or the site's default.
  Numbered pagination lives below the page at `/page/2`, `/page/3`, and so on,
  including localized page URLs.
- Posts and other non-page content can now use the visual block builder. The
  library hides whole-page patterns and site-chrome widgets when editing a post,
  while pages retain the complete library and per-page header controls.
- **A Link List block** for footer columns, sitemaps, and resource lists, with an
  optional heading and reorderable links.
- Button, hero, call-to-action, and Link List URL controls can pick a published
  page or post by title while still accepting a typed internal or external URL.
  Image blocks now use the Media Library picker instead of requiring a URL.

### Fixed

- Visitors whose device asks for dark mode now get it. The public site defaulted
  to light and ignored `prefers-color-scheme` until the visitor clicked, and it
  now follows the device — live — until they choose for themselves.
- The Customizer's heading sizes now actually apply. A later rule in the default
  theme's typography block overrode them at equal specificity; that block is now
  the token-driven one, with the chosen size as the ceiling of a fluid `clamp()`.
- The page builder's own chrome uses the admin design tokens instead of 113
  hardcoded hex values, so it follows the admin theme like the rest of the UI.
- Per-block CSS no longer drops declarations written alongside rules.
  `padding: 2rem; & h2 { … }` — the shape the panel's own placeholder teaches —
  silently lost the padding.
- Customizer colours and Additional CSS now override the active theme. `/theme.css`
  emitted them _before_ the theme's own stylesheet, so at equal specificity the
  theme silently won. Theme styles come first now, then site tokens, then
  Additional CSS last.
- Empty page-builder columns accept dropped blocks. Each column is its own grid
  cell with a drop target that stays visible, so content is no longer rejected
  or stacked as a single column.
- Unchecking “Show site title” now hides the title on the public site. The header
  previously forced the title back on whenever the logo was also hidden.
- **Gallery's Masonry layout reverted to Grid on every save.** The gallery
  block stored its grid/masonry/etc. choice under `props.layout`, the same
  key the page builder already used — on any block, not just the gallery —
  for unrelated grid-placement data (`{ col, span, row, rowSpan }`, set by
  dragging a block around inside a `core.grid`). The document sanitizer that
  runs on every save treated any `layout` value as placement data; a string
  like `"masonry"` doesn't look like a placement object, so it silently fell
  back to the default and got dropped. "Grid" looked unaffected only because
  grid is also the fallback when nothing is stored. Grid placement now lives
  under its own `gridPlacement` prop, so the two can no longer collide;
  existing pages that already used grid placement are migrated on next save.
- **Inactive plugins were still live.** A plugin that was merely uploaded
  (status "installed", never activated) was treated as fully active: its
  admin menu entries showed up, its blocks worked in the page builder, and
  Analytics/Forms/Gallery served their public behavior. Only Forms, Gallery,
  and Analytics could reach the "installed" state without ever activating
  (custom plugin modules always started active), so this affected only the
  bundled extensions, but on any site that had them staged and not yet
  turned on. Every enabled-check now requires status `active`.
- **Deactivating or deleting a plugin didn't bust the page cache.** Activating
  a plugin invalidated cached pages so it would show up immediately;
  deactivating and deleting didn't, so a page cached while the plugin was
  active kept serving the old HTML — a deleted Forms plugin's form, for
  example, stayed live on cached pages until the cache separately expired.
  Both actions now revalidate the same way activation does.
- **A deactivated plugin's block type never left the page builder's catalog
  or the public renderer.** The block registry only ever gained entries; a
  block registered while Forms or Gallery was active stayed registered (and,
  for Gallery, kept rendering on the public site) after deactivation, because
  nothing ever unregistered it. Deactivating now removes the block type from
  both the picker and the render path immediately.
- The Contact pattern's inline "extension isn't active" notice no longer lets
  you import the pattern anyway — the import action is disabled while any
  block type it needs isn't in the active catalog, instead of just warning
  next to a working button.
- Publishing the footer now clears its old draft. A stale draft previously kept
  outranking the newly published footer in preview, making Publish appear to do
  nothing until the draft was discarded separately.

### Changed

- Documented file/folder naming conventions in a new `docs/CONVENTIONS.md`,
  linked from `docs/README.md` and `CONTRIBUTING.md`, covering `packages/*`,
  `apps/server`, the admin UI, plugins, themes, docs, licenses, migrations,
  and scripts.
- `public/js/*.js` (referenced by the site layout) is now tracked in version
  control instead of sitting untracked and un-gitignored.
- `packages/auth/src` no longer wraps single-file concerns in their own
  subdirectories: `password/hash.ts` → `password.ts`,
  `capabilities/index.ts` → `capabilities.ts`, `session/types.ts` →
  `session.ts`.
- `apps/server/src/lib/i18n/admin/` and `.../catalogs/` are renamed to
  `admin-catalogs/` and `site-catalogs/` so the admin-SPA and public-site
  translation catalogs are named symmetrically instead of one looking like
  the unqualified default.

## [0.1.2] — 2026-08-24

### Added

- Shared-hosting installs no longer need a terminal. Opening the domain shows a
  first-run `index.html` that runs `install:all` in the browser, then continues
  to the existing site wizard. The file is deleted once the site is installed.
  Git checkouts keep the developer `/install` path and cannot spawn that
  installer.

### Changed

- The README install guide matches the browser-first flow: shared hosting opens
  the domain (not `/install`), waits on `index.html`, then the site wizard;
  Docker and git checkouts are documented separately, including the setup key.

### Security

- Theme file reads (`justflows-theme.json`, patterns, demo home, styles) stay inside
  `themes/` or `packages-installed/`. A theme id or stored `installedPath` can no
  longer be joined straight into `readFileSync`.
- `/install`, `/login`, and `/register` are rate-limited with `express-rate-limit`
  before they `sendFile` the admin SPA. Unhandled-error and session-revocation
  logs pass request values through `logSafe` and `JSON.stringify` so they cannot
  inject log lines or format strings.
- CSS-provider default `input.css` is created with `wx` (no exists-then-write
  race). Bootstrap log tails `fstat` the already-open descriptor.
- CI no longer runs `actions/dependency-review-action`. That action needs GitHub
  Dependency graph, which public `justflows-ce` does not enable, so the job failed
  every PR. High/critical advisory gating remains `pnpm audit --audit-level high`.
- Fixed stored cross-site scripting in the SEO JSON-LD block. `buildSeoHeadHtml`
  serialised the page name, description, URL, and image with `JSON.stringify`,
  which escapes neither `<` nor `/`, so a content title or `seoTitle` field
  containing `</script>` closed the structured-data element and everything after
  it was parsed as HTML. Any account able to publish content — `author` and above —
  could run script on every public page, including for administrators browsing the
  site. The payload can read the non-`httpOnly` `jf_csrf` cookie and drive the
  admin API as the visitor. Structured data is now serialised through
  `jsonLdPayload()`, which escapes `<`, `>`, `&`, U+2028, and U+2029.

  Sites running 0.1.1 or earlier should audit `content.title` and the `seoTitle`
  and `seoImage` entries of `content.fields` for markup before upgrading.

- Content Security Policy is now **enabled and enforcing by default** on the public
  site. The policy is the one that already shipped in the Security screen
  (`default-src 'self'; object-src 'none'; script-src 'self'; …`). Its scope is
  `public`, so the admin interface is unaffected, and a stored configuration that
  deliberately disabled CSP is still honoured. A theme that relies on inline
  `<script>` or third-party script hosts will need those allowed under
  Admin → Security. `JF_SECURITY_HEADERS_DISABLED=1` restores the previous headers
  without database access.

- The Google tag no longer adds `'unsafe-inline'` to `script-src` when it cannot
  compute a hash for its inline snippet. It now degrades to not running rather
  than silently widening a policy the operator configured.

- Package authenticity is now **required by default**. A `.jfpkg` is refused unless
  it carries a valid marketplace signature or its SHA-256 digest is listed in
  `JUSTFLOWS_TRUSTED_PACKAGE_DIGESTS`; the rejection message includes the digest so
  it can be pinned. Previously every trust check fell through to a silent pass
  unless `JUSTFLOWS_REQUIRE_SIGNED_PACKAGES=1` was set. Set
  `JUSTFLOWS_ALLOW_UNSIGNED_PACKAGES=1` to restore the old behaviour.

- Plugin modules are imported only for plugins whose status is `active`. Installing
  a plugin previously executed its top-level code immediately, so there was no
  state in which a package could be installed but not run.

- CSS-provider `postInstall` can no longer read, write, or execute outside the
  provider directory. `input` must name a file inside the package — it was resolved
  against the application root, so a manifest could copy `.env` into `input.css`,
  which the public asset route then served. `output` is confined to the provider's
  `dist/` and may not begin with `-`. Tailwind runs from the resolved binary in the
  install directory instead of `npx --yes`, which would fetch and execute whatever
  the manifest's dependency specifier pointed at, defeating `--ignore-scripts`.

- The `/css-providers` route serves files only from the provider's `node_modules/`
  and `dist/` directories, and only regular files. Build scaffolding such as
  `input.css` and `package.json` is no longer reachable.

- Theme customizer values are validated against a CSS grammar before being written
  into `theme.css`. Colours, font stacks, and custom-property names must match an
  allowlist and range controls are clamped to their schema bounds, so an editor can
  no longer close the declaration and inject arbitrary rules — which bypassed
  `sanitizeCustomCss` entirely. Values supplied by a theme package's
  `css_variables` are checked at the same chokepoint.

- Zip extraction rejects archives containing symbolic links, which both `unzip` and
  `7z` would otherwise restore, letting an entry that passes every path check write
  outside the destination. Extraction now also passes `-:` / `-snld`, and the
  destination tree is re-checked afterwards. The 7z entry listing is parsed with
  `-slt` rather than by taking the last whitespace-separated token, which truncated
  any filename containing a space.

- `.jfpkg` archives are inflated through a streaming gunzip with a running size
  ceiling. `gunzipSync` materialised the whole stream before the expanded-size
  limit could apply, so a 50 MB archive expanding to tens of gigabytes exhausted
  memory first.

- Values written to `.env` are rejected if they contain a line break or null byte.
  Because dotenv keeps the first occurrence of a key and `APP_URL` is written before
  the generated `APP_SECRET`, a newline in the installer's site URL let the caller
  choose the session signing key. `.env` permissions are now set explicitly after
  every write instead of relying on the create-only `mode` argument.

- The installer requires a full `http://` or `https://` site URL.

- Public routes no longer reflect exception text. Seven handlers returned
  `String(err)` as `text/html`, which leaked internal detail to anonymous callers
  and could reflect request-derived content. A catch-all error handler was added as
  a backstop.

- Read access tightened on endpoints that were reachable by any signed-in user or
  by nobody at all. `GET /api/settings` returns the mail transport, admin address,
  and registration policy to administrators only — a self-registered subscriber
  could previously read the SMTP host and username. `/api/comments`, `/api/health`,
  `/api/plugins`, and `/api/updates` now require a role rather than just a session.
  `/api/themes`, `/api/themes/patterns`, `/api/languages`, and `/api/marketplace`
  required no authentication at all. The marketplace proxy also forces a JSON
  content type instead of echoing the upstream one.

- `trust proxy` is configured (default `loopback`, override with `TRUST_PROXY`).
  Without it `req.ip` was the reverse proxy's address for every request, so the
  login and public-API rate limits shared a single bucket for all traffic — one
  client could lock out everyone, and per-IP brute-force protection did not exist.
  `isSecureRequest` now reads `req.secure` instead of trusting `X-Forwarded-Proto`
  from any client.

- The rate-limit table is bounded. Keys are attacker-chosen (an email address, an
  IP), and nothing evicted them, so a stream of unique login attempts grew the map
  until the process ran out of memory.

- Filesystem cache entries are keyed by a hash rather than by a lossy transform of
  the key. `/foo-bar`, `/foo.bar`, and `/foo/bar` all wrote to the same file, so
  anyone able to create content could choose a colliding slug and take over another
  page's cached output for the TTL. Namespace invalidation still works by prefix.

- The `?submitted=` form confirmation no longer bypasses the page cache on demand.
  It is constrained to a valid form id and honoured only with a same-origin
  referer; previously any visitor could append it to any URL and force a full
  render on every request.

- Session tokens can be revoked. A `token_version` counter (migration
  `0006_session_revocation`) is embedded in the token and compared on every
  request, and logging out now bumps it — previously logout only cleared the
  cookie and a captured token stayed valid for its full 14-day life. Sites where
  the migration has not yet run keep working without revocation rather than
  signing everyone out.

- The CSRF token is derived from the session (`HMAC(APP_SECRET, userId)`) instead
  of being a random value compared against itself. The old double-submit check only
  proved the caller could read a cookie on the domain, so anyone able to set one —
  through a subdomain they controlled — could forge both halves. `POST /api/auth/login`
  is no longer exempt, closing login CSRF; the login page is issued a token with
  its HTML.

- Public form submissions are rate limited per IP, and the `Reply-To` derived from
  submitted data must be a well-formed address with no CR/LF — the installed
  nodemailer has open header-injection advisories, so this is validated here rather
  than relied on downstream. Mail subjects are stripped of line breaks.

- Analytics records at most 200 distinct referrer hostnames per day, counting the
  rest as `other`. The hostname comes from the visitor's `Referer`, so the set was
  unbounded and attacker-chosen.

- Uploads are checked against magic bytes for the declared MIME type. `file.mimetype`
  comes from the client's own `Content-Type` part header, so arbitrary content could
  be stored under an image extension. PDFs in `/uploads` are served with
  `Content-Disposition: attachment` rather than rendered in the site's origin.

- `esc()` escapes apostrophes, and the hero block's `background-image` uses double
  quotes inside `url()`. A media URL containing `'` could previously close the
  CSS function and append declarations.

- Database connections use TLS by default whenever `DB_HOST` is not localhost.
  Neither driver negotiated it, so a managed database was reached in cleartext.
  `DB_SSL` forces it either way; `DB_SSL_REJECT_UNAUTHORIZED=0` allows a
  self-signed server certificate.

- The install wizard requires a one-time setup key. Until setup completed, anyone
  who could reach the site could claim it and become the administrator, and the
  connection step doubled as an unauthenticated port scanner. The database error
  is now uniform, the host and database name are URL-encoded like the credentials
  already were, and the key is checked before any connection is attempted.

  The key is written to `install-token/TOKEN.txt`, so it can be read with the same
  FTP client or File Manager used to upload the release — shared-hosting customers
  have no terminal and no way to see a server log. The folder ships an Apache deny
  rule, Node never serves it, and it is deleted once setup completes. The key is
  also printed to the log for VPS and Docker operators, and requests from
  localhost are exempt so local development is unaffected.
  `JUSTFLOWS_INSTALL_TOKEN` supplies your own for automated provisioning;
  `JUSTFLOWS_SKIP_INSTALL_TOKEN=1` opts out.

  Install state is also confirmed against the `sites` table at boot, so an
  instance that loses its `.env` cannot reopen the wizard on a live database.

- `sanitizeCustomCss` normalises CSS escape sequences and comments before matching.
  `@\69 mport` and `url(\6a avascript:…)` mean the same thing to a browser as their
  plain spellings but sailed past a literal blocklist. It is still a blocklist —
  the allowlist is on the theme-mod path, which is where editor input actually
  reaches `theme.css`.

- Password verification reads the iteration count from the stored hash instead of
  assuming a constant, so raising the work factor no longer invalidates every
  existing password. The factor is raised to 600,000 (OWASP guidance for
  PBKDF2-HMAC-SHA256) and old hashes are upgraded transparently on next login.
  The minimum password length is now 12, in the installer and at registration.

- The WordPress importer uses `requireRole` like every other route, instead of
  reading the session token directly — a demoted or deleted administrator kept
  import rights until their token expired.

- The admin UI attaches its CSRF token only to same-origin requests. The global
  `fetch` wrapper previously added it to every non-GET request regardless of
  destination.

- Rich text rejects protocol-relative URLs (`//attacker.example`), which
  `sanitize-html` permits by default and which bypassed the scheme allowlist
  entirely. `sanitizeHref` matches the scheme without requiring `//`, so `mailto:`
  links work — every one of them was being rewritten to `#`.

- The SMTP password is encrypted at rest with AES-256-GCM under a key derived from
  `APP_SECRET`. This does not defend against a compromised server, which already
  has the key; it defends against a database backup or a read-only disclosure
  handing over a working credential. Values stored by an earlier release are read
  as plaintext and re-encrypted on the next save.

- `/.well-known/security.txt` (RFC 9116) points at `security@justflows.com`.

- CI gained a dependency audit that fails on high or critical advisories, a CodeQL
  scan with `security-extended`, and dependency review on pull requests.

### Fixed

- The admin sidebar reads the installed version from `package.json` instead of a
  hardcoded `v0.1.1`.
- Signing out no longer clears the CSRF cookie without replacing it. Client-side
  navigation to `/login` then posted without a token and failed with "Invalid
  CSRF token". Logout now issues a fresh anonymous token, and the login page
  asks `/api/auth/csrf` if the cookie is missing.
- Structured-data `description` is no longer HTML-encoded before being placed in
  JSON, so `&` and quotes reach consumers as written instead of as `&amp;`
- `nodemailer` in `apps/server` was pinned to `^7.0.13` while the root manifest
  declared `^9.0.5`; the workspace resolved to the older, vulnerable copy. Both now
  resolve to 9.0.5, and `sharp` to 0.35.3, clearing both high-severity advisories.

- `npm run install:all` no longer crashes npm 12 arborist
  (`Cannot read properties of null (reading 'matches')`) when a pnpm
  `node_modules` tree is present. Production hosting patches also keep the
  dependency versions from `package.json` instead of pinning stale ranges.
- The install wizard no longer hangs on "Connecting to database…" when the
  server cannot boot. `/api/install` errors are shown in the UI, gzip no longer
  buffers server-sent events, and the production server bundle inlines
  `@justflows/*` so Passenger does not need `node_modules/@justflows/core`
  before `npm install` finishes.
- The site wizard no longer runs while first-run dependencies are still
  installing. `/install` waits (or returns to the bootstrap page) until files
  are ready; `/api/install` is only posted after the last wizard step.
- `install-token/TOKEN.txt` is written when Node starts, not only when the
  install POST checks the key, so the File Manager folder exists before the
  admin-account step.

## [0.1.1] — 2026-08-22

### Added

- Persisted custom content types and fields (PostgreSQL, MySQL, and MariaDB)
- Public `/api/v1` REST surface with OpenAPI, CORS, and rate limiting
- Built-in SEO: titles, canonicals, Open Graph, JSON-LD, sitemap, and robots.txt
- Plugin and theme author documentation
- CI quality gate for core packages, installer contracts, and admin axe checks

### Fixed

- Core zip updates continue when multilingual unique indexes are already applied

## [0.1.0] — 2026-08-20

### Added

- Community Edition of the Justflows platform: unified Express server, admin UI, and public site
- Browser install wizard with PostgreSQL, MySQL, and MariaDB support
- Plugin, theme, and CSS-provider installation via `.jfpkg`
- Typed SDK and plugin API for extension authors
- Docker Compose variants and shared-hosting install scripts
