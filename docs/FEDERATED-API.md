# Federated management API

Justflows can be operated headlessly over HTTP — as the content and workflow
backend for a separate application, a CI pipeline, a CLI, or another service.
The **federated management API** is one versioned surface, `/api/manage/v1`,
that covers the same operations the administration UI performs, authenticated by
revocable **API keys** whose capabilities and scope the operator chooses per
key. "Federated" means one unified, discoverable surface over every internal
feature — not cross-install federation.

This is separate from:

- `/api/v1` — the read-only [public content API](PUBLIC-API.md) for headless
  frontends: off, public, or restricted to read tokens (keys holding
  `content:read`), set at Admin → Settings → API.
- `/api/*` — the session-cookie API the admin SPA drives (CSRF-guarded, browser
  only).

## Enabling it

The whole surface is **off by default**. Turn it on at **Admin → Settings →
API** with the master switch. That page hosts both HTTP-API switches — the
read-only public-content API (`/api/v1`) and this management API — as separate
controls. Toggling either takes effect immediately, no restart. While the
management switch is off, every key-authenticated request is refused regardless
of the key.

## API keys

Create, name, list, rotate and revoke keys at **Admin → Settings → API**.

- The secret is shown **once**, at creation or rotation. Only a SHA-256 hash is
  stored. The token carries a visible prefix (`jfk_…`) so it stays identifiable
  in logs and lists.
