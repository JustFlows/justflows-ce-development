// SPDX-License-Identifier: MIT

import { clearRateLimit, consumeRateLimit, rateLimitRetryAfter, refundRateLimit } from "../security/rate-limit.js";

/**
 * Sign-in limits (#416). Only failed sign-ins count: an unknown account, a
 * wrong password, a staff account outside the admin sign-in, a wrong second
 * factor, a refused passkey. People who share an address (an office, a mobile
 * carrier's NAT, the shoppers of a frontend client) never use up each other's
 * limit by signing in correctly.
 *
 * Each attempt takes a slot before the password is checked, so a burst of
 * parallel guesses cannot pass the check before any of them is counted; an
 * attempt that does not fail gives its slot back. A successful sign-in also
 * clears the account's own failures.
 */

/** The window both limits count in. Each exhausted window makes the next one longer. */
export const LOGIN_WINDOW_MS = 15 * 60 * 1000;
/** Failed sign-ins per address, across accounts. */
export const LOGIN_FAILURES_PER_ADDRESS = 50;
/** Failed sign-ins per account, from any address. */
export const LOGIN_FAILURES_PER_ACCOUNT = 10;

const addressKey = (ip: string) => `login:ip:${ip}`;
const accountKey = (email: string) => `login:email:${email}`;

/** One sign-in attempt's hold on the limits. */
export interface LoginAttempt {
  /** Seconds to wait, when a limit is used up; the attempt then holds nothing. */
  retryAfter: number | null;
  /** Hold the account's limit as well, once the email address is known. Seconds to wait when it is used up (the attempt then holds nothing), else null. */
  account(email: string): number | null;
  /** The attempt failed: it keeps counting. */
  failed(): void;
  /** The attempt signed in: give the address slot back and clear the account's failures. */
  succeeded(): void;
  /** Neither (a second-factor prompt, a server error): give every slot back. */
  release(): void;
}

/**
 * Take a slot on the address's limit for one sign-in attempt.
 * @param ip the address the attempt comes from
 */
export function startLoginAttempt(ip: string): LoginAttempt {
  const address = addressKey(ip);
  const held = consumeRateLimit(address, LOGIN_FAILURES_PER_ADDRESS, LOGIN_WINDOW_MS);
  let account: string | null = null;
  let settled = !held;
  const attempt: LoginAttempt = {
    retryAfter: held ? null : rateLimitRetryAfter(address),
    account(email) {
      const key = accountKey(email);
      if (consumeRateLimit(key, LOGIN_FAILURES_PER_ACCOUNT, LOGIN_WINDOW_MS)) {
        account = key;
        return null;
      }
      attempt.release();
      return rateLimitRetryAfter(key);
    },
    failed() {
      settled = true;
    },
    succeeded() {
      if (settled) return;
      settled = true;
      if (held) refundRateLimit(address);
      if (account) clearRateLimit(account);
    },
    release() {
      if (settled) return;
      settled = true;
      if (held) refundRateLimit(address);
      if (account) refundRateLimit(account);
    },
  };
  return attempt;
}
