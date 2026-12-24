import { beforeEach, describe, expect, it } from "vitest";
import { LOGIN_FAILURES_PER_ACCOUNT, LOGIN_FAILURES_PER_ADDRESS, startLoginAttempt } from "../../../src/lib/auth/login-limits.js";
import { consumeRateLimit, refundRateLimit, rateLimitRetryAfter, resetRateLimits, clearRateLimit } from "../../../src/lib/security/rate-limit.js";

beforeEach(() => resetRateLimits());

/** One whole attempt from `ip` against `email`, ending as `outcome`. */
function attempt(ip: string, email: string, outcome: "failed" | "succeeded" | "release") {
  const a = startLoginAttempt(ip);
  if (a.retryAfter !== null) return "limited";
  if (a.account(email) !== null) return "limited";
  a[outcome]();
  a.release();
  return "allowed";
}

describe("startLoginAttempt", () => {
  it("lets people behind one address sign in as often as they like", () => {
    for (let i = 0; i < LOGIN_FAILURES_PER_ADDRESS * 3; i++) expect(attempt("203.0.113.1", `member${i % 7}@example.com`, "succeeded")).toBe("allowed");
  });

  it("stops an address after its failures across accounts, and only that address", () => {
    for (let i = 0; i < LOGIN_FAILURES_PER_ADDRESS; i++) expect(attempt("203.0.113.2", `guess${i}@example.com`, "failed")).toBe("allowed");
    expect(attempt("203.0.113.2", "someone@example.com", "succeeded")).toBe("limited");
    expect(startLoginAttempt("203.0.113.2").retryAfter).toBeGreaterThan(0);
    expect(attempt("198.51.100.2", "someone@example.com", "succeeded")).toBe("allowed");
  });

  it("stops an account after its failures from any address", () => {
    for (let i = 0; i < LOGIN_FAILURES_PER_ACCOUNT; i++) expect(attempt(`192.0.2.${i + 1}`, "target@example.com", "failed")).toBe("allowed");
    const a = startLoginAttempt("192.0.2.200");
    expect(a.account("target@example.com")).toBeGreaterThan(0);
    expect(attempt("192.0.2.200", "other@example.com", "failed")).toBe("allowed");
  });

  it("clears an account's failures when it signs in", () => {
    for (let i = 0; i < LOGIN_FAILURES_PER_ACCOUNT - 1; i++) attempt("203.0.113.3", "typo@example.com", "failed");
    attempt("203.0.113.3", "typo@example.com", "succeeded");
    for (let i = 0; i < LOGIN_FAILURES_PER_ACCOUNT; i++) expect(attempt("203.0.113.3", "typo@example.com", "failed")).toBe("allowed");
    expect(attempt("203.0.113.3", "typo@example.com", "failed")).toBe("limited");
  });

  it("gives every slot back for an attempt that neither failed nor signed in", () => {
    for (let i = 0; i < LOGIN_FAILURES_PER_ACCOUNT * 2; i++) expect(attempt("203.0.113.4", "prompted@example.com", "release")).toBe("allowed");
  });

  it("holds a slot while an attempt is open, so parallel guesses cannot pass together", () => {
    const open = Array.from({ length: LOGIN_FAILURES_PER_ACCOUNT }, () => {
      const a = startLoginAttempt("203.0.113.5");
      expect(a.account("burst@example.com")).toBeNull();
      return a;
    });
    expect(startLoginAttempt("203.0.113.5").account("burst@example.com")).not.toBeNull();
    for (const a of open) a.failed();
  });

  it("settles once: a later call changes nothing", () => {
    const a = startLoginAttempt("203.0.113.6");
    a.account("once@example.com");
    a.failed();
    a.succeeded();
    a.release();
    for (let i = 1; i < LOGIN_FAILURES_PER_ACCOUNT; i++) attempt("203.0.113.6", "once@example.com", "failed");
    expect(attempt("203.0.113.6", "once@example.com", "failed")).toBe("limited");
  });

  it("holds nothing once the address is limited", () => {
    for (let i = 0; i < LOGIN_FAILURES_PER_ADDRESS; i++) attempt("203.0.113.7", `g${i}@example.com`, "failed");
    const limited = startLoginAttempt("203.0.113.7");
    limited.succeeded();
    limited.release();
    expect(startLoginAttempt("203.0.113.7").retryAfter).not.toBeNull();
  });
});

describe("refundRateLimit and clearRateLimit", () => {
  it("gives one attempt back within the window and clears the exhausted mark", () => {
    expect(consumeRateLimit("k", 1, 60_000)).toBe(true);
    expect(consumeRateLimit("k", 1, 60_000)).toBe(false);
    refundRateLimit("k");
    expect(consumeRateLimit("k", 1, 60_000)).toBe(true);
  });

  it("does nothing for an unknown key or an empty count", () => {
    refundRateLimit("missing");
    expect(consumeRateLimit("k2", 2, 60_000)).toBe(true);
    refundRateLimit("k2");
    refundRateLimit("k2");
    expect(consumeRateLimit("k2", 2, 60_000)).toBe(true);
    expect(consumeRateLimit("k2", 2, 60_000)).toBe(true);
    expect(consumeRateLimit("k2", 2, 60_000)).toBe(false);
  });

  it("forgets a key's count and back-off", () => {
    consumeRateLimit("k3", 1, 60_000);
    consumeRateLimit("k3", 1, 60_000);
    clearRateLimit("k3");
    expect(rateLimitRetryAfter("k3")).toBe(0);
    expect(consumeRateLimit("k3", 1, 60_000)).toBe(true);
  });
});