- Each key has: an owner, an explicit **capability set** (never broader than the
  creating administrator's own capabilities at creation time), optional
  **scope** (content type, locale, ownership), optional **expiry**, and optional
  **allowed-IP / allowed-origin** lists. Allowed IPs take single addresses or
  CIDR ranges, IPv4 or IPv6 (`198.51.100.0/24`, `2001:db8::/32`).
- Keys record `created`, `last used`, `expires` and a request counter.
- Revocation and expiry take effect **immediately**, without a restart.
- A key marked **Frontend client** signs shoppers in for a headless frontend
  ([Headless frontends](AUTH.md#headless-frontends-frontend-clients)). It is
  never a management key: this API and MCP refuse it.
- Every create / rotate / revoke and every authentication failure is written to
  the audit log with the key id — never the secret.

### Authentication

Present the key as a bearer token:

```
Authorization: Bearer jfk_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
```

A key-authenticated request resolves to a synthetic session whose capabilities
are the key's, never the owner's full role. **On every request** the effective
set is re-computed as `key capabilities ∩ the owner's current capabilities`, and
scope is enforced on every read and write — so revoking the owner's access, or
narrowing their role, also neuters their keys. Failed authentication returns a
generic `401` / `403` and never reveals whether a key exists, is expired, or is
out of scope.

CSRF is **not** required for key-authenticated requests (there is no ambient
credential). Cookie auth on these routes still requires it.

On a hosted website, the plan's features apply here as in the admin. Without
**API** on the plan, every key and OAuth call answers `403` with
`code: "feature_disabled"`. Operations that belong to a feature that is off
(comments, redirects, webhooks, languages, plugins, static export, menu changes
and others) answer the same way; see
[Multi-site: Limits](MULTISITE.md#limits) for the full list.

## The surface

| Area | Routes | Capability |
| --- | --- | --- |
| Content | `GET/POST /content`, `GET/PATCH/DELETE /content/{id}`, `POST /content/{id}/publish` · `/unpublish`, `PUT /content/{id}/schedule`, `GET /content/{id}/revisions[/{revisionId}]` | `content:read` / `create` / `update` / `publish` / `delete` / `revisions:read` |
| Media | `GET /media`, `GET /media/{id}`, `POST /media` (multipart, field `file`), `DELETE /media/{id}` | `media:read` / `upload` / `delete` |
| Comments | `GET /comments`, `PATCH /comments` (bulk), `PATCH /comments/{id}`, `POST /comments/{id}/reply`, `DELETE /comments` | `comments:moderate` |
| Comment spam policy | `GET/POST /comment-rules`, `DELETE /comment-rules/{id}`, `GET/POST /comment-spam-terms`, `DELETE /comment-spam-terms/{id}`, `GET/PATCH /comment-spam-policy` | `comments:rules:manage` |
| Menus | `GET/POST /menus`, `GET/PUT/DELETE /menus/{slug}` | `design:read` / `design:manage` |
| Content types | `GET/POST /content-types`, `GET/PATCH/DELETE /content-types/{slug}` | `content:read` / `settings:manage` |
| Taxonomies | `GET/POST /taxonomies`, `PATCH/DELETE /taxonomies/{slug}` | `content:read` / `settings:manage` |
| Accessibility checks | `GET /content/{id}/accessibility`, `GET /template-parts/{part}/accessibility`, `GET /templates/{slug}/accessibility` (optional `version=draft\|published`, `lang`) | `content:read` for entries (with the entry's scope check), `design:read` for template parts and templates |
| Terms | `GET/POST /taxonomies/{slug}/terms`, `PATCH/DELETE /taxonomies/{slug}/terms/{id}`, `GET/PUT /content/{id}/terms` | `content:read` / `content:publish` / `content:update` (entry terms) |
| Users & roles | `GET/POST /users`, `GET/PATCH/DELETE /users/{id}`, `GET/POST /roles`, `PATCH/DELETE /roles/{id}` | `users:read` / `users:manage` |
| Settings | `GET/PATCH /settings` | `settings:read` / `settings:manage` |
| Languages | `GET/POST /languages`, `PATCH/DELETE /languages/{id}` | `settings:read` / `settings:manage` |
| Redirects | `GET/POST /redirects`, `PUT /redirects/{id}` | `settings:read` / `settings:manage` |
| Plugins | `GET /plugins`, `POST /plugins/{id}/activate` · `/deactivate` | `plugins:read` / `plugins:activate` |
| Themes | `GET /themes`, `POST /themes/{id}/activate`, `GET/PATCH/DELETE /themes/customize` | `themes:read` / `themes:activate` / `design:read` / `design:manage` |
| Header and footer | `GET/PUT /headers`, `GET /headers/options`, `GET/PUT /template-parts/{part}`, `PUT /content/{id}/header-ref` | `design:read` / `design:manage` / `content:update` |
| Templates and patterns | `GET/PUT/DELETE /templates/{slug}`, `GET/PUT /reusable-blocks`, `GET/PUT/DELETE /patterns` | `design:read` / `design:manage` |
| Permalinks, cookies, trash, email | `GET/PUT /permalinks`, `GET/PUT /cookies`, `GET /trash`, `POST /trash/restore`, `DELETE /trash`, `GET/PUT /email-templates` | `settings:read` / `settings:manage` / `content:delete` / `site:admin` / `email-templates:read` / `email-templates:manage` |
| Cache | `GET /cache/stats`, `POST /cache/clear` | `settings:read` / `settings:manage` |
| Static export | `GET /static-export`, `POST /static-export/run` · `/clear` | `settings:read` / `settings:manage` |
| Diagnostics / health | `GET /diagnostics`, `GET /health` | `site:admin` / (any key) |

Design routes (headers, template parts, templates, widgets, menus, reusable blocks, patterns, style presets and global styles) need `design:read` or `design:manage`. Keys created before those capabilities existed keep working: `content:read` on a key counts as `design:read` and `settings:manage` as `design:manage`, as long as the key's owner holds the design capability.

Each operation reuses the existing service layer and the same capability check
as its cookie-authenticated counterpart — no parallel business logic, no
capability bypass.

### Envelope

- **List** responses are `{ data: [...], page: { limit, cursor, nextCursor,
  total } }`. Pass `?limit=` and `?cursor=` (opaque, from `nextCursor`).
- **Errors** are `{ "error": "..." }`.
- Rate-limited requests return `429` with `Retry-After`.
- GETs return an `ETag`; send `If-None-Match` for a conditional `304`.
- Write methods are reachable only by key auth and same-origin cookie sessions —
  never through wildcard CORS. Authenticated routes echo only explicitly allowed
  origins (per-key `allowedOrigins` plus the global list) and never combine `*`
  with credentials.

### Rate limits

Every key-authenticated route is limited per key **and** per IP. The ceiling is
the key's own `rateLimitPerMin` when set, otherwise the global
`manage_api_rate_limit` (default 120/min). Filesystem-touching routes (media
upload, plugin/theme activation, static export) carry an additional limiter.

## Events and webhooks

- `GET /api/manage/v1/events` — the event catalog, with payload schemas. These
  are the same names a webhook endpoint subscribes to; every delivery is the
  envelope `{ id, event, createdAt, data }`.
- A key with `settings:manage` manages **its own** webhook endpoints:
  `GET/POST /webhooks`, `PUT/DELETE /webhooks/{id}`,
  `POST /webhooks/{id}/rotate-secret`. Rows a key registers are tagged with the
  key id; it can neither see nor change endpoints created by another key or by
  an administrator. See [Webhooks](WEBHOOKS.md) for signing and retries.

**In-process hooks (actions / gates / filters) are not exposed over HTTP** —
that stays a plugin concern. HTTP integrations *observe* via webhook events and
*act* via this API.

## AI agents (MCP)

The same operations are available to AI agents over MCP at `/api/mcp`, as
tools generated from this API with the same capability checks. API keys work
there unchanged; hosted connectors (claude.ai, ChatGPT) use OAuth 2.1, and an
OAuth access token bound to `/api/manage/v1` is also accepted here. See
[Bring your own AI](AI.md).

## Discoverability

`GET /api/manage/v1/openapi.json` is the OpenAPI 3.1 document for the whole
authenticated surface. It declares the `bearerAuth` scheme and notes the
capability each operation requires (`x-required-capability`). Plugins that
register routes extend it through the `openapi.document` filter, exactly as for
`/api/v1`.

## Publishing schedules

`PUT /content/{id}/schedule` requires both scoped `content:publish` and
`content:update`. Send nullable ISO-offset `publishOn` and `unpublishOn` dates
plus the current `expectedVersion`; both dates `null` cancel the schedule.
Content responses expose those dates, and `status=scheduled` listing includes
live entries with scheduled revisions or expiry. See
[Scheduled publishing](SCHEDULING.md#http-contract) for validation and examples.
