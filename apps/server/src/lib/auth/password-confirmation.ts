// SPDX-License-Identifier: MIT

import { createHmac, timingSafeEqual } from "node:crypto";
import type { SessionPayload } from "./session.js";

/**
 * Proof that the signed-in person typed their password a moment ago (justflows-ce#442), so a plugin
 * can ask for it before a sensitive change without ever getting the password.
 *
 * The proof is signed for one session of one account on one site. The revocation counter is part of
 * it, so changing the password or signing out everywhere ends it too.
 */
export const PASSWORD_CONFIRMATION_HEADER = "x-justflows-password-confirmation";
export const PASSWORD_CONFIRMATION_TTL_SECONDS = 5 * 60;

type Holder = Pick<SessionPayload, "sid" | "userId" | "siteId" | "iat" | "tv">;

function signature(session: Holder, expires: number): Buffer {
  const secret = process.env.APP_SECRET;
  if (!secret || secret.length < 32) throw new Error("APP_SECRET must be at least 32 characters");
  const held = JSON.stringify(["password-confirmation", session.userId, session.siteId, session.sid ?? `iat:${String(session.iat)}`, session.tv ?? 0, expires]);
  return createHmac("sha256", secret).update(held).digest();
}

/** Issue only after checking the password of this session's account. */
export function createPasswordConfirmation(session: Holder, now = Date.now()): string {
  const expires = Math.floor(now / 1000) + PASSWORD_CONFIRMATION_TTL_SECONDS;
  return `${String(expires)}.${signature(session, expires).toString("base64url")}`;
}

/** Whether `value` proves that the password of this session was confirmed in the last minutes. */
export function passwordConfirmed(session: Holder, value: unknown, now = Date.now()): boolean {
  const match = typeof value === "string" ? /^(\d{10})\.([A-Za-z0-9_-]{43})$/.exec(value) : null;
  if (!match) return false;
  const expires = Number(match[1]);
  const left = expires - now / 1000;
  if (left <= 0 || left > PASSWORD_CONFIRMATION_TTL_SECONDS) return false;
  const given = Buffer.from(match[2]!, "base64url");
  const expected = signature(session, expires);
  return given.length === expected.length && timingSafeEqual(given, expected);
}
