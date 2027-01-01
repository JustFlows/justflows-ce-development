# Sign-in and password pages

Every sign-in flow exists twice, once for each audience:

| Flow            | Members (site visitors, customers)          | Staff (anyone who uses the admin)    |
| --------------- | ------------------------------------------- | ------------------------------------ |
| Sign in         | `/login`                                    | `<admin path>/login`                 |
| Create account  | `/register`                                 | none (staff are invited)             |
| Forgot password | `/forgot-password`                          | `<admin path>/forgot-password`       |
| Reset password  | `/reset-password`                           | `<admin path>/reset-password`        |
| Design          | the site's theme, edited in the page builder | the Justflows admin design          |

`<admin path>` is `/admin` until it is moved under **Settings → Security → Admin URL**.
Once it is moved, `/admin/login` and the other `/admin/*` pages answer 404 like
the rest of the old admin address. The member pages never link to or name the
admin path.

"Staff" means any account that lands in the admin after signing in: a role
with any capability beyond reading content and the member capabilities plugins
mark as `member` (see [member capabilities](PERMISSIONS.md#member-capabilities-sdk-1120)).
Subscribers, plugin roles such as a customer role, and workspace owners on the
installation's root site are members. The same test decides admin access,
where an account lands after signing in, the sign-in link in invitations, and
which accounts a frontend client may register and sign in.

## The server enforces the split

Hiding a page is not enough on its own, because every form posts to the same
API (`/api/auth/login`, `/api/auth/password/*`). Each request therefore names
the surface it came from: the admin pages send `adminPath`, read from their own
URL, and the member pages send nothing. A request counts as admin only when
`adminPath` matches the configured path exactly.

- **Sign in.** A staff account on the member page gets exactly the answer a
  wrong password gets: the same status, the same body, the same delay. It comes
  before any two-factor prompt, so nothing confirms that the password was right
  or that the account is staff. This holds on the default `/admin` path too.
  The attempt is recorded in the audit log as `auth.login_failed`. An address
  with no account, or an account without a password, still goes through the
  full password hashing, so the time a sign-in takes does not show which
  addresses have accounts.
- **Forgot password.** The member page never mails a staff account, and the
  admin page never mails a member. Either way the reply is the usual "if an
  account exists, a link is on its way". A staff link points to
  `<admin path>/reset-password`, so the hidden path only reaches its own owner.
- **Reset password.** A token only works on the page it was mailed for. On the
  other surface, checking or redeeming it reports an invalid link.
- **Register.** Members only. When the default role for new registrations is a
  staff role, the response still never contains a moved admin path. The request
  has to carry the single-use token from the current registration form. A
  filled honeypot is refused the same way. When Settings → Discussion has a
  CAPTCHA provider, site key and secret, the form shows that widget and the
  request must include a token that provider accepts. A script that posts the
  API directly, reuses a token, or fails the CAPTCHA is refused: no account is
  created and the new-user email is not sent. People still register at
  `/register`, where the form asks for the password twice and stops before
  sending when the two do not match.
- **Confirm the email.** Optional, off by default: see
  [Members confirm their email](#members-confirm-their-email).

Unauthenticated visits to the admin redirect to `<admin path>/login`, never to
`/login`. Signing out of the admin returns to the same page. Staff invitation
emails link to `<admin path>/login`; member invitations link to `/login`.


## Sign-in limits

Only failed sign-ins count ([#416](https://github.com/JustFlows/justflows-ce/issues/416)): an unknown account, a wrong password, a staff account outside the admin sign-in, a wrong second-factor code or recovery code, and a refused passkey. People who share an address (an office, a mobile carrier's NAT, the shoppers of a frontend client) never use up each other's limit by signing in correctly.

- **Per address:** 50 failed sign-ins in 15 minutes, across accounts. Password and passkey sign-ins share it.
- **Per account:** 10 failed sign-ins in 15 minutes, from any address. A successful sign-in clears the account's count.
- Each window that is used up makes the next one longer (up to 8 times), and the answer carries `Retry-After`.
- An attempt takes its slot before the password is checked and gives it back when it did not fail (a second-factor prompt, an unconfirmed email, a server error), so a burst of parallel guesses cannot pass the check together.
- A coarse ceiling of 100 sign-in requests per address in 15 minutes stays in front of both.

For a frontend client the address is the shopper's (`X-Justflows-Shopper-IP`), so each shopper has their own per-address limit.
## While the site is offline or in maintenance

When the site is in maintenance mode or not yet public (Settings → Site
visibility), only the staff surface stays open, so staff can still sign in and
work on the site:

- `/login`, `/register`, `/forgot-password` and `/reset-password` show the same
  maintenance or under-construction page as the rest of the site, including the
  plain fallback form. If the check itself fails, they answer 503 rather than
  show a form.
- The member side of the API (`/api/auth/login`, `/register`,
  `/password/forgot`, `/password/reset/verify` and `/password/reset` without
  the admin path) answers `503` with one message for every request, before any
  account is looked up.
- Account pages close too. As everywhere else on a closed site, signed-in
  administrators and editors can still view them.
- `<admin path>/login`, `/forgot-password` and `/reset-password`, and API
  requests that name the admin path, work as usual.
- The anonymous public content API answers `404` while the site is not public
  and `503` during maintenance; signed-in administrators and editors keep
  access.
- The management API (`/api/manage/v1`) and MCP (`/api/mcp`) stay available.
  They are staff tools behind API keys or OAuth tokens that staff issue,
  limited to their owner's capabilities, so they belong with the admin and
  keep scripts, deploys and AI agents working while the site is closed.

## One session for both

The pages are separate, but the session is not. `jf_session` is a single
host-wide cookie, so signing in on either surface signs you in on both: staff
signed in at the admin are signed in on the site, and signing out anywhere
signs out everywhere.

- `/login`, `/register` and `/forgot-password` redirect a signed-in visitor to
  their account page (`/account`, or the published account page's URL). A
  `next=/oauth/consent?…` sign-in link continues to the consent screen instead.
  `/reset-password` stays open, because a reset link can be opened while signed
  in. An editor previewing these pages with `?preview=1` still sees them.
- Public pages come from a shared cache, so the server renders signed-out links
  for everyone. `/js/site-session.js` fixes them up in the browser for a
  signed-in visitor, wherever they appear (menu items, the header's sign-in
  buttons, footer or content): a link to `/login` or `/<locale>/login` becomes
  **My account**, a link to `/register` is removed together with its menu item,
  and the header's sign-in widget also gets **Sign out**.
- The script only runs its check when the readable `jf_signed_in=1` cookie is
  present. That cookie is set and cleared with the session and carries no
  identity; it only saves anonymous visitors a request. The check is
  `GET /api/auth/status`, which returns `{ signedIn, email, accountUrl }` or
  `{ signedIn: false }`, never a 401, never a role or the admin address, and
  clears a stale hint.

## Member pages (theme)

The built-in `auth` content type holds the member pages. Each site gets four
published pages with the slugs `login`, `register`, `forgot-password` and
`reset-password`. They are served at those fixed paths and edited under
Content → Sign-in with the normal page builder. They use the site's theme,
header, footer and styles. Theme template selection checks `auth-<slug>`,
`auth`, `page-<slug>` and `page` before the generic fallbacks.

Each page carries an **Account form** block (`core.auth-form`). Its **Form**
setting chooses sign in, create account, forgot password or reset password, and
**Show links** toggles links to the other member pages. Links appear only for
flows the site has switched on under Settings. When registration or password
reset is off, the block shows a short notice instead of the form. The block
renders a real form only on `auth` pages; anywhere else it stays an inert
placeholder. One form is rendered per page.

The create account form asks for a name (optional), username, email, password
and **Confirm password**. The reset password form asks for the new password
twice. Both forms need at least 12 characters and stop with "The passwords do
not match." before anything is sent when the two entries differ.

`/js/auth.js` and `/css/auth.css` are added to these pages only. The script
strips a reset token from the address bar before anything else runs.

### Privacy

`auth` pages are public, but they carry a CSRF cookie and credential forms, so
the content type always:

- sends `private, no-store` to browsers, `no-store` to CDNs, and
  `noindex, nofollow`;
- stays out of the page cache, public content APIs (including preview), search,
  sitemaps, permalink archives, static export, comments and taxonomies.

The reset page also sends `Referrer-Policy: no-referrer`. Page fields, themes
and plugin settings cannot weaken these rules, and the type has no
Cache-Control override.

### Installation and upgrades

Fresh installations and workspace sites seed the four pages in their default
locale. An existing site gets any missing page the first time one of the four
URLs is opened, or when its content types are next loaded. Seeding never
replaces a page that already exists under one of those slugs in any state:
customized, draft or trashed.

If a page is missing, unpublished or trashed, or its slug has been changed, its
URL falls back to the plain built-in form. That form uses the same member-only
rules. Only the default language is served at these paths.

## Staff pages (admin)

The staff pages are part of the admin app and use its design. They are served
only behind the admin path rewrite, with `private, no-store`,
`CDN-Cache-Control: no-store`, `noindex, nofollow` and
`Referrer-Policy: same-origin` (`no-referrer` on the reset page). Because they
are bare documents with no admin data embedded, the app reads the admin base
path from the page's own URL. There is no staff registration page:
`<admin path>/register` redirects to the staff sign-in.

On the installation's root site, the account page's **Admin sign-in** link for
each owned site goes through
`GET /api/account/workspaces/:id/sites/:siteId/admin-sign-in`. That endpoint
checks ownership, looks up that site's own admin path, and redirects, so the
path is never written into the page.

## Passkeys

Staff add passkeys under **Settings → People & roles → Your account**, and members add them on the
account page. A passkey can be a synced passkey (iCloud Keychain, Google Password
Manager, a password manager), a device-bound one (Windows Hello, Touch ID), or a
hardware security key. Adding or removing a passkey asks for the current
password, so a borrowed session cannot add a way in that outlasts a password
change. The account's first passkey creates ten recovery codes, which are shown
once.

There are two ways to sign in with one:

- **Passwordless.** "Sign in with a passkey" on either sign-in page, or the
  passkey offered in the email field's autofill. The passkey names the account,
  and it must verify a PIN or biometric. A staff passkey used outside the admin
  path gets the same refusal as an unknown passkey.
- **As a second factor.** Once an account has a passkey, signing in with a
  password also asks for the passkey, an authenticator code, or a recovery code.

**Settings → Security → Passkeys** sets the policy for each site:

| Setting | Effect |
| --- | --- |
| Allow (default) | The role may add passkeys and sign in with them. |
| Require | The role must add a passkey. An account without one is sent to add it straight after signing in, and until it has one the server refuses every admin API except adding a passkey or authenticator, changing the password, managing sessions, and signing out (`403`, `passkey_enrollment_required`). Once it has one, a password and an authenticator code are no longer enough. A recovery code still works. The last passkey cannot be removed. |
| Disallow | The role cannot add passkeys, and existing ones are not accepted. |
| User verification | `Preferred` (default) or `Required`. Passwordless sign-in always requires it. |
| Attestation | `None` (default) does not ask which device made the passkey. `Direct` verifies `packed` and `fido-u2f` statements and enables an AAGUID allow-list. Certificates are not checked against the FIDO Metadata Service, so the list filters by model but does not prove the model. Synced passkeys carry no attestation, so they cannot pass the list. |
| RP ID and extra origins | By default the RP ID is the hostname the site is served on, and only that origin is accepted. A parent domain lets passkeys work across its subdomains. A passkey only works for the RP ID it was created for, so changing it orphans existing passkeys. |

Behind a reverse proxy, the RP ID and origin come from `X-Forwarded-Host` and
`X-Forwarded-Proto`, which are only trusted from addresses in `TRUST_PROXY`. If
these are wrong, passkey ceremonies fail with an origin or RP error.

Every passkey is verified on the server with Node's built-in crypto. ES256,
EdDSA and RS256 are accepted. Each challenge is stored, expires after five
minutes, and is accepted once. A signature counter that goes backwards is
refused. Registration, sign-in, rename, removal, recovery-code regeneration and
policy changes are all written to the audit log. Every passkey endpoint is rate
limited.

**A lost passkey.** Remove it from the account page. By default that signs out
every other device. To sign in without it, use the password with a recovery
code. If the password is lost too, reset it by email first, because a reset
never signs anyone in. If the recovery codes are gone as well, an administrator
can remove the account's passkeys, authenticator app and recovery codes from
**Settings → People & roles → Edit user → Sign-in factors**. That also signs the account out
everywhere.

The default `Permissions-Policy` allows `publickey-credentials-get` for the site
itself. A policy saved with the old shipped value, which blocked it, is read as
the new default. An edited policy that still blocks it stops passkey sign-in.

## Required second factor

**Settings → Security → Sign-in** lists the roles that must use a second factor: an
authenticator app or a passkey. The Security page's **Signing in** card has one
switch for the common case, **Two-step sign in for staff**: it requires a
second factor for every staff role (administrator, editor, author, contributor)
and leaves other roles as they are, after a warning to check your own account
first. When only some staff roles are covered, the card names them. The server enforces it. An account in such a
role without either can still sign in, but every admin API except `GET
/api/auth/me` and the ones under `/api/auth/2fa`, `/api/auth/passkeys`,
`/api/auth/password`, `/api/auth/sessions`, `/api/auth/identities` and
`/api/auth/logout` answers `403` with the code `mfa_enrollment_required`. The
admin shows a banner that links to **Settings → People & roles → Your account**. While the
policy covers the role, the account's last factor cannot be removed: turning off
the authenticator app needs a passkey, and removing the last passkey needs the
app. The policy is stored per site (`security.mfa`) and changes are audited as
`security.mfa_policy_changed`.

## Single sign-on (OpenID Connect)

Staff can sign in through an OpenID Connect identity provider, such as Microsoft
Entra ID, Google Workspace, Okta, Keycloak or Authentik. Add up to five under
**Settings → Security → Sign-in** with the provider's issuer URL, client ID and client
secret, and register the redirect URI shown there with the provider
(`https://<site>/api/auth/oidc/<id>/callback`). Each enabled provider appears as
a "Continue with …" button on the staff sign-in page only. The issuer must use
https. The client secret is encrypted with `APP_SECRET`, never shown again, and
kept when the field is left blank, unless the issuer or client ID changed: then
enter the secret again.

The sign-in uses the Authorization Code flow with PKCE (S256), a random state
and a random nonce, held in a signed cookie for ten minutes. The ID token's
signature, issuer, audience, expiry and nonce are checked against the provider's
published keys.

**Only existing accounts are signed in. Nobody is created.** The account is
found by the provider's stable subject once linked. The first time, it is found
by the email address in the ID token, which must be marked verified
(`email_verified`) and, when **Allowed email domains** is set, be in one of
them. That links the subject to the account (`auth.identity_linked`), so a later
change of address at the provider does not lose access, and a new person who
gets an old address is not let in. Linked identities are listed under
**Settings → People & roles → Your account**, where they can be unlinked. Password sign-in keeps
working, which is the way back in when the provider is down.

**Second factors.** A provider sign-in counts as two-factor only when the ID
token proves it: an `amr` value in the provider's list (`mfa`, `otp`, `hwk`,
`swk`, `sc` by default) or an `acr` value you list. Otherwise, an account that
has its own authenticator app or passkey here is asked for it after returning
from the provider, before a session is created. An account without one signs in
with the provider alone, and the MFA policy above still applies to it.

Every failure goes back to the sign-in page with a general message and is
audited as `auth.login_failed` with the reason. Changes to providers are audited
as `security.oidc_providers_changed`. For local testing only, `JF_OIDC_ALLOW_HTTP=1`
allows a plain-http issuer outside production.

## Single sign-on (SAML 2.0)

Staff can also sign in through a SAML 2.0 identity provider, such as AD FS,
Shibboleth, or an older Okta or Entra configuration that does not offer OpenID
Connect. Add up to five under **Settings → Security → Sign-in**. Give the
provider the metadata URL shown there (`https://<site>/api/auth/saml/<id>/metadata`):
it carries this site's entity id, the address the provider posts the response
to, and the certificate this site signs its request with. Paste the provider's
metadata XML, choose the file, or give its https address. The entity id, sign-in
URL and signing certificate are taken from that document.

Each enabled provider appears as a "Continue with …" button on the staff sign-in
page only. The sign-in URL must use https. The response must carry a signature
on the assertion or on the response itself. The audience, the recipient, and
the destination have to be this site. `NotBefore` and `NotOnOrAfter` are checked
with a few seconds of clock skew. `InResponseTo` must be a request this site
just sent, and each assertion can be used once. A document that declares its
own entities is refused. The request id and the assertion id are kept until
they expire (`saml_replay`).

**Only existing accounts are signed in. Nobody is created.** The account is
found by the provider's NameID once linked. The first time, it is found by the
email address in the signed assertion and, when **Allowed email domains** is
set, that address must be in one of them. That links the NameID to the account
(`auth.identity_linked`). Linked identities are listed under **Settings →
People & roles → Your account**, where they can be unlinked. Password sign-in
keeps working, which is the way back in when the provider is down.

**Second factors.** A SAML sign-in counts as two-factor only when
`AuthnContextClassRef` is one of the values listed for that provider (the
REFEDS MFA profile and the standard mobile and token classes, unless you change
the list). Otherwise, an account that has its own authenticator app or passkey
here is asked for it after returning from the provider, before a session is
created.

Every failure goes back to the sign-in page with a general message and is
audited as `auth.login_failed` with the reason. Changes to providers are audited
as `security.saml_providers_changed`. For local testing only,
`JF_SAML_ALLOW_HTTP=1` allows a plain-http sign-in URL outside production.

## Social sign-in for members

Members can sign in on the site's own pages with an account they already have
at Google or Apple. Turn each on under **Settings → Security → Sign-in →
Social sign-in for members** and register the redirect URI shown there with the
provider (`https://<site>/api/auth/oidc/social/google/callback`, or `.../apple/callback`):

- **Google**: the client ID and client secret of an OAuth client of the type
  "Web application".
- **Apple**: the Services ID, your team ID, and the key ID and private key
  (`.p8`) of a Sign in with Apple key. The site signs Apple's client secret
  with that key itself (ES256, valid for one day), so there is no secret to renew.

Secrets and the key are encrypted with `APP_SECRET`, never shown again, and kept
when the field is left blank. A provider cannot be switched on before its
credentials are complete. Settings are per site (`members.socialLogin`); changes
are audited as `security.social_sign_in_changed`.

Each provider that is on shows a "Continue with …" button on the member sign-in
page, and on the registration page when **Create a member account on first
sign-in** is on. The buttons need script; without it the page shows only the
password form. The flow is the one single sign-on uses (Authorization Code with
PKCE, state and nonce, ID token checks). Apple answers with a form post from its
own site, so the flow cookie is `SameSite=None; Secure` on https and the
callback skips the CSRF header check: the sealed state, PKCE and nonce bind the
answer to the browser that started it.

**Who is signed in.** The provider's stable subject, once linked to an account,
is the person (stored as `social:google` or `social:apple` in the account's
linked identities). On a first sign-in:

- **An email never links an existing account.** If an account with that email
  exists, the member is sent back with "An account with this email already
  exists": they sign in with their password and connect the provider from their
  account page. Someone who gets an address at a provider cannot take over an
  account here.
- A **guest account** with the provider's verified email (from an earlier order
  or booking) becomes the member's account, in the default role.
- Otherwise a new member account is created, when **Create a member account on
  first sign-in** is on, the email is verified, and the default role is not a
  staff role. It gets a username from the email, the provider's name (Apple
  sends it only once), no usable password ("Forgot your password?" sets one),
  and counts towards the user limit. Otherwise the member is told there is no
  account for this sign-in.

**Staff accounts are never signed in this way**: they get the same general
error as any failure and use the admin's own sign-in. An account with its own
authenticator app or passkey is asked for it on the sign-in page before a
session is created, as after a password. A `returnTo` path on this site, such as
the basket, is where the member lands afterwards.

**Connected accounts.** When the site offers social sign-in, the member account
page has a **Connected accounts** section to connect a provider (it must not be
linked to another account here) or disconnect it. Every failure is audited as
`auth.login_failed`, or `auth.identity_link_failed` when connecting, with the
reason; linking as `auth.identity_linked`, unlinking as `auth.identity_unlinked`.

## Connecting AI apps

The OAuth consent screen (`/oauth/consent`) sends people who are not signed in
to the member page `/login`. Staff whose site uses a custom admin path should
sign in at their admin address first and then reopen the consent link; the
screen says so.

## Headless frontends (frontend clients)

A separate frontend that calls Justflows only from its own server, such as a
storefront, cannot use the session cookie: the cookie and the CSRF token belong
to the Justflows host. A **frontend client** lets that server sign shoppers in
and act for them instead.

**Set it up.** Create a key under **Admin → Settings → API → Create key** and
tick **Frontend client**. Such a key:

- may hold `content:read` only, so it also works as the [read token](PUBLIC-API.md#restricted-mode);
- must list at least one allowed IP: the frontend server's outgoing addresses;
- must name its **account page address**, the frontend page that links in
  emails open (see [Emails](#emails-for-a-frontend) below): `https`, or `http`
  only for `localhost`;
- is refused when a browser sends it (any `Origin` header), so keep it on the server;
- is never a management key: the management API, MCP and plugin staff routes refuse it.

**Sign a shopper in.** The frontend's server posts the shopper's details to the
normal sign-in route, with the key instead of a cookie:

```http
POST /api/auth/login HTTP/1.1
Authorization: Bearer jfk_…
X-Justflows-Shopper-IP: 203.0.113.9
X-Justflows-Shopper-Agent: Mozilla/5.0 …
Content-Type: application/json

{ "email": "shopper@example.com", "password": "…" }
```

The answer is `{ ok, role, shopperToken, expiresAt }` and sets no cookie. The
same checks as the member page apply: rate limits, closed sites, and the second
factor (send `totp` with an authenticator or recovery code, or a passkey as
described below). A staff account gets exactly the wrong-password answer, as on the member page.

**Act for the shopper.** On later calls the server sends the key plus
`X-Justflows-Shopper: jfs_…`. The request then runs as that shopper wherever a
session cookie works: `/api/auth/me`, the shopper's own sessions, and plugin
routes such as Shop's basket, checkout, orders, returns and account. No CSRF
token is needed, because no cookie is sent. Without `X-Justflows-Shopper` the
request runs as a guest. `POST /api/auth/logout` with the token ends that
device session.

The shopper token:

- is a normal device session, 14 days like a browser sign-in unless it is
  renewed (below), which the shopper
  sees and can sign out in their own session list (named after the forwarded
  browser, or the key);
- works only with the key that signed the shopper in, and never as a cookie;
- stops working when the session is signed out or revoked, the password
  changes, the key is revoked, or the account becomes staff (a staff token from
  the handoff below aside). A token that is
  expired or made with another key gets `401` with
  `code: "shopper_token_invalid"`: forget it and treat the shopper as signed
  out.

**Keep an active shopper signed in** ([#436](https://github.com/JustFlows/justflows-ce/issues/436)).
`POST /api/auth/frontend/renew` with the key and `X-Justflows-Shopper` answers
`{ ok, role, shopperToken, expiresAt }`: a new token on the same session, for
another 14 days. Call it when a shopper visits, at most about once a day, and
store the new token in place of the old one, which keeps working until it
expires. A session ends at most 90 days after it began, however often it is
renewed. Everything that ends a session ends a renewed one too. A staff token
from the handoff below cannot be renewed; take over the session again instead.
Sessions on this site itself, the admin included, are not renewed.

**Passkeys** ([#438](https://github.com/JustFlows/justflows-ce/issues/438)).
Shoppers can add passkeys on the frontend and sign in with them. The browser
talks to the authenticator on the frontend's own page; the frontend's server
relays the options and the answer with its key, to the same routes and under
the same [rules](#passkeys) as this site's pages:

- `POST /api/auth/passkeys/login/options`, then `/login/verify`: sign in
  without a password. The answer is `{ ok, role, shopperToken, expiresAt }`.
- `POST /api/auth/login` for an account with a passkey answers `401` with
  `passkeyOptions`: post the email and password again with
  `passkey: { ceremonyId, credential }`, or with `totp` for a code.
- With the shopper token: `GET /api/auth/passkeys`, `POST …/register/options`
  and `…/register/verify` to add one, `PATCH …/{id}` to rename it,
  `POST …/{id}/revoke` to remove it, and
  `POST /api/auth/recovery-codes/regenerate`.

A passkey belongs to a web address. For a frontend client that is the address
of the **account page** on its key (`https://shop.example/account` gives
`shop.example`), never this host. A configured **RP ID** that covers that
address is used instead, so `example.com` lets one passkey work on this site
and on `shop.example.com`. A passkey made for one address does not work on
another, so choose before shoppers add theirs. Extra origins count when they
are within the same RP ID. A key without an account page answers `409` with
`code: "passkeys_unavailable"`.

A staff passkey gets the same refusal as an unknown one, and a staff token
cannot manage passkeys. Refusals a frontend acts on carry a `code`:
`password_incorrect`, `passkeys_off`, `passkey_limit`, `passkey_exists`,
`passkey_expired`, `passkey_refused` and `passkey_required`.

**Recognise someone who is already signed in** ([#435](https://github.com/JustFlows/justflows-ce/issues/435)).
A person with a session on this site can be known on the frontend without
signing in again. The frontend never sees the session cookie:

1. Its server makes a PKCE verifier, keeps it for this browser (for example in
   a short HttpOnly cookie), and posts
   `{ returnUrl, codeChallenge }` to `POST /api/auth/frontend/handoff` with the
   key. `returnUrl` must be on the origin of the key's account page.
2. It sends the browser to the `url` in the answer. That page shows nothing: it
   returns to `returnUrl` with `code`, or with `error=login_required` when
   nobody it may recognise is signed in. It never shows a sign-in form or the
   admin path.
3. Its server posts `{ code, codeVerifier }` to `POST /api/auth/frontend/token`
   and gets `{ ok, role, staff, shopperToken, expiresAt }`.

The address works once for five minutes, the code once for one minute, and only
for the key that asked. The token belongs to the **same session**: signing out
on either side, revoking the device or changing the password ends both, and it
expires when the session does.

**Staff.** By default a signed-in staff account answers `login_required`, like
a guest. **Recognise staff** on the key, under **Admin → Settings → API**, lets the
frontend know them, for example to show a storefront that is not open yet. Such
a token works on `GET /api/auth/me`, whose `role` and `capabilities` are the
account's current ones, and on `POST /api/auth/logout`. Every other request
with it runs as a guest, so the frontend can show things to staff but never
change anything with their rights. Turning the setting off stops existing staff
tokens at once.

Send only browsers there that may be signed in, not every visitor: the browser
does visit this site's address on the way.

**Register a shopper.** Get a form token (and the CAPTCHA settings, if any)
from `GET /api/auth/registration` on the server, show the form, then post it
to `POST /api/auth/register` with the key. The same checks apply as on the
member page: registration must be open, the form token is single-use, the
CAPTCHA token from the browser is checked against the shopper's address, and
the same limits. The answer is `201 { ok, role, shopperToken, expiresAt }`,
the shopper signed in. When new accounts would get a staff role, registration
through a frontend client is closed (`403`). An email that belongs to a guest
account answers `202 { ok, emailed: true }` and mails the claim link, as on the
member page.

While members must confirm their email (see
[Members confirm their email](#members-confirm-their-email)), every new account
answers that same `202 { ok, emailed: true }` and no shopper token: the confirm
link goes to the key's account page. Sign-in with the right password answers
`403 { error, code: "email_unconfirmed" }` until it is used; offer
`POST /api/auth/email/confirm/resend` with the shopper's email. The account
page posts the link's token to `POST /api/auth/email/confirm`, which confirms
the address but does not sign the shopper in. An invalid, used or expired link
answers `400 { error, code: "confirm_link_invalid" }`.

**Forgot and reset a password.** `POST /api/auth/password/forgot`,
`POST /api/auth/password/reset/verify` and `POST /api/auth/password/reset`
work with the key exactly as on the member page, with the token from the
link. They only ever serve members: an `adminPath` sent along is ignored, so a
staff account gets nothing. A reset never signs the shopper in; sign in after.

**Type your client.** `GET /api/auth/openapi.json` describes these routes as
OpenAPI 3.1: request bodies, answers, the shopper headers and the frontend
client key. It needs no key, because it describes routes, not data.

### Emails for a frontend

Every email sent while a frontend client's request is handled links to the
key's account page instead of a page on this site, including emails a plugin
sends during that request (such as Shop making an account at checkout). The
link carries `action` and, for a password link, `token`; any query the address
already has is kept:

| Email | Link |
| --- | --- |
| Password reset | `<account page>?action=reset-password&token=…` |
| Set a first password (claiming a guest account) | `<account page>?action=set-password&token=…` |
| Confirm your registration | `<account page>?action=confirm-email&token=…` |
| Account created | `<account page>?action=sign-in` |

The page shows the matching form and posts the token back through the server
(`/api/auth/password/reset`, or `/api/auth/email/confirm` for a confirm link). Staff emails keep linking to the admin's own
pages.

**Language.** A frontend serves shoppers in their own language, which the site
does not know. Send it as `X-Justflows-Shopper-Locale: en-NL` (a BCP 47 tag) on
the calls that send member email: register, resend the confirm link, and
forgot password. Member emails sent during that request are then written in
the closest language the site has: the exact locale, else one with the same
language (`en-NL` finds `en`), else the site's default language. A site's own
version of a template in that language wins; without one, the confirm,
account created, password reset and password changed emails have built-in
Dutch texts, and other languages use the English defaults. Durations such as
"expires in 3 days" follow the same language. The link then also carries
`locale=<tag>`, for example `<account page>?action=reset-password&token=…&locale=en-NL`,
so the account page can open in the shopper's language even on a shared
address. A header that is not a valid tag is ignored. Staff emails keep the
site's language. Send it on plugin calls too, such as a checkout: plugin routes
get it as `req.headers["x-justflows-shopper-locale"]`, only for a frontend
client's request and only when it is a valid tag.

**Names.** A frontend usually asks only for an email address and a password, so
Justflows makes up a username. Emails sent during a frontend client's request
leave that username out and greet the shopper without a name unless one was
given at registration.

An email a plugin sends later, outside the request (from a job, for example),
cannot know the frontend on its own. Plugin routes get the account page as
`req.frontend.accountUrl` during a frontend client's request (SDK 1.12.0); a
plugin stores it with the record that later sends the email.

**Addresses.** `X-Justflows-Shopper-IP`, when it is a valid IP address, stands
in for the frontend server's address for the rest of the request, so the
per-address limits and the audit log see each shopper. The key's own allowed
IPs still check the server's address, and the key's rate limit (its own, else
the management API default) caps the frontend as a whole.

Refused keys are audited as `apikey.auth_failed`; sign-ins as `auth.login` with
the detail `password via frontend client <key name>`. An address that collects
60 refused requests in a minute (keys refused, or shopper tokens that no longer
work) gets `429` for the rest of that minute, before its key is even looked up.
Accepted requests are never counted, so a busy frontend server is held only by
its key's own limit.

## Members confirm their email

**Settings → General → Membership → Members confirm their email before they
can sign in** is off by default. When it is on, a member who registers (on
`/register` or through a frontend client) has to prove the address before the
account can be used:

- Registration creates the account but no session or shopper token. It answers
  `202 { ok, emailed: true }`, the same answer a guest's address gets, and
  mails the **Confirm your registration** email (`core.registration-confirm`,
  editable under Settings → Emails). The link is single-use, stays valid for
  three days and is stored only as a SHA-256 hash.
- On the site the link opens `/login?confirm=…`. The sign-in page's script
  sends the token and removes it from the address bar, so a mail scanner that
  only opens the link confirms nothing. Confirming never signs anyone in: the
  member signs in with their password next. The **Account created** email is
  sent once the address is confirmed, not at registration.
- Sign-in with the right password is refused with
  `403 { code: "email_unconfirmed" }` until then, also after the link has
  expired. A wrong password gets the usual answer, so the check tells nothing
  to someone without the password. The sign-in page then offers **Send the
  link again** (`POST /api/auth/email/confirm/resend`), which answers the same
  for every address and is limited to 5 requests per IP and 3 per address in
  15 minutes. A new link replaces the old one.
- Using a password reset link also confirms the address, as it proves the same
  mailbox.
- If the confirm email cannot be sent (the mail server is down or set up
  wrongly), registration answers `503 { code: "confirmation_not_sent" }`. The
  account exists and stays unconfirmed; core retries a temporary failure, and signing in
  with the password later offers a new link.
- Only accounts that registered while the setting was on are held back.
  Accounts that already exist, accounts made by an administrator or a plugin,
  guest accounts and social or SSO sign-ins are not. Turning the setting off
  lets waiting accounts sign in.

### Unconfirmed accounts in the admin

An account that registered but has not used its link is **unconfirmed**.
**Users** marks it with an **Unconfirmed** badge and, when there are any, offers
**Only unconfirmed accounts (n)** (`GET /api/users?page=1&unconfirmed=1`; every
row carries `emailUnconfirmed`, and the answer's `unconfirmed` counts them for
the current search and role). A user's page shows **Email confirmation**: when
the latest link was sent and until when it is valid, or when the address was
confirmed. `GET /api/users/:id` returns this as `emailConfirmation`
(`status`: `unconfirmed`, `confirmed` or `not_required`, with `confirmedAt`,
`linkSentAt` and `linkExpiresAt`). Accounts that never had to confirm show
nothing. Together with the account's creation date this is what a clean-up of
stale sign-ups can select on.

The waiting state lives in `email_confirmations` (migration 0077) and travels
with site backups. `users.email_confirmed_at` (migration 0078) records when a
confirm link or a password reset link proved the address. Sending a link and confirming are audited as
`auth.email_confirmation_sent` and `auth.email_confirmed`; a refused sign-in as
`auth.login_failed` with the detail `email not confirmed`.

### Removing accounts that never confirmed

With confirmation on, **Settings → General → Membership → Remove unconfirmed
accounts after (days)** (setting `members_remove_unconfirmed_days`, 1 to 365,
default `0`, which keeps them) removes accounts that still wait for their link
that many days after they registered. The core job `auth.purge-unconfirmed`
runs daily at 03:53 and removes at most 200 accounts per site a run, oldest
first, so a large backlog is spread over days. It only runs on sites where
both settings are on: with confirmation off a waiting account can sign in.

It never removes staff, an account that has a session, or an account without a
pending confirmation, so confirmed accounts and accounts made by an
administrator, a plugin, a guest checkout or a social sign-in stay. Each removal
is an ordinary account deletion: audited as `user.deleted` with the detail
`unconfirmed for N days`, and announced to plugins as `user.deleted`, so they
remove or detach their own data.

## Guest accounts

People who book, buy, or ask for help without signing up still get an account
on the site, made by the plugin they used (`ctx.users.ensureGuest`, see
[Permissions](PERMISSIONS.md)). A guest account has the role `guest`, no
password, and no access. It cannot sign in, and it does not count towards the
site's user limit. **Admin → Settings → People & roles → Users** hides guests
until **Show guests** is switched on.

The Users list is paged on the server, 50 to a page, with search.
`GET /api/users?page=&pageSize=&q=&role=&guests=1` returns
`{ users, total, page, pageSize, guests }`: `q` matches every word in the name,
username or email, and `guests` counts the guest accounts for the switch.
Without `page` it returns every user as before. **Data requests**
(`GET /api/privacy-requests/requests?scope=&page=&pageSize=`) pages the same
way, 25 to a page.

The person turns it into their own account by proving the email is theirs:

- **Forgot password** mails a guest a link like any member.
- **Sign up** with a guest's email does not refuse the address: it mails the
  same link, and the password typed in the form is not used. So knowing
  someone's email is not enough to take over their bookings or orders.

Finishing the link sets the password and gives the account the site's default
role. When the site is at its user limit, no link is mailed.

Staff can fix a guest's email before then, for a typo or to add an address
to a guest known only by name; see [Changing an email or username](#changing-an-email-or-username).

## Changing an email or username

Staff who manage users (`users:manage`) change any account's email and
username on the user's page in **Admin → Settings → People & roles → Users**.
Only an administrator changes another administrator's email: whoever controls
that address can reset the password.

- Both are unique on the site. A value another account already uses is
  refused with `409` and `field: "email"` or `field: "username"`, and nothing
  is saved. Usernames are compared without case. Adding a user or sending an
  invitation is checked the same way.
- A changed email ends every session of the account (not the staff member's
  own, when they change their own address), stops password links sent to the
  old address, and mails the old address a security notice. A guest gets
  neither: it has no sessions, and its old address may be a placeholder.
- Usernames use letters, numbers, dots, underscores and hyphens, as at
  sign-up. People sign in with their email, so a new username changes no
  sign-in.
- Audit events `user.email_changed` and `user.username_changed`.

`PATCH /api/users/:id` takes `email` and `username` next to the other fields.
Plugins that show an account, such as Customers on a contact, change the
name, email and username through `ctx.users.updateAccount` under the same
rules, as the staff member who saves.

## Recovery

If you lose the admin address, set `JF_ADMIN_PATH_RECOVERY=/admin` in the
server's `.env` and restart. With no outgoing mail, reset a password from a
shell with `justflows user reset-password --email you@example.com`. See
[SECURITY.md](../SECURITY.md).
