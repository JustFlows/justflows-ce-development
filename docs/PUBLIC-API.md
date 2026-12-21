# Public content API

The public content API is the read-only surface for headless frontends:

- `/api/v1/*`: published content, content types, media, menus and search ([OpenAPI](../apps/server/src/lib/http/openapi-v1.ts), served at `/api/v1/openapi.json`)
- `/api/site/*`: site data the public pages use
- plugin routes registered with `publicApi: true` (see [Plugin routes](#plugin-routes))

It never returns drafts to anonymous callers. Content visibility rules still apply ([Content visibility](CONTENT_VISIBILITY.md)).

## Who may read it

Set this at **Admin → Settings → API → Public content API**. There are three modes:

| Mode | Who gets an answer | Everyone else |
| --- | --- | --- |
| **Off** (default) | Logged-in administrators and editors | `404 {"error":"Not found"}`, as if the routes did not exist |
| **Restricted** | Callers with a **read token**, from an allowed address if a list is set; staff sessions | The same `404` as Off |
| **Public** | Everyone | — |

Changes take effect on the next request, with no restart. Each change is written to the audit log: `public_api.mode_changed` and `public_api.toggled` (off ↔ on), `public_api.allowed_ips_changed`, `public_api.allowed_origins_changed` and `public_api.rate_limit_changed`.

Sites from before this setting keep their state: a site whose switch was on is **Public**, any other site is **Off**. The old on/off value (`public_api_enabled`) is still read and written for older clients. Switching it on never turns a **Restricted** API into a public one.

## Restricted mode

Use it when a separate frontend reads the API from its own server and nobody else should. Examples: a storefront that must not be scraped, or content you may show on your own pages but not pass on.

1. Create a key under **Admin → Settings → API → Create key**:
   - capability `content:read`;
   - no content type, language or owner limit (those scopes cannot be enforced on the public routes, so a key with one is refused). A site scope is fine.
2. The secret (`jfk_…`) is shown once. Store it as a server-side environment variable of the frontend.
3. Send it on every request:

   ```http
   GET /api/v1/menus HTTP/1.1
   Authorization: Bearer jfk_…
   ```

4. Optionally list the frontend server's outgoing addresses under **Addresses read tokens may be used from**. Use single addresses or CIDR ranges, IPv4 or IPv6 (`203.0.113.7`, `198.51.100.0/24`, `2001:db8::/32`). The client address is the one `TRUST_PROXY` resolves, so behind a CDN or proxy, set that up first ([Secure self-hosting](SELF-HOSTING-SECURITY.md)).

A token is refused when any of these applies:

- it is unknown, revoked or expired;
- it belongs to another site;
- its owner no longer holds `content:read`;
- the plan does not include API access;
- it has an unenforceable scope;
- the request comes from an address its own list or the site's list does not allow;
- a browser sends it from an origin its own list does not allow.

Refusals are audited as `apikey.auth_failed`. The caller always gets the same `404`, so the response never tells it whether the API exists or why it was refused.

The key's other lists still apply: its own allowed addresses (single addresses or CIDR ranges) and allowed origins. The management API switch does not affect read tokens.

Keep the token on a server. A token in a browser bundle can be copied by anyone who opens the page.

A [frontend client](AUTH.md#headless-frontends-frontend-clients) key, which also signs shoppers in for a headless storefront, works as a read token too. Its allowed addresses are checked against the frontend server, never against the shopper address it forwards.

## Rate limits

- Anonymous callers (Public mode): 120 requests a minute per address.
- Read tokens: per token, not per address. A frontend server sends all its visitors' requests from one address, so a per-address limit would throttle the whole site. The ceiling is the key's own **rate limit**, else **Requests per minute per read token** (default 600).

Over the limit, the answer is `429` with `Retry-After: 60`.

## CORS

With no **Browser origins** listed, every origin may read (`Access-Control-Allow-Origin: *`, no credentials). With a list, only those origins get the header, with `Vary: Origin`.

CORS is not access control. Only browsers send `Origin`, and any other client can set it to anything. To keep the API from everyone but your frontend, use **Restricted**.

## Plugin routes

A plugin can put a read-only route behind the same policy (SDK `PluginHttpRouteOptions.publicApi`):

```ts
ctx.http.get("v1/products", handler, { publicApi: true, structuredErrors: true });
```

Such a route then behaves like the host's own public API:

- It answers the same `404` when the caller may not read it (in `{ error: { code: "not_found" } }` form with `structuredErrors`).
- It gets the same CORS headers.
- It counts against the same per-token or per-address limit, on top of the route's own `rateLimit`.
- A request admitted by a read token reaches the handler as anonymous (`req.session` is `null`); the token is not a management key there.

Only GET routes can use it, and not together with `network` or `mcp`. Browser preflight (`OPTIONS`) is not answered on plugin routes, so call them from a server. Older hosts ignore the option, so the route stays public there.

## Also see

- [Federated management API](FEDERATED-API.md): API keys and the write API
- [Content visibility](CONTENT_VISIBILITY.md): rules that hide entries from some visitors
- [Edge protection](EDGE-PROTECTION.md): locking the origin to the CDN
