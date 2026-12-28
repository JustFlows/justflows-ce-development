# Multi-site and multi-tenant hosting

One Justflows installation can serve many sites. A **workspace** (tenant) owns one or more sites. Each site is reached by its own hostname. An unknown host is refused. It is never served as another workspace's site.

## Turning multisite on

Multisite is off unless `.env` has `JF_MULTISITE=true` (restart after changing it). Unset, `false`, or any other value means off.

Requests for a hostname that is not attached to a site return HTTP 404 with a
self-contained Justflows **Website not found** page. On the root site, Design →
Error pages can select any published page instead; that page renders with its
normal theme design. A strict public-asset allowlist serves its CSS, scripts,
plugin bundles and public media through the unknown hostname so browser
same-origin protections still hold; API, admin, authentication and extension
routes remain unavailable. Navigation and forms point to the root site's real
origin. The selector exists only while multisite is enabled and is never shown
on another site.

Off never deletes data. A single-site install runs exactly as before; it is one workspace with one site underneath. Everything else is disabled:

- Only the root site (the one created at install) is served. Other sites' hostnames answer "Site not found" until multisite is back on.
- `/api/platform/*`, `/api/signup`, the owner workspace API under `/api/account/workspaces`, and the management API's `/tenants` and `/sites/:id/quotas` answer 404.
- Nobody is a platform operator, so the admin hides the Platform screens. The `/account` page lists no workspaces.
- Plugins with `platform:tenancy` get an error from `ctx.tenancy`.
- The deleted-site purge job does not run.
- Background work runs on the root site only: plugin jobs, webhook delivery, search, inbound mail, trash, imports and the domain check skip other sites.
- Plugins reach no other site: calls and emits to another site are refused, `ctx.network.sites()` lists only the root site and `ctx.network.site(id)` answers null for any other, and `ctx.tenancy.siblingSites()` has no other sites.
- The on-demand TLS check approves only the root site's domains.

When other sites exist while multisite is off, the server logs a warning at boot.

## Database choice

Every workspace chooses where its data lives:

| Choice | What it means |
| --- | --- |
| **Current database** | Content, users, media metadata, settings, themes, and plugin activation stay in the installation database. Rows are scoped by site. |
| **Separate database** | The workspace gets its own database. The installation database keeps only routing: the workspace, the hostname, and the encrypted connection. Tenant administrators never receive that password. |

A site can stay on the workspace database, stay on the current database, or get its own separate database. A dedicated database per site is that last option. Shared users cannot split across databases: either every site in the workspace uses the same database, or the workspace uses isolated users.

The connection uses the same driver as the installation (PostgreSQL, MySQL, or MariaDB). Credentials are encrypted with the installation secret. Platform → reveal writes an audit row and is limited to platform operators.

Creating the database uses the account you enter. That account needs permission to connect, and to `CREATE DATABASE` when the database does not exist yet. A failure is stored on that workspace only.

A site that needs its own database never falls back to another one. When that database is not ready or cannot be opened, requests to the site answer as unavailable, work the installation does for the site (such as a plugin on the main site calling it, `ctx.databases.forSite`, background jobs, or adding a site to that workspace) is refused, and nothing is read from or written to the installation database or the caller's database instead. A plugin call to such a site answers `503` with code `site_unavailable`.

## Users

### Owner account

