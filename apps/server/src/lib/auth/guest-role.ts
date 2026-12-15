// SPDX-License-Identifier: MIT

/**
 * Constants of guest accounts, without dependencies, so sign-in, role and
 * quota code can recognise a guest without importing `guests.ts`.
 * See `guests.ts` for what a guest is.
 */

/** The stored role of a guest account. Not assignable: it grants nothing. */
export const GUEST_ROLE = "guest";

/** Stored instead of a password hash. Not a PBKDF2 record, so `verifyPassword` is always false. */
export const GUEST_PASSWORD_HASH = "!guest";

/** The reserved domain (RFC 2606) of placeholder addresses for guests known only by name. */
export const GUEST_PLACEHOLDER_DOMAIN = "guest.invalid";

/** Whether an address is a guest placeholder that must never be mailed. */
export function isPlaceholderEmail(email: string): boolean {
  return email.trim().toLowerCase().endsWith(`@${GUEST_PLACEHOLDER_DOMAIN}`);
}
