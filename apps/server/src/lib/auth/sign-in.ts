// SPDX-License-Identifier: MIT

import type { Request, Response } from "express";
import { createDeviceSession } from "./device-sessions.js";
import { setSessionCookie } from "./session.js";
import { clientIp } from "../security/rate-limit.js";
import { auditContext, auditLog } from "../security/audit-log.js";

export interface SignInAccount {
  id: string;
  /** The site the session is for: the requested site, which in a shared workspace may not be home. */
  site_id: string;
  email: string;
  role: string;
  token_version: number | string | null | undefined;
}

/**
 * Open a device session for an account that has passed every check, and record
 * the sign-in. Returns false when the session could not be stored, in which
 * case no cookie was set. `method` is recorded in the audit detail.
 */
export async function finishSignIn(
  req: Request,
  res: Response,
  account: SignInAccount,
  method: "password" | "passkey" | `oidc:${string}` | `saml:${string}`,
): Promise<boolean> {
  const sid = await createDeviceSession({
    userId: account.id,
    siteId: account.site_id,
    userAgent: req.get("user-agent"),
    ip: clientIp(req),
  });
  if (!sid) return false;
  setSessionCookie(res, sessionPayloadFor(account, sid));
  recordSignIn(req, account, method);
  return true;
}

function sessionPayloadFor(account: SignInAccount, sid: string) {
  return {
    sid,
    userId: account.id,
    siteId: account.site_id,
    role: account.role,
    email: account.email,
    tv: Number(account.token_version ?? 0),
  };
}

function recordSignIn(req: Request, account: SignInAccount, detail: string): void {
  void auditLog({
    siteId: account.site_id,
    action: "auth.login",
    actorId: account.id,
    actorEmail: account.email,
    actorRole: account.role,
    ...auditContext(req),
    ...(detail !== "password" ? { detail: detail.slice(0, 200) } : {}),
  });
  void emitAuthEvent("auth.login", { userId: account.id, email: account.email, siteId: account.site_id });
}

/**
 * Sign a shopper in for a frontend client (frontend-shoppers.ts): the same
 * device session a browser sign-in opens, delivered as a shopper token
 * instead of a cookie. The device carries the shopper's forwarded browser and
 * address, so the shopper recognises it in their own session list. Returns
 * null when the session could not be stored.
 */
export async function finishFrontendSignIn(
  req: Request,
  account: SignInAccount,
  method: "password" | "passkey" | "registration" = "password",
): Promise<{ shopperToken: string; expiresAt: string } | null> {
  const client = req.frontendClient;
  if (!client) return null;
  const sid = await createDeviceSession({
    userId: account.id,
    siteId: account.site_id,
    userAgent: client.shopperAgent ?? client.name,
    ip: clientIp(req),
  });
  if (!sid) return null;
  const { createShopperToken, shopperTokenExpiry } = await import("./frontend-shoppers.js");
  const shopperToken = createShopperToken(sessionPayloadFor(account, sid), client.keyId);
  recordSignIn(req, account, `${method} via frontend client ${client.name}`);
  return { shopperToken, expiresAt: shopperTokenExpiry() };
}

/**
 * Announce a sign-in or sign-out without delaying or failing it. Webhook
 * endpoints get the documented `{ userId, siteId }` (see event-schemas.ts);
 * plugins with the `auth:hook` permission then get the SDK's `AuthEvent`
 * (`{ userId, email }`) as an action. The action is marked `webhookQueued`
 * so the core webhook listener does not queue it a second time with the email.
 */
export function emitAuthEvent(
  event: "auth.login" | "auth.logout",
  account: { userId: string; email: string; siteId: string },
): Promise<void> {
  const context = { siteId: account.siteId, source: "http" as const };
  return (async () => {
    try {
      const { enqueueWebhookEvent } = await import("../http/webhooks.js");
      await enqueueWebhookEvent(event, { userId: account.userId, siteId: account.siteId }, context);
    } catch (err) {
      console.error(`[justflows] ${event} webhook not queued`, err);
    }
    try {
      const { getRuntimeHooks } = await import("../plugins/plugin-runtime.js");
      await getRuntimeHooks().dispatchAction(
        event,
        { userId: account.userId, email: account.email },
        { ...context, webhookQueued: true },
      );
    } catch (err) {
      console.error(`[justflows] ${event} not sent to plugins`, err);
    }
  })();
}