The core `account` content type provides an editable frontend `/account` page for signed-in users on each site, separate from administration. Core profile details and active plugins contribute server-rendered sections through `account.sections` (see [HOOKS.md](HOOKS.md#frontend-user-account)). On the root site, workspace owners also see only workspaces linked through `owner_user_id`, their sites, and resource usage and limits. A subscription plugin can contribute subscriptions and customer data when active. `/platform-account` redirects to `/account`. Owners can rename their workspaces and sites, create additional sites under the configured platform domain within their site allowance, and open a site's admin sign-in. That link resolves the site's own admin path for the verified owner when clicked, so a hidden path is never written into the page (see [AUTH.md](AUTH.md)). Separate site sessions and roles still apply. Workspace owners and users without administration capabilities land on this page after signing in; other administrators keep their administration landing page. Account pages and APIs are always private and excluded from caching. The page layout is edited through the normal builder; see [ACCOUNT.md](ACCOUNT.md).

Site creation inherits the workspace database choice. Owners cannot provide database credentials, choose another administrator's identity, change resource limits, or manage another owner's workspaces through this account. Only active workspaces can add sites. Subscription changes use that plugin's own customer controls.

### Site accounts

- **Isolated users.** Each site has its own accounts. The same email can exist on another site and is a different person.
- **Shared users.** One account in the workspace, with a role on each site. Signing in on a site uses that site's role. The session cookie is for that host only. Opening another site does not reuse it.

When a platform operator adds a site to a workspace with shared users, the workspace administrators get a role on the new site. With isolated users, the operator picks an existing administrator from one of the workspace's sites, or creates a new one. Picking an existing administrator copies that account onto the new site: email, username, display name, and password hash. The person signs in with the password they already use. After that the two accounts are separate, so password and role changes on one site do not reach the other. The management API takes `adminFrom: { siteId, userId }` in place of `admin` on `POST /api/manage/v1/tenants/:id/sites`. The site must belong to the same workspace and the user must be an administrator there. Plugins cannot copy accounts this way.

The first administrator created by the installer is a **platform operator**. Platform operators manage workspaces, suspension, and database placement. A person who signs up for a site is only an administrator of that site.

Creating a workspace also creates its first administrator's account on the installation's root site with the **Subscriber** role, for billing. This applies to isolated users and separate databases too. An existing root account with the same email is reused; its password and permissions stay unchanged. New root accounts start with the workspace administrator's password. Root and workspace accounts retain their own roles, sessions, and password changes.

The workspace stores that root account as `owner_user_id`. Platform plugins receive `ownerUserId` from `ctx.tenancy.listWorkspaces()`. A subscription plugin can link a plan to a customer's single owned workspace; when the customer owns several, it has to choose the workspace explicitly. Older workspaces without an owner link need that association recorded before automatic linking can work.

Updates, diagnostics, database migrations (`POST /api/db/migrate`), the health report (`GET /api/health`), and the server cache live on the installation's first site. A site created later does not show those pages, and its API calls for them are refused (`403`). Platform stays with the platform operator, and its API (`/api/platform`, `/api/platform/custom-domains`) answers only on the main site, even for an operator. The management API's `GET /health` needs a main-site key that holds `site:admin`, like `/diagnostics`. Content, media, themes, plugins, users, and the site's own settings stay on every site.

## Hosts, DNS, and TLS

Store the hostname without a scheme or path (`www.example.com`, `my-site.example.com`). Point DNS at this installation. Terminate TLS at the reverse proxy or host. Justflows does not issue certificates.

A hostname only routes while its status is active. Hostnames an operator adds on a website page are active straight away. A custom domain a website connects itself is not served until it is verified (see below).

While the installation has exactly one site, `localhost` still opens that site so an existing install keeps working. After a second site exists, each host must be registered. Add `site-a.localhost` and `site-b.localhost` to your hosts file to try two sites locally.

Signup uses `slug.<base domain>`. Turn it on under Admin → Platform and set the base domain. Visitors do not enter a database connection. The same screen chooses the current database or one separate database for every new signup. A plugin that creates a workspace can use that same database without seeing its connection: it calls `ctx.tenancy.createWorkspace` with `databaseMode: "separate"` and no `database`. The result has status `412`, and nothing is created, when no separate database is chosen. The installation keeps the platform site and the routing; the password stays on the platform. The link after signup keeps the scheme and port of the signup page, so a local site opens at `http://my-site.localhost:3000`.

With **Send a verification email before creating the site** on, a signup creates nothing yet. `POST /api/signup` answers `202` with `{ "ok": true, "pending": true }` and mails the owner a link to `/api/signup/verify` on the installation: the main site's stored address (its primary domain, else `APP_URL`), never the host the signup request named. `POST /api/signup` answers `404` on any site other than the main one. That page shows what will be created; its button creates the workspace and links to the new site's sign-in. Until then the site address is held for that signup. A signup not confirmed within the link's lifetime (1 to 168 hours, default 24) is deleted by the hourly `tenancy.purge-pending-signups` job, and its address is free again. The email is the "Confirm your signup" template, which the root site can edit like the others. To keep the installation's address out of the email, set **Confirmation page** to a page on your own website, such as `https://example.com/signup/verify`. The email then links there with `?token=…`, and that page calls `GET /api/signup/verify?token=…` with `Accept: application/json` (answers `{ ok, siteName, hostname, email }`, or `410` with `code: "link_expired"`) and `POST /api/signup/verify` with JSON `{ "token": "…" }` (answers `201` with `{ ok, hostname, url, adminUrl }`, or an error).

## Custom domains

A website can connect a domain it owns under **Settings → Domains & addresses → Domains**. A platform operator sets this up under **Platform → Custom domains**. It is off until turned on there.

**Two ways to connect.** The operator chooses which are offered.

- **DNS records.** The customer keeps their DNS host. They add a TXT record `_justflows.<domain>` with the value shown, and point the domain at the CNAME target. A bare domain (`example.com`) cannot take a CNAME, and many DNS hosts refuse one or silently ignore it. So a bare domain is always added with `www.<domain>`, which gets its own CNAME to the target. For the bare domain itself:
  - When the operator lists **Proxy addresses** (see [Proxy for DNS records](#apex-addresses)), the customer gets A and AAAA records to those addresses, which every DNS host accepts, and `www.` gets a CNAME to the **Proxy hostname**.
  - Otherwise the customer gets an ALIAS record to the target, for DNS hosts with ALIAS, ANAME or CNAME flattening. Without one, they skip the bare domain: the website works on `www.<domain>`, and they forward the bare domain to it at their registrar.

  The page also explains record names: many DNS hosts add the domain themselves, so the customer enters `@` (or nothing) for the bare domain, `www` and `_justflows`. The one TXT record proves ownership of both names. Each name is then checked and connected on its own, so `www.` can be live while the bare domain still waits. A bare domain connected before this change gets its `www.` row on its next check, unless another website already holds that name.
- **Nameservers** (Bunny DNS only). Justflows creates a DNS zone for the domain at Bunny, with records that serve the website, plus `www.` when that option is on. The customer adds the TXT record `_justflows.<domain>` with the exact verification value at the authoritative DNS provider and changes the nameservers at their registrar. The TXT check works before or after the nameservers switch; if they have already switched, an operator with independent access to Bunny must add the record there. Justflows does not publish this challenge automatically. A domain that already uses the platform's nameservers cannot be added this way, because the delegation alone does not show who owns it. DNS records can be managed once ownership is proven. The website can then add its own records (MX, TXT, A, AAAA, CNAME, CAA, SRV) under **DNS records**. The records that serve the website cannot be changed. Before switching, the customer should copy their email and other records, because the old DNS host stops answering.

**Verification.** A background job checks pending domains every few minutes. The domain counts as connected, and `domain.activated` fires, once the bare domain or its `www.` works. **Check now** runs the check at once. Once DNS is right, the hostname is attached to the provider (with Bunny.net only when its addresses are among Bunny's published edge servers, because every hostname counts against the pull zone's limit; never for a name on the proxy), a certificate is issued, and the domain starts routing. A domain that is never verified is released after the number of days the operator sets, so a name cannot be held by someone who does not own it. A connected domain is checked again every 6 hours. After the operator's number of failures in a row, it stops being served. If it was the primary address, the platform subdomain becomes primary again.

**Primary address.** A connected domain can be made primary. That changes the site URL to `https://<domain>`. With **Send visitors to the custom primary domain** on, public pages on the site's other addresses redirect there with a 301. Admin, API, and upload paths stay on the address they were opened on, so the site can still be managed when its domain breaks. An editor preview (`?preview=1`) stays as well, so the theme builder can frame the page it was opened next to.

**Providers.**

- **Bunny.net.** Put a Bunny pull zone in front of this installation and turn on *Forward Host Header*, so Justflows sees the customer's hostname. Enter the pull zone ID. The API key from Settings → CDN is used unless the page has its own. **Test connection** fills in the CNAME target from the pull zone's own hostname (`<zone>.b-cdn.net`). Bunny issues the certificates.
- **This server.** Customers point DNS straight at this installation, and the reverse proxy issues certificates. For Caddy, use on-demand TLS with `ask http://127.0.0.1:3000/api/domains/tls-allowed`. It answers `200` only for a hostname that is a verified domain on this installation.

<a id="apex-addresses"></a>**Proxy for DNS records.** Every hostname Bunny.net serves takes a slot on the pull zone, and a bare domain can only reach Bunny through ALIAS, which most DNS hosts lack. A reverse proxy of your own solves both. List its A and AAAA addresses under **Proxy addresses** on Platform → Custom domains, and, optionally, a **Proxy hostname** that points at them (such as `connect.example.com`). With Bunny.net as the provider, domains connected by DNS records then go through the proxy:

| Address | Served by |
| --- | --- |
| Platform subdomain (`acme.<base domain>`) | Bunny.net |
| Domain connected by nameservers | Bunny.net (pull zone hostname) |
| Domain connected by DNS records | Your proxy, without the CDN; no pull zone hostname |

Customers then point the bare domain at the proxy addresses (A and AAAA) and `www.` and other names at the proxy hostname (CNAME), or at the addresses when there is no hostname. Such a name is connected with **Handled by the server** in the HTTPS column and never added to the pull zone; the bare domain can be the primary address. A domain that already went live on the pull zone before the proxy existed keeps working there. The proxy issues certificates and passes every request to the application with the customer's hostname. A Caddy setup:

```caddyfile
{
	admin off
	servers {
		protocols h1 h2
	}
	on_demand_tls {
		ask https://<a hostname of this installation>/api/domains/tls-allowed
	}
}

https:// {
	tls {
		on_demand
	}
	reverse_proxy https://<origin address> {
		header_up Host {host}
		transport http {
			tls_server_name <a hostname the origin has a certificate for>
		}
	}
}

http:// {
	redir https://{host}{uri} 308
}
```

Point the proxy at the origin, not at the CDN: Bunny.net refuses hostnames it does not have. Let the origin trust the proxy's address for `X-Forwarded-For` (`TRUST_PROXY`, or the web server's real-IP setting), or every visitor through it shares one address for rate limits. `tls-allowed` answers `200` only for a connected domain whose TXT record has proven ownership, so the proxy cannot be made to fetch certificates for names nobody connected. Keep the addresses fixed: they sit in customers' DNS, so a replacement server should take over the same IP.

**Your own nameservers.** By default customers see `kiki.bunny.net` and `coco.bunny.net`. To show your own (`ns1.example.com`, `ns2.example.com`), enter them on the platform page and create glue records for them at the registrar of that domain: the first at `91.200.176.1` / `2400:52e0:fff0::1`, the second at `109.104.147.1` / `2400:52e0:fff2::1`. New zones are created with those names. Zones created earlier keep the names they had.

**Selling it.** What each website may do is set with three limits, on each website page and under Defaults:

| Meter | Meaning |
| --- | --- |
| `feature.customDomains` | Off: Settings → Domains is hidden on that website and its domain API is refused. |
| `domains.custom` | How many domains the website may connect. A `www.` added with its domain does not count. |
| `feature.managedDns` | Off: the website cannot connect by nameservers or edit DNS records. |

Set **Upgrade link** to send a website to your pricing page when it reaches its domain limit, or when only nameservers are offered and DNS hosting is off. A subscription plugin lowers these per plan with the `quota.effectiveLimit` filter or `ctx.quotas.set`. It can also refuse a domain with the `domain.beforeAdd` gate and charge on `domain.activated`. Turning a meter off later does not disconnect domains that are already connected.

## Operations

Suspending a workspace suspends its sites and leaves every other workspace running.
Migrations on a separate database: Admin → Platform, or `POST /api/platform/databases/:id/migrate`. The installation database is migrated on boot as before.

Backup the installation database for routing and every separate database on its own, including a database a plugin was set up with:

```bash
pg_dump --host HOST --username USER --dbname DATABASE > workspace.sql
mysqldump --host HOST --user USER DATABASE > workspace.sql
```

Restore with `psql` or the `mysql` client into that same database, then run migrations. Deleting a workspace marks it deleted. Dropping its database is a separate confirmation and does not touch other databases. If the drop fails, the error is stored on that connection and other workspaces stay up.

## Files per site

Each site's files sit in a folder of their own, so one site can be backed up,
moved, or removed without touching another:

| What | Where |
| --- | --- |
| Media, responsive variants, trash | `uploads/<siteId>/` (or the `<siteId>/` prefix in the S3 bucket — see [Media](MEDIA.md#storage-and-cdn)) |
| Static export | the main site: `static-export/`; every other site: `static-export-sites/<hostname>/` |
| "Save as new theme" forks | `packages-installed/sites/<siteId>/themes/` |

`/uploads` only serves a site's own folder on its own host, and only when the
request reaches the application. A public filesystem alias for `/uploads/`
would serve another site's files. The file to paste is on **Admin → Security →
Web server**. See [Media](MEDIA.md#storage-and-cdn).

A static export crawls that site's hostname and publishes under it. The
`STATIC_EXPORT_*` settings in `.env` describe the installation and can only be
changed on the main site, under Settings → Tools. A platform operator turns a
website's export on or off, and runs, refreshes, or clears it, from Platform →
Website. The website's own Tools page shows status only, and hides that card when static export is off for the installation. The same actions are
refused for that website's admin API, API key, and MCP tools. A full export, an
incremental export, a refresh, and a clear each wait ten minutes before that
website can do one of those again. Publishing still marks the changed pages
stale. Auto-rebuild queues each site separately and skips a site whose export
is off.

Shared by every site: bundled themes and plugins, marketplace packages under
`packages-installed/themes/` and `packages-installed/plugins/`, the cache
folder, and `.env`. Deleting a workspace marks it deleted and leaves these
folders on disk.

## Adopting this on an existing install

Migration `0037_tenancy` creates a Primary workspace on the current database, attaches the existing site, registers the host from the site URL, and makes the earliest administrator a platform operator. Users stay isolated, which matches accounts that already belong to one site. Add another site from Admin → Platform when you are ready. Choose **Current database** or **Separate database** at that moment.

## Plugins

A plugin is installed on the main site. On Plugins, that site turns on **Allow on other sites** for each plugin it wants to share. Another site can then activate or deactivate it. Turning it off there removes its admin pages from that site's menu. The plugin can stay on for the main site. It is not turned on there by itself. It shows the version the main site installed, including after an update. Updating Justflows, or updating or reinstalling a plugin on the main site, does not turn that plugin off on another site: a site that had it on still has it on, and a site flag `<plugin id>.enabled` that was on (or never stored) stays on. Activating the plugin on the main site creates its tables in every site database. Starting the server with that plugin already active on the main site does the same. A workspace database added later gets the tables when the plugin is activated there. When the main site gave the plugin a database of its own, that database holds the plugin's rows of every site, workspaces with their own database included, and no tables are made in the site databases; see [Plugins](PLUGINS.md) for sites that already had rows. Another site uses those tables and cannot create or delete them. That site cannot install a plugin, open the Marketplace, or remove a plugin. Only the main site removes one.

When the main site deletes a plugin that other sites also use, and its own choice deletes data, Admin → Plugins asks first whether the other sites' data goes too (`DELETE /api/plugins/:id` answers `409` with `code: "other_sites_data"` and `otherSites` until it gets `?otherSites=delete` or `?otherSites=keep`). **Keep** clears only the main site's rows while the other sites still hold the plugin, so the tables stay and their data is back when the plugin is installed again. **Delete** removes the plugin from the other sites first and then drops the tables. Either way the plugin is removed from every site.

Another site cannot uninstall a plugin. When it turns a plugin off, the host honours that site's `deleteDataOnUninstall` and `deleteContentOnUninstall` settings the same way a full remove would for that site alone: the plugin's `deleteData` hook runs, owned CMS types and entries can be deleted, and that site's rows are cleared. Tables stay so other sites keep their data. Turn those settings off before deactivating if this site's catalog and pages should remain. The plugin is off as soon as the request answers, also when it is on hold for the workspace; the deletion runs after that, in the background, and is skipped if the site turns the plugin on again first. A deletion that fails is logged and leaves the plugin off.

Enqueued plugin job runs (`ctx.jobs.enqueue`) are stored once for the whole installation, in the control database's `job_queue` table, with the site that enqueued them. A per-site job runs only on that site, inside its context and database. Diagnostics → Job queue on the main site lists every site's waiting, running, and failed runs.

[WordPress imports](IMPORT-WORDPRESS.md) run as background jobs whose progress and report are kept in the control database's `import_jobs` table, with the site they belong to. The import itself writes to that site's own database.

A plugin reads the workspace for the current request with `ctx.tenancy.current()`. That object has the workspace id, site id, hostname (the host the request arrived on: the site's subdomain or one of its custom domains), `primaryHostname` (the site's primary address, when it has one), user mode, database mode, and whether this is the main site. It never includes a database password. Build addresses that leave the site, such as search engine pings, feeds and email links, from `primaryHostname`, else `hostname`. Never use `APP_URL` for a site: it is the installation's own address. Core's own emails (password reset and first password, invitation, welcome, comment notices and replies) link to the site's primary domain, else the address of the current request for that site, else one of its domains; only the main site falls back to `APP_URL`.

Work without a request (plugin jobs, network-admin user management, inbound mail) runs on the site's primary address, else its oldest active domain. A site other than the main site that has no active domain is unreachable; building one of its public URLs throws instead of falling back to the installation's address.

A plugin with `platform:tenancy` can list the active sites of that same workspace from any of them with `ctx.tenancy.siblingSites()`. It cannot see another workspace. `ctx.plugins.call` accepts `siteId` for one of those sites, and the called plugin still checks the session. A support plugin can use this to show orders that another plugin keeps on another site in the workspace. The order stays on the site that took it. Signing in on one hostname does not sign the person in on another.

From the installation's main site, `ctx.plugins.call` with `siteId` also reaches a site in **another** workspace (SDK 1.12.0, #164). This is for platform plugins that bring several workspaces together, such as a marketplace reading its merchants' Shops. The host allows it only when all of these hold:

- the calling plugin holds `platform:tenancy` and the call starts on the main site (a request there, a network route, or a job running for the main site);
- no AI agent, API key or connected app is behind the work: those calls are refused, as other tenancy calls are;
- the target site and its workspace are active.

The called plugin still checks the session it receives. Every such call writes `plugin.cross_workspace_call` to the main site's audit log, naming the calling plugin, the called plugin, the method and the route, with the target site as the target.

The other way round, a plugin on any site can run one of its **own** routes on the main site with `ctx.plugins.call(ownId, { method, path, mainSite: true })` (SDK 1.12.0). The route gets `req.site`, the calling site and its workspace as the host knows them, so the main site acts for that workspace only. It needs `platform:tenancy`, does not combine with `siteId`, and is refused for AI agents, API keys and connected apps. Shop uses it for own-shop payments through the platform's Mollie Connect app.

### Network-wide plugin behaviour

A plugin with the `platform:network` permission can let the main site apply something to every site, for example a tracking tag. Its hooks registered with `{ network: true }` run on every site while the plugin is active on the main site, also on sites that never activated it. All its other hooks, routes, and jobs stay on the sites that activated it. Files those network hooks load from `/ext/<plugin id>/` are served on every site.

**Network routes and pages.** The same plugin can serve routes and admin pages on every site. A route registered with `ctx.http.get(path, handler, { network: true })` (or `post`, `put`, `patch`, `delete`) answers on every site while the plugin is active on the main site. Its handler runs with the main site's storage (`ctx.databases`, `ctx.data`, `ctx.settings`, `ctx.secrets`, `ctx.files`), so whatever it saves lands on the main site, also when the site the request arrived on has its own database. `req.site` names the site the request arrived on and its workspace, and `req.session` is the person signed in there. A network route is not offered to agents. An `adminMenu` item with `network: true` is listed in every site's admin, and a `dashboardPanels` card with `network: true` is on every site's Home. Their admin app is served there and talks to the network routes. Other sites see only those items, those cards, and the `adminApp` routes the items open; the plugin's other menu items, routes, workspace and Home cards, setup steps, and settings stay on the main site. A site cannot turn either off, because the plugin is not one of that site's plugins. The plugin's other pages and routes stay on the main site.

**The Platform group.** An `adminMenu` item with `domain: "platform"` is listed in the main site's **Platform** group, and only to platform operators. On any other site the item is dropped. Plugin routes see `req.session.platformOperator === true` for an operator on the main site, and must check it themselves: the menu is not the guard.

Before `analytics.head`, the host asks `analytics.consentGate` whether this site will gate that markup and passes the answer as `gated`. A network front-end tag can withhold itself when `gated` is not true. It does not look up a consent plugin by id.

`ctx.network.mainSiteSettings.get(key)` reads the plugin's settings on the main site from any site, including one with its own database. `ctx.network.sites()` lists every live site, main site first, and works only on the main site. `ctx.network.site(siteId?)` returns one live site with its public origin (`url`) from any site, the main site when `siteId` is omitted, so a network handler can link to it. Writing stays on the main site, through its own `ctx.settings`, so another site's admins cannot change it. See [Hooks](HOOKS.md#network-handlers).

**Sending a site's visitors elsewhere (SDK 1.12.0).** A `{ network: true }` filter on `site.publicRedirect` can return an absolute address for a site, and its visitors are sent there with a 301 before any public page is served, for example when a site is only an admin and its products are sold elsewhere. The admin, the APIs, uploads, assets and previews stay as they are, and signed-in administrators and editors still see the site. Because the filter is a network hook, the site's own staff cannot switch it off by deactivating the plugin there. See [Hooks](HOOKS.md#filters).

### Workspace plugin holds

A **hold** keeps one plugin off in a workspace, on every site in it, until it is lifted. It is a separate switch from the plugin's `<plugin id>.enabled` limit, and both must allow the plugin, so a plan can include a plugin that a hold still stops. While a plugin is held:

- activating it answers `403` with `code: "plugin_held"`, the hold's `reason`, and its `actionPath`. The admin opens that path, such as a verification form;
- its routes and webhooks answer `403 plugin_held`, and its site hooks, per-site jobs, agent (MCP and assistant) tools, public MCP tools, and inbound mail stop. Its blocks render nothing on the site, and its mail transport is neither offered under Settings → Email nor used to send. Scheduled publishing and webhook delivery run their hooks in the site's own context, so a held plugin does not hear them either;
- its admin pages show why it is held and a **Continue** button to the action path, instead of loading the plugin. Manage plugins marks it **On hold**;
- its data stays. Lifting the hold turns it back on without reinstalling.

A hold row names one workspace, or `*` for every workspace. A row for one workspace, either a hold or a **release**, wins over the `*` row. A hold can have a start time and is not in effect before it, which gives a grace period. Holds never apply to the main site's workspace, and do nothing while multisite is off, so self-hosted installs are unchanged.

Only a platform operator, or a plugin with `platform:tenancy` on the main site, can change holds. Plugins use `ctx.holds` (`list`, `set`, `clear`, `workspacesUsing`, `usedInWorkspace`), which is refused for AI agents and API keys. A hold stays in place when the plugin that wrote it stops or fails. **Platform → Workspaces → (workspace) → Plugin holds** shows which plugins are held there and who set the hold. Operators can also use `GET`, `PUT`, and `DELETE /api/platform/tenants/:id/plugin-holds[/:pluginId]` as a break-glass; normally the plugin that owns the policy writes holds. Every change is audited (`plugin.hold_changed`, and `plugin.hold_set` or `plugin.hold_cleared` in the platform audit). Holds are read on each check, so a change applies on the next request. ([#372](https://github.com/JustFlows/justflows-ce/issues/372))

### Workspace restrictions

A **restriction** lets a workspace prepare but not go live until a step is done on one plugin screen, such as the KYC plugin's verification form. Only a plugin with `platform:tenancy` on the main site sets one, through `ctx.holds.restrict({ tenantId, adminPath, reason })` (SDK 1.12.0): `adminPath` is one of its own screens under `/admin/plugins/<plugin id>/`, such as `verify`, and `reason` is plain text for operators and the audit log. `unrestrict(tenantId)` lifts the plugin's own restriction and `restrictions()` lists them. One restriction per workspace; one another plugin set is refused (409). Every change is in the audit log (`plugin.hold_changed`). While a workspace is restricted:

- its staff keep the whole admin and every plugin to build and fill their sites. The admin shows a notice ("Not live yet") that links to the plugin's screen; `/api/auth/me` returns it as `workspaceRestriction`;
- publishing content, and setting a publish date, are refused with `403` and `code: "workspace_restricted"`. Drafts save as usual, clearing a schedule still works, and an entry that comes due while restricted stays scheduled and publishes once the restriction lifts;
- visitors of its sites see the coming-soon page, even when **Settings → General** makes the site public. Signed-in administrators and editors still see the site;
- `ctx.tenancy.current()` has `restricted: true`, so plugins can stop business there. Shop refuses checkout, new payments, payment links and orders other plugins open (`403 workspace_restricted`).

The main site's workspace, platform operators and members are never restricted, and nothing is restricted with multisite off. Public pages read restrictions through a 10-second cache, so a change made in another server process applies within seconds. A purged workspace's restriction is removed with it.

A **feature hold** keeps one website feature off on every site of a workspace, sites created later included ([#408](https://github.com/JustFlows/justflows-ce/issues/408)). Only a plugin with `platform:tenancy` on the main site sets one, through `ctx.holds.setFeature({ tenantId, feature, reason })` (SDK 1.12.0), for any `feature.*` switch in [Limits](#limits), including a content type's. A feature is off while any hold or its stored limit says so: holds never change the limits a plan stored, each plugin's hold is its own, and lifting one (`clearFeature`) leaves the others. **Platform → Workspaces → (workspace) → Feature holds** lists them with the plugin that set each, and `GET /api/platform/tenants/:id/feature-holds` returns the same. Every change is in the audit log (`plugin.hold_changed`). The main site's workspace is never held, nothing is held with multisite off, holds are read through a 10-second cache, and a purged workspace's holds go with it. Holding or lifting `feature.publicTheme` purges the workspace's sites at the CDN.

A plugin with `platform:tenancy` on the main site can also **activate a plugin in a workspace**: `ctx.holds.activateIn({ tenantId, pluginId, exceptSiteIds? })` (SDK 1.12.0) activates it on each active site of the workspace where it is off, with the same checks as the workspace administrator's own activation, run as that site (the plugin must be installed on the main site with **Allow on other sites** on, then the site's plugin quota, the plugin's switch, holds and requirements apply). Sites that refuse are reported, not activated. `ctx.holds.availablePlugins()` lists the plugins it may activate. Each activation is in the site's audit log as done by that plugin. The main site's workspace is refused, and sites created later need another call.

Creating, listing, suspending, reactivating, and deleting workspaces requires the `platform:tenancy` manifest permission. The same operations are on the management API at `/api/manage/v1/tenants` for an API key whose user is a platform operator.

Gates `workspace.beforeCreate`, `site.beforeCreate`, `workspace.beforeSuspend`, `workspace.beforeReactivate`, and `workspace.beforeDelete` run before the change. Cancel to refuse it. Actions `workspace.created`, `site.created`, `workspace.suspended`, `workspace.reactivated`, and `workspace.deleted` run after it succeeds. `tenancy.workspaceCreated` runs with `workspace.created` and adds the first administrator's email; only plugins with `platform:tenancy` may listen (a subscription plugin can use it to give a new workspace its default plan). See [Hooks](HOOKS.md).

## Limits

A platform operator sets ceilings on the workspace page and on each website page. An empty field means no limit. Existing items stay when a limit is lowered; the next create is refused. The same pages also turn features off: comments, theme upload, design, custom roles, responsive images, security, PWA, redirects, and the other site admin sections. Off hides that menu and blocks the feature. On, or never set, leaves it available. **Defaults**, also under Platform, holds the numbers and switches copied onto a workspace or a website when it is created. Content types that already exist on any website, including ones a plugin created, appear there too, and a number saved for that type is copied onto each new website. Saving a new default does not change workspaces or websites that already exist.

| Where | Meter | What it counts |
| --- | --- | --- |
| Workspace | `sites` | Websites on that workspace, including the first one |
| Website | `users` | Accounts that can use that website. Shared users count a membership as well as a home account |
| Website | `content` | Content rows, any status |
| Website | `content.<type>` | Content rows of that type, for example `content.post` |
| Website | `content.types` | Custom content types. Built-in Post and Page are not counted |
| Website | `media.files` | Media files |
| Website | `plugins` | Installed plugins |
| Website | `roles` | Custom roles. Creating roles also requires the feature to be on |
| Website | `media.bytes` | Media library bytes. The environment library cap still applies, and the smaller ceiling wins |
| Website | `files.count` | Private files plugins store with `ctx.files`, such as downloads |
| Website | `files.bytes` | Bytes of those private files |
| Website | `feature.ownStorage` | Whether the website may save its own private-file storage. Off removes Settings → Storage from that website (menu and page) and it uses the root site's storage. The root site always keeps the page |

Features also guard the matching API routes, so a key, an OAuth client or an
MCP tool gets the same `403` (`code: "feature_disabled"`, `meter` names the
feature) as the admin. The management API (`/api/manage/v1`) follows the same
switches as the admin API. Each switch is declared once, in the feature registry
(`apps/server/src/lib/tenancy/feature-registry.ts`), with its admin screens and
its admin and management API routes; the menu, one guard for the whole admin
API, the management API and MCP all read it. MCP and the assistant do not list
the tools of a feature that is off, so an agent never sees them. The menu and
`/api/auth/me` (`disabledPaths`, `disabledFeatures`) use the limit after the
`quota.effectiveLimit` filter, the same one the checks use:

| Feature | Admin API | Management API and MCP tools |
| --- | --- | --- |
| `feature.api` | API keys (`/api/api-keys`) | Every call with an API key or OAuth token, and MCP (`/api/mcp`), which runs on the management API. MCP also needs `feature.mcp` |
| `feature.comments` | `/api/comments`, comment rules, spam terms | `comments`, `comment-rules`, `comment-spam-terms`, `comment-spam-policy` |
| `feature.trash` | `/api/trash` | `trash` |
| `feature.emails` | `/api/emails` | `email-templates` |
| `feature.languages` | `/api/languages` | `languages` |
| `feature.redirects` | `/api/redirects`; the WordPress importer's redirect option | `redirects` |
| `feature.webhooks` | `/api/webhooks` | `webhooks` |
| `feature.plugins` | `/api/plugins` | `plugins` |
| `feature.permalinks` | `/api/settings/permalinks` | `permalinks` |
| `feature.tools` | The WordPress importer (`/api/import`) and static export (`/api/static-export`) | `static-export` |
| `feature.design` | Creating, changing and deleting menus (`/api/menus`); the WordPress importer counts menus but does not create them | Creating, changing and deleting `menus`. Reading menus stays open for the page builder |
| `feature.roles` | Creating roles | Creating `roles` |
| `feature.comments`, `feature.permalinks`, `feature.placeholders`, `feature.pwa` | Their settings (`/api/settings/comments`, `/permalinks`, `/placeholders`, `/pwa`) | |
| `feature.securityHeaders`, `feature.securityAdminPath`, `feature.customCode` | `/api/security/headers`, `/api/security/admin-path`, `/api/custom-code` | |
| `feature.responsiveImages` | Regenerating image sizes (`POST /api/media/regenerate`) | |
| `feature.ai` | The assistant and AI providers (`/api/ai`); its settings stay open so Settings → API can manage MCP | |
| `feature.cdn`, `feature.customDomains` | `/api/cdn`, `/api/domains` | |
| `feature.contentTypes` | Creating, changing and deleting content types (`/api/content-types`); reading them stays open for the editor | The same on `content-types` |
| `feature.taxonomies` | Creating, changing and deleting categories, tags and their terms (`/api/taxonomies`); the editor's category and tag picker is hidden | The same on `taxonomies` |
| `feature.themes` | The theme list, uploads and activation (`/api/themes`), but not the customizer, patterns or style tokens under it | |
| `feature.customizer` | The customizer (`/api/themes/customize`) and changes to templates, template parts, headers, error pages and saved versions (`/api/document-history`). Settings still reads the error pages | The same on `themes/customize`, `templates`, `template-parts`, `headers`, `error-pages` |
| `feature.widgets` | Changing widgets (`/api/widgets`) | Changing `widgets` |
| `feature.menus` | Changing menus (`/api/menus`), together with `feature.design` | Changing `menus` |
| `feature.patterns` | Changing patterns and reusable blocks (`/api/patterns`, `/api/reusable-blocks`), and the reusable block builder | Changing `patterns` and `reusable-blocks` |
| `feature.cookies` | The cookie banner (`/api/cookies`) | `cookies` |
| `feature.mail` | The Outgoing mail section of General settings: its fields are kept on save, and the test mail (`/api/settings/test-mail`) is refused. `feature.ownMail` still decides whether a sub-site may use its own mail settings at all | |
| `feature.mailLog` | The Email delivery log and suppressions (`/api/settings/email`) | |
| `feature.membership`, `feature.searchEngines`, `feature.reading` | Their section of General settings; their fields (`users_can_register` and `default_role`, `discourage_search_engines`, `posts_per_page`) keep their values on save, from the admin, the management API and the importer | |
| `feature.siteVisibility` | The Site visibility section: `site_public` keeps its value, and maintenance mode and the 500 page (`/api/error-pages`, `maintenance` and `500`) cannot be changed | Changing `maintenance` and `500` on `error-pages` |
| `feature.deleteWebsite` | Deleting the website from General settings (`/api/settings/delete-website`) | |
| `feature.dataRequests` | The Data requests screen and its API (`/api/privacy-requests/requests`, `/settings`). Members can no longer file a removal request from their account page; downloads and a user's **Personal data** export and removal stay | |

The General settings screen hides each switched-off section, the comment
sections included while `feature.comments` is off, and settings search leaves
their entries out. A section's fields keep the value they had: switching
Site visibility off does not take a website offline.

When a request falls under more than one switch, every one of them must be on:
changing a menu needs both `feature.design` and `feature.menus`. An admin screen
in the registry ending in `$` is that screen only, so turning off
`feature.themes` (`/admin/themes$`) hides the theme list and keeps the
customizer at `/admin/themes/customize`, which `feature.customizer` covers.

`feature.publicTheme` (Public website) switches off the site's themed pages
for visitors, for a site shown by a headless frontend instead. Every page,
archive, search, sitemap and preview link then answers the 404 page, uncached
and `noindex`, and exported static pages are not served either. Routes plugins
register stay open, so a plugin's own pages, such as a storefront, keep
working. Administrators and editors still see the site, so the page builder
preview works. `favicon.ico` and `robots.txt` stay. Switching it on or off
purges the site's pages at the CDN.

The admin server checks the same screens: a signed-in full page load of a
switched-off screen, such as a bookmark, is redirected to the admin home
instead of being rendered, as the app does after a click.

Each content type has a switch for its entries: `feature.pages`, `feature.posts`,
and `feature.contentType.<slug>` for every other type, such as
`feature.contentType.product`. Features lists them for each website and
Defaults for every type a website has. With a type switched off its entries
leave the content list and its type leaves the type pickers (`/api/content-types`),
and creating, changing, saving and publishing an entry of that type answers `403`
`feature_disabled`, from the admin, the management API, MCP and the WordPress
importer alike. `/api/auth/me` lists the type's switch in `disabledFeatures`.
The built-in Account and Sign-in types are listed for every website and workspace,
like Pages and Posts, as `feature.contentType.account` and `feature.contentType.auth`.
Off hides their layouts from the admin; the public account and sign-in pages keep working.

Plugins register their own meters with `ctx.quotas.register` and call `ctx.quotas.check` before they insert a row. The host does not count plugin tables, so the plugin passes `used`. `ctx.quotas.set` writes the same limits the operator edits and requires `platform:tenancy`. A subscription plugin uses that to apply a plan. Without a target it writes the plugin's own workspace or site; `ctx.quotas.set(key, limit, { siteId })` or `{ tenantId }` (and `ctx.quotas.get(key, target)`) reach another one, but only from the installation's root site, so a plugin on a hosted site cannot raise its own workspace's limits. `{ tenantId }` works for workspace meters; `{ siteId }` reaches a site meter on that site and a workspace meter through the site's workspace. `ctx.quotas.meters()` lists every meter with its owner. A subscription plugin can use these to give a workspace its limits while the subscription runs. The filter `quota.effectiveLimit` may lower a stored limit. It cannot raise one. The action `quota.updated` runs after a save. Both require `platform:tenancy` to listen. The same reads and writes are on `/api/manage/v1/tenants/:id/quotas` and `/api/manage/v1/sites/:id/quotas`.

A plugin that registers a website flag named `<plugin id>.enabled`, such as `justflows.acme.enabled`, gets a Features switch and can be added to a subscription plan. On, or never set, the website sees the plugin and can use it. Stored as off, that website's plugin list and admin pages for it disappear, activation is refused, its routes answer that it is turned off, its hooks and per-site jobs do not run there, its agent and public MCP tools are neither listed nor callable, its blocks render nothing, and its mail transport is not offered or used there. A handler registered for the whole installation (`{ network: true }`) still runs from the main site. A flag registered with `whenUnset: "off"` stays off until a plan or an operator turns it on.

## What Justflows does not operate

DNS for the platform's own domains, TLS certificates outside Bunny.net, subscriptions, and outbound email stay with the operator. A plugin can add paid plans. Justflows provisions the database you configure, and with Bunny.net it attaches custom domains, issues their certificates, and creates DNS zones for them.

## Storage accounting and caps

Root Diagnostics and Platform → Website show physical managed storage split
between local files and external S3-compatible storage (including OVH), and
between media, private files, and exports. Measurements include trash,
derivatives, local staging, immutable export objects, and retained private-file
copies. Logical media/private-file records are shown separately; they are not
physical storage bills. External totals cover managed site prefixes rather than
all unrelated objects in a provider account. Local totals cover the configured
uploads, private-file, and static-export folders, rather than database files,
application dependencies, or the whole server disk.

`GET /api/platform/sites?page=&pageSize=` lists the installation's sites one
page at a time with the total (platform operator only), and
`GET /api/platform/sites/:id/users` takes the same `page`, `pageSize`, `q` and
`role` as `/api/users`, with guests included.

`GET /api/diagnostics/storage` is installation-root administrator only.
`GET /api/platform/sites/:id/storage` uses the platform operator guard. Both
return a background measurement state and its latest report, including
`generatedAt`, local/external byte and file totals, category rows, `totalBytes`,
and `logicalBytes`. Dashboard snapshots are refreshed after one minute or
storage writes and survive only for the current process. They are a foundation
for billing integration, not a persisted billing history or invoice ledger.
Unknown measurements remain null, never zero.

Set **Total storage (local + external)** in a site's Limits, or in Platform
Defaults for new sites (`storage.bytes`, bytes in the API and MB in the UI).
Blank is unlimited. The total physical cap applies alongside media and private
file caps. Admission uses fresh inventory under a control-database `storage_quota_locks` row
lock, shared by workers and by media/private/export writers, not the dashboard
cache. Writes that need more room are refused; if required usage cannot be read,
a finite cap refuses growth. Existing data is kept if the limit is lowered.
Temporary staging and retained copies consume space too, so migrations, image
regeneration, S3 trash/restore moves, and exports need room for their intermediate or retained files.
Files written directly to disk or a bucket outside Justflows cannot be prevented
by application quotas; inventories include them when they fall within a managed
site namespace. Provider credentials need ListObjectsV2 permission for accurate
external measurements and finite-cap admission.
