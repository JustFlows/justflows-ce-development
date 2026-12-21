# Diagnostics and debug mode

Admin → Settings → Developer → Diagnostics is restricted to administrators and is never
publicly cacheable. It reports sanitized runtime, database, cache, extension,
hook, job, request-trace, and recent-error information. Under **Services** it
also shows whether the app runs behind LiteSpeed (and how that was detected) and
whether LiteSpeed Cache is on; see [Cache](CACHE.md#litespeed--openlitespeed-lscache).
Support bundles contain
the same previewed data and never include environment values, request bodies,
uploads, credentials, or database contents.

Enable developer debug mode from the page for a four-hour window, or configure
`JF_DEBUG=true` with an ISO timestamp in `JF_DEBUG_EXPIRES_AT`. On production
sites the admin displays a persistent warning. The public debug toolbar is shown
only to authenticated administrators; anonymous callers continue to receive
safe errors without stack traces.

## Test services

The Diagnostics page can run bounded checks for **database**, **cache**,
**jobs**, **email**, and **storage** without exposing credentials or customer
data. The email check sends a real test message to the site's configured admin
address using the transport configured in Settings → Email. The storage check
writes, reads, and deletes a small probe file in the configured uploads
directory (`STORAGE_LOCAL_PATH`, local disk by default) and never touches
existing media.

## Reproduce from the server host

```bash
justflows status
justflows health
justflows cache clear
justflows db migrate
```

Copy these with the "Copy" button on the Diagnostics page, or the block above.
Set `ADMIN_URL` when the admin server is not at `http://localhost:3001`. Copy the
`X-Request-Id` response header when reporting a failing request, then use the
request ID to locate its trace in Admin → Settings → Developer → Diagnostics.

## Plugin errors

Plugin errors are captured by the host. Plugins do not opt in and cannot opt
out. Each entry appears under Recent errors with the context `plugin:<id>`:

- every `ctx.logger.error(message, { error })` call — the message becomes the
  context and `error` the recorded message;
- every exception or rejection thrown by a plugin hook handler (gate aborts
  excluded), which the hooks registry still counts toward auto-disable;
- every plugin HTTP route that throws, which also returns the `requestId`.

Entries are redacted like every other diagnostic. Log with
`ctx.logger.error` when you catch an unexpected failure; do not swallow it or
write it with `console.error`, or it will not reach Diagnostics.

## Publish a plugin health check

Declare `diagnostics:publish` in the plugin manifest, then register a read-only
check during activation:

```ts
const unregister = ctx.diagnostics.register({
  id: "provider",
  label: "Provider connection",
  async run() {
    const configured = await ctx.secrets.has("apiKey");
    return configured
      ? { status: "ok", summary: "Provider credentials are configured" }
      : { status: "warning", summary: "Provider credentials are not configured" };
  },
});
```

Check IDs are namespaced by plugin, execution is time-bounded by the host, and
returned details are recursively redacted before display or export. Checks must
not return credentials, personal data, raw provider responses, or another
plugin's data. Registrations are removed automatically when the plugin is
deactivated; the returned function supports earlier cleanup.

Diagnostics opens on the main site only, so a check normally reports the main
site's state. For per-site state an operator must see, such as data
migrations, add `allSites: true` (SDK 1.12.0):

```ts
ctx.diagnostics.register({
  id: "migrations",
  label: "Data migrations",
  allSites: true,
  async run() {
    /* Runs in each site's context: ctx reads that site's data. */
    return { status: "ok", summary: "All migrations applied" };
  },
});
```

The host runs the check on every site where the plugin is active, one site at
a time, with 5 seconds per site and 25 seconds in all. Diagnostics shows one
result:

- every site fine: the sites' own summary when they agree, with the number of
  sites ("All migrations applied on all 11 sites"), else "OK";
- a site with a warning or error: the worst status, and the first such site
  by its address with its summary ("shop.example.com: … (and 2 more of 11
  sites)"); the details list each site with a problem (up to 25), and how many
  sites were checked;
- sites not reached in time: counted as not checked, which makes the result a
  warning.

A site that throws or times out counts as an error. Older hosts ignore
`allSites` and run the check for the main site only.
