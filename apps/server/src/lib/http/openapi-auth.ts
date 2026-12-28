// SPDX-License-Identifier: MIT

import { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from "../auth/password-policy.js";

/** A JSON body of the given schema, for a request or a response. */
function json(schema: Record<string, unknown>) {
  return { content: { "application/json": { schema } } };
}

/** A schema reference into this document's components. */
function ref(name: string) {
  return { $ref: `#/components/schemas/${name}` };
}

/** A response whose body is the shared `{ error }` shape. */
function failure(description: string) {
  return { description, ...json(ref("Error")) };
}

/** The headers a frontend client's server forwards for the shopper it acts for. */
const SHOPPER_HEADERS = [
  {
    name: "X-Justflows-Shopper",
    in: "header",
    description: "The shopper token (`jfs_…`) from sign-in or registration. The request then runs as that shopper; without it, as a guest.",
    schema: { type: "string" },
  },
  {
    name: "X-Justflows-Shopper-IP",
    in: "header",
    description: "The shopper's IP address, for per-address limits and the audit log. The key's allowed IPs still check the server's address.",
    schema: { type: "string" },
  },
  {
    name: "X-Justflows-Shopper-Agent",
    in: "header",
    description: "The shopper's browser (User-Agent), to name the device session.",
    schema: { type: "string" },
  },
  {
    name: "X-Justflows-Shopper-Locale",
    in: "header",
    description: "The shopper's language as a BCP 47 tag, such as `en-NL`. Member emails sent during the request use the closest language the site has, and their links carry `locale=<tag>`. An invalid tag is ignored.",
    schema: { type: "string", maxLength: 35 },
  },
] as const;

const PASSWORD = { type: "string", minLength: MIN_PASSWORD_LENGTH, maxLength: MAX_PASSWORD_LENGTH } as const;
const RESET_TOKEN = { type: "string", minLength: 16, maxLength: 512, description: "The token from the emailed link." } as const;

const PASSKEY_ID = { name: "id", in: "path", required: true, schema: { type: "string" } } as const;
const CONFIRM_PASSWORD = { type: "object", required: ["password"], properties: { password: { type: "string", minLength: 1, description: "The shopper's current password." } } } as const;
const NO_ACCOUNT_PAGE = failure("`passkeys_unavailable`: the key has no account page address, which its passkeys belong to");

/**
 * The sign-in, registration, passkey and password routes under `/api/auth`, as a
 * headless frontend's server calls them with a frontend client key (see
 * docs/AUTH.md, "Headless frontends"). The same routes serve the site's own
 * pages with a session cookie; the fields only those pages use are left out.
 */
export const AUTH_API_OPENAPI = {
  openapi: "3.1.0",
  info: {
    title: "Justflows Auth API",
    version: "v1",
    description:
      "Sign shoppers in, register them and reset their passwords from a headless frontend's server. Send a frontend client key (an API key with **Frontend client** ticked) as `Authorization: Bearer jfk_…`, only from the server; a browser sending it is refused. Sign-in and registration answer with a shopper token (`jfs_…`) instead of a cookie; send it back as `X-Justflows-Shopper` to act for that shopper. A token that has expired, was revoked or belongs to another key gets `401` with `code: \"shopper_token_invalid\"`: forget it and treat the shopper as signed out. Emails sent during these requests link to the key's account page with `?action=reset-password|set-password&token=…` or `?action=sign-in`, plus `&locale=<tag>` when `X-Justflows-Shopper-Locale` was sent.",
  },
  servers: [{ url: "/api/auth" }],
  security: [{ frontendClient: [] }],
  components: {
    securitySchemes: {
      frontendClient: {
        type: "http",
        scheme: "bearer",
        description: "A frontend client key (`jfk_…`). Server-side only, from one of the key's allowed IP addresses.",
      },
    },
    schemas: {
      Error: {
        type: "object",
        required: ["error"],
        properties: {
          error: { type: "string", description: "A message that can be shown to the shopper." },
          code: { type: "string", description: "A stable code when the caller must act on it, such as `shopper_token_invalid`." },
        },
      },
      ShopperSignedIn: {
        type: "object",
        required: ["ok", "role", "shopperToken", "expiresAt"],
        properties: {
          ok: { type: "boolean", const: true },
          role: { type: "string" },
          shopperToken: { type: "string", description: "`jfs_…`: keep it server-side, for example in an HttpOnly cookie of the frontend." },
          expiresAt: { type: "string", format: "date-time" },
        },
      },
      SecondFactorRequired: {
        type: "object",
        required: ["error", "totpRequired"],
        properties: {
          error: { type: "string" },
          totpRequired: { type: "boolean", const: true },
          totpAccepted: { type: "boolean", description: "Whether an authenticator code works; otherwise only a recovery code does." },
          passkeyRequired: { type: "boolean", const: true, description: "The account has a passkey, which can be used instead of a code." },
          passkeyOptions: ref("PasskeyOptions"),
        },
      },
      PasskeyOptions: {
        type: "object",
        required: ["ceremonyId", "publicKey"],
        properties: {
          ceremonyId: { type: "string", description: "Send it back with the browser's answer. Works once, for five minutes." },
          publicKey: { type: "object", additionalProperties: true, description: "The options for `navigator.credentials.create` or `.get`, as JSON with base64url bytes (`PublicKeyCredential.parseCreationOptionsFromJSON` / `parseRequestOptionsFromJSON`)." },
        },
      },
      PasskeyAnswer: {
        type: "object",
        required: ["ceremonyId", "credential"],
        properties: {
          ceremonyId: { type: "string", pattern: "^[0-9a-f]{64}$" },
          credential: { type: "object", additionalProperties: true, description: "The browser's `PublicKeyCredential` as JSON (`toJSON()`)." },
        },
      },
      Passkey: {
        type: "object",
        required: ["id", "name", "createdAt", "lastUsedAt", "synced"],
        properties: {
          id: { type: "string" },
          name: { type: "string" },
          createdAt: { type: "string" },
          lastUsedAt: { type: ["string", "null"] },
          synced: { type: "boolean", description: "Whether a password manager or cloud account keeps it on several devices." },
        },
      },
      Captcha: {
        type: ["object", "null"],
        required: ["provider", "siteKey", "field", "scriptSrc", "widgetClass", "action"],
        properties: {
          provider: { type: "string" },
          siteKey: { type: "string" },
          field: { type: "string", description: "The form field the widget fills; send its value as `captchaToken`." },
          scriptSrc: { type: "string" },
          widgetClass: { type: "string" },
          action: { type: "string" },
        },
      },
      Ok: {
        type: "object",
        required: ["ok"],
        properties: { ok: { type: "boolean" } },
      },
    },
  },
  paths: {
    "/login": {
      post: {
        summary: "Sign a shopper in",
        description: "Staff accounts get the same answer as a wrong password. An account with a second factor answers `totpRequired`: send the same request again with `totp`, or with `passkey` when `passkeyOptions` was given.",
        parameters: SHOPPER_HEADERS.slice(1),
        requestBody: {
          required: true,
          ...json({
            type: "object",
            required: ["email", "password"],
            properties: {
              email: { type: "string", format: "email" },
              password: { type: "string", minLength: 1 },
              totp: { type: "string", maxLength: 64, description: "Authenticator or recovery code, when the account has two-factor sign-in." },
              passkey: ref("PasskeyAnswer"),
            },
          }),
        },
        responses: {
          "200": { description: "Signed in", ...json(ref("ShopperSignedIn")) },
          "400": failure("Invalid request"),
          "401": {
            description: "Wrong email or password, or a second factor is needed",
            ...json({ oneOf: [ref("Error"), ref("SecondFactorRequired")] }),
          },
          "403": { description: "The password is right, but the shopper has not confirmed their email yet (only while members must confirm). Offer `POST /email/confirm/resend`.", ...json({ type: "object", required: ["error", "code"], properties: { error: { type: "string" }, code: { type: "string", const: "email_unconfirmed" } } }) },
          "429": failure("Too many attempts"),
          "503": failure("Sign-in could not be completed"),
        },
      },
    },
    "/logout": {
      post: {
        summary: "End the shopper's device session",
        parameters: SHOPPER_HEADERS,
        responses: { "200": { description: "Signed out (also when no shopper was signed in)", ...json(ref("Ok")) } },
      },
    },
    "/me": {
      get: {
        summary: "The signed-in shopper",
        parameters: SHOPPER_HEADERS,
        responses: {
          "200": {
            description: "The account behind the shopper token",
            ...json({
              type: "object",
              required: ["id", "email", "role", "capabilities"],
              properties: {
                id: { type: "string" },
                email: { type: "string" },
                role: { type: "string" },
                capabilities: { type: "array", items: { type: "string" }, description: "What the account may do now, such as `content:update`." },
                displayName: { type: "string" },
              },
            }),
          },
          "401": failure("No shopper token, or `shopper_token_invalid`"),
        },
      },
    },
    "/frontend/handoff": {
      post: {
        summary: "Start recognising someone who is already signed in to Justflows",
        description: "Send the browser to `url`. It returns to `returnUrl` with `code`, or with `error=login_required` when nobody this key may recognise is signed in. The address works once, for five minutes.",
        requestBody: {
          required: true,
          ...json({
            type: "object",
            required: ["returnUrl", "codeChallenge"],
            properties: {
              returnUrl: { type: "string", format: "uri", maxLength: 1500, description: "Where the browser returns, on the origin of the key's account page." },
              codeChallenge: { type: "string", pattern: "^[A-Za-z0-9_-]{43}$", description: "The PKCE S256 challenge of a verifier the frontend keeps for this browser." },
            },
          }),
        },
        responses: {
          "200": {
            description: "Where to send the browser",
            ...json({ type: "object", required: ["url"], properties: { url: { type: "string", format: "uri" } } }),
          },
          "400": failure("The return address or the challenge is not acceptable"),
          "401": failure("Not a frontend client key"),
        },
      },
    },
    "/frontend/token": {
      post: {
        summary: "Swap the code from a session handoff for a token",
        description: "The token belongs to the session the person already had, and ends with it. For a staff account (`staff: true`, only when the key recognises staff) it works on `/me` and `/logout` only; any other request with it runs as a guest.",
        parameters: SHOPPER_HEADERS.slice(1, 3),
        requestBody: {
          required: true,
          ...json({
            type: "object",
            required: ["code", "codeVerifier"],
            properties: { code: { type: "string" }, codeVerifier: { type: "string", minLength: 43, maxLength: 128 } },
          }),
        },
        responses: {
          "200": {
            description: "Signed in",
            ...json({ allOf: [ref("ShopperSignedIn"), { type: "object", required: ["staff"], properties: { staff: { type: "boolean" } } }] }),
          },
          "400": failure("`handoff_invalid`: the code is wrong, used or older than a minute"),
          "401": failure("Not a frontend client key"),
        },
      },
    },
    "/frontend/renew": {
      post: {
        summary: "Renew the shopper's token while they are active",
        description: "Answers with a new token on the same session, for another 14 days. Call it for a shopper who visits, at most about once a day, and store the new token; the old one keeps working until it expires. A session ends at most 90 days after it began, however often it is renewed: `expiresAt` then stops moving. A staff token from the session handoff cannot be renewed.",
        parameters: SHOPPER_HEADERS.slice(0, 3),
        responses: {
          "200": { description: "The new token", ...json(ref("ShopperSignedIn")) },
          "401": failure("No shopper token, a staff token, or `shopper_token_invalid`"),
          "429": failure("Too many requests"),
        },
      },
    },
    "/passkeys": {
      get: {
        summary: "The shopper's passkeys",
        parameters: SHOPPER_HEADERS,
        responses: {
          "200": {
            description: "The passkeys, and what the shopper may do with them",
            ...json({
              type: "object",
              required: ["passkeys", "mode", "maxPasskeys", "recoveryCodesRemaining", "totpEnabled"],
              properties: {
                passkeys: { type: "array", items: ref("Passkey") },
                mode: { type: "string", enum: ["allow", "require", "disallow"], description: "The site's passkey policy for this shopper's role." },
                maxPasskeys: { type: "integer" },
                recoveryCodesRemaining: { type: ["integer", "null"] },
                totpEnabled: { type: "boolean" },
              },
            }),
          },
          "401": failure("No shopper token, a staff token, or `shopper_token_invalid`"),
          "409": NO_ACCOUNT_PAGE,
        },
      },
    },
    "/passkeys/register/options": {
      post: {
        summary: "Start adding a passkey",
        description: "Costs the shopper's current password. Give `publicKey` to `navigator.credentials.create` in the shopper's browser.",
        parameters: SHOPPER_HEADERS,
        requestBody: { required: true, ...json(CONFIRM_PASSWORD) },
        responses: {
          "200": { description: "The options for the browser", ...json(ref("PasskeyOptions")) },
          "401": failure("No shopper token, a staff token, or `shopper_token_invalid`"),
          "403": failure("`password_incorrect`, or `passkeys_off` for this role"),
          "409": failure("`passkey_limit`, or `passkeys_unavailable`: the key has no account page"),
          "429": failure("Too many attempts"),
        },
      },
    },
    "/passkeys/register/verify": {
      post: {
        summary: "Finish adding a passkey",
        parameters: SHOPPER_HEADERS,
        requestBody: {
          required: true,
          ...json({ allOf: [ref("PasskeyAnswer"), { type: "object", properties: { name: { type: "string", maxLength: 100 } } }] }),
        },
        responses: {
          "201": {
            description: "Added. The account's first second factor also creates recovery codes: show them now, they are never sent again.",
            ...json({
              type: "object",
              required: ["ok", "id"],
              properties: { ok: { type: "boolean", const: true }, id: { type: "string" }, recoveryCodes: { type: "array", items: { type: "string" } } },
            }),
          },
          "400": failure("`passkey_expired` or `passkey_refused`"),
          "401": failure("No shopper token, a staff token, or `shopper_token_invalid`"),
          "403": failure("`passkeys_off` for this role"),
          "409": failure("`passkey_exists`, `passkey_limit` or `passkeys_unavailable`"),
        },
      },
    },
    "/passkeys/{id}": {
      patch: {
        summary: "Rename a passkey",
        parameters: [PASSKEY_ID, ...SHOPPER_HEADERS],
        requestBody: { required: true, ...json({ type: "object", required: ["name"], properties: { name: { type: "string", minLength: 1, maxLength: 100 } } }) },
        responses: {
          "200": { description: "Renamed", ...json(ref("Ok")) },
          "401": failure("No shopper token, a staff token, or `shopper_token_invalid`"),
          "404": failure("Not one of the shopper's passkeys"),
        },
      },
    },
    "/passkeys/{id}/revoke": {
      post: {
        summary: "Remove a passkey",
        description: "Costs the shopper's current password. Signs their other devices out unless `signOutOthers` is false.",
        parameters: [PASSKEY_ID, ...SHOPPER_HEADERS],
        requestBody: {
          required: true,
          ...json({ ...CONFIRM_PASSWORD, properties: { ...CONFIRM_PASSWORD.properties, signOutOthers: { type: "boolean", default: true } } }),
        },
        responses: {
          "200": { description: "Removed", ...json({ type: "object", required: ["ok", "signedOut"], properties: { ok: { type: "boolean" }, signedOut: { type: "integer", description: "Other sessions ended." } } }) },
          "401": failure("No shopper token, a staff token, or `shopper_token_invalid`"),
          "403": failure("`password_incorrect`"),
          "404": failure("Not one of the shopper's passkeys"),
          "409": failure("`passkey_required`: the role must keep a passkey or another second factor"),
          "429": failure("Too many attempts"),
        },
      },
    },
    "/recovery-codes/regenerate": {
      post: {
        summary: "New recovery codes, replacing the unused ones",
        parameters: SHOPPER_HEADERS,
        requestBody: { required: true, ...json(CONFIRM_PASSWORD) },
        responses: {
          "200": {
            description: "The new codes: show them now, they are never sent again",
            ...json({ type: "object", required: ["ok", "recoveryCodes"], properties: { ok: { type: "boolean" }, recoveryCodes: { type: "array", items: { type: "string" } } } }),
          },
          "401": failure("No shopper token, a staff token, or `shopper_token_invalid`"),
          "403": failure("`password_incorrect`"),
          "409": failure("The account has no passkey or authenticator app"),
          "429": failure("Too many attempts"),
        },
      },
    },
    "/passkeys/login/options": {
      post: {
        summary: "Start signing in with a passkey",
        description: "Give `publicKey` to `navigator.credentials.get` in the shopper's browser. The passkey names the account, so no email is needed.",
        parameters: SHOPPER_HEADERS.slice(1),
        responses: {
          "200": { description: "The options for the browser", ...json(ref("PasskeyOptions")) },
          "409": NO_ACCOUNT_PAGE,
          "429": failure("Too many attempts"),
        },
      },
    },
    "/passkeys/login/verify": {
      post: {
        summary: "Sign a shopper in with a passkey",
        description: "Every refusal is the same answer, a staff passkey included.",
        parameters: SHOPPER_HEADERS.slice(1),
        requestBody: { required: true, ...json(ref("PasskeyAnswer")) },
        responses: {
          "200": { description: "Signed in", ...json(ref("ShopperSignedIn")) },
          "400": failure("Invalid request"),
          "401": failure("The passkey could not sign the shopper in"),
          "409": NO_ACCOUNT_PAGE,
          "429": failure("Too many attempts"),
          "503": failure("Sign-in could not be completed"),
        },
      },
    },
    "/registration": {
      get: {
        summary: "Whether shoppers can register, with a single-use form token",
        responses: {
          "200": {
            description: "`enabled: false` when registration is closed; otherwise the form token and the CAPTCHA settings (null when none)",
            ...json({
              type: "object",
              required: ["enabled"],
              properties: {
                enabled: { type: "boolean" },
                defaultRole: { type: "string" },
                formToken: { type: "string" },
                captcha: ref("Captcha"),
              },
            }),
          },
        },
      },
    },
    "/register": {
      post: {
        summary: "Register a shopper and sign them in",
        description: "An email that belongs to a guest account answers 202 and mails the link to claim it; the password sent is not used. While members must confirm their email (Settings → General → Membership), every new account answers 202 the same way: the confirm link goes to the client's account page with `action=confirm-email`, and nobody is signed in.",
        parameters: SHOPPER_HEADERS.slice(1),
        requestBody: {
          required: true,
          ...json({
            type: "object",
            required: ["email", "username", "password"],
            properties: {
              email: { type: "string", format: "email" },
              username: { type: "string", minLength: 2, maxLength: 60, pattern: "^[a-zA-Z0-9._-]+$" },
              password: PASSWORD,
              displayName: { type: "string", minLength: 1, maxLength: 255 },
              formToken: { type: "string", maxLength: 512, description: "From `GET /registration`." },
              captchaToken: { type: "string", maxLength: 4096 },
            },
          }),
        },
        responses: {
          "201": { description: "Registered and signed in", ...json(ref("ShopperSignedIn")) },
          "202": {
            description: "A link was mailed: to confirm the new account's email, or to claim the guest account that has this email",
            ...json({ type: "object", required: ["ok", "emailed"], properties: { ok: { type: "boolean" }, emailed: { type: "boolean", const: true } } }),
          },
          "400": failure("Invalid details, form token or CAPTCHA; get a new form token"),
          "403": failure("Registration is closed"),
          "404": failure("Not installed"),
          "409": failure("That email or username is already registered"),
          "429": failure("Too many attempts"),
          "503": {
            description:
              "Registration could not be completed. With `code: confirmation_not_sent` the account was created but its confirm email could not be sent: it stays pending, and signing in with its password later answers 403 `email_unconfirmed`, which offers a new link.",
            ...json({ type: "object", required: ["error"], properties: { error: { type: "string" }, code: { type: "string", enum: ["confirmation_not_sent"] } } }),
          },
        },
      },
    },
    "/password": {
      post: {
        summary: "Change the signed-in shopper's password",
        description: "Signs the account out everywhere else.",
        parameters: SHOPPER_HEADERS,
        requestBody: {
          required: true,
          ...json({
            type: "object",
            required: ["currentPassword", "newPassword"],
            properties: { currentPassword: { type: "string", minLength: 1 }, newPassword: PASSWORD },
          }),
        },
        responses: {
          "200": { description: "Changed", ...json(ref("Ok")) },
          "400": failure("Invalid request, or the same password"),
          "401": failure("Wrong current password, or no shopper"),
          "429": failure("Too many attempts"),
        },
      },
    },
    "/password/forgot": {
      get: {
        summary: "Whether password reset emails can be sent",
        responses: {
          "200": { description: "Reset availability", ...json({ type: "object", required: ["enabled"], properties: { enabled: { type: "boolean" } } }) },
        },
      },
      post: {
        summary: "Mail a password reset link",
        description: "Always answers `{ ok: true }`, so it does not tell whether the email has an account.",
        parameters: SHOPPER_HEADERS.slice(1),
        requestBody: {
          required: true,
          ...json({ type: "object", required: ["email"], properties: { email: { type: "string", format: "email" } } }),
        },
        responses: {
          "200": { description: "Accepted", ...json(ref("Ok")) },
          "400": failure("Not a valid email address"),
          "429": failure("Too many requests"),
        },
      },
    },
    "/email/confirm": {
      post: {
        summary: "Confirm a new shopper's email from the emailed link",
        description: "Send the `token` from `action=confirm-email`. Confirms the address and sends the welcome email, but does not sign the shopper in; sign in afterwards.",
        requestBody: { required: true, ...json({ type: "object", required: ["token"], properties: { token: RESET_TOKEN } }) },
        responses: {
          "200": { description: "Confirmed", ...json(ref("Ok")) },
          "400": { description: "Invalid, used or expired link", ...json({ type: "object", required: ["error", "code"], properties: { error: { type: "string" }, code: { type: "string", const: "confirm_link_invalid" } } }) },
          "429": failure("Too many requests"),
        },
      },
    },
    "/email/confirm/resend": {
      post: {
        summary: "Mail a new confirm link",
        description: "Always answers `{ ok: true }`, so it does not tell whether the email has an account or still needs confirming.",
        parameters: SHOPPER_HEADERS.slice(1),
        requestBody: { required: true, ...json({ type: "object", required: ["email"], properties: { email: { type: "string", format: "email" } } }) },
        responses: {
          "200": { description: "Accepted", ...json(ref("Ok")) },
          "400": failure("Not a valid email address"),
          "429": failure("Too many requests"),
        },
      },
    },
    "/password/reset/verify": {
      post: {
        summary: "Whether a reset or set-password link is still valid",
        requestBody: { required: true, ...json({ type: "object", required: ["token"], properties: { token: RESET_TOKEN } }) },
        responses: {
          "200": { description: "Validity", ...json({ type: "object", required: ["valid"], properties: { valid: { type: "boolean" } } }) },
          "429": failure("Too many requests"),
        },
      },
    },
    "/password/reset": {
      post: {
        summary: "Set a new password from an emailed link",
        description: "Does not sign the shopper in; sign in afterwards.",
        parameters: SHOPPER_HEADERS.slice(1),
        requestBody: {
          required: true,
          ...json({ type: "object", required: ["token", "newPassword"], properties: { token: RESET_TOKEN, newPassword: PASSWORD } }),
        },
        responses: {
          "200": { description: "Password set", ...json(ref("Ok")) },
          "400": failure("Invalid or expired link, or a weak password"),
          "429": failure("Too many requests"),
        },
      },
    },
    "/openapi.json": {
      get: {
        summary: "This OpenAPI document",
        security: [{}],
        responses: { "200": { description: "OpenAPI 3.1 document" } },
      },
    },
  },
} as const;
