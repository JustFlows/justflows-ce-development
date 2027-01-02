// SPDX-License-Identifier: MIT

import { beforeAll, describe, expect, it } from "vitest";
import { createPasswordConfirmation, passwordConfirmed } from "../../../src/lib/auth/password-confirmation.js";
import { wireRequest } from "../../../src/lib/plugins/sandbox/sandboxed-plugin.js";

const session = { sid: "device-1", userId: "u1", siteId: "s1", iat: 1_800_000_000, tv: 3 };
const now = Date.parse("2027-01-02T12:00:00.000Z");

describe("the proof that a password was typed again (#442)", () => {
  beforeAll(() => { process.env.APP_SECRET = "test-secret-that-is-at-least-32-characters-long"; });

  it("works for five minutes, in the same session only", () => {
    const proof = createPasswordConfirmation(session, now);
    expect(passwordConfirmed(session, proof, now)).toBe(true);
    expect(passwordConfirmed(session, proof, now + 299_000)).toBe(true);
    expect(passwordConfirmed(session, proof, now + 300_000)).toBe(false);
    for (const other of [{ sid: "device-2" }, { userId: "u2" }, { siteId: "s2" }, { tv: 4 }]) expect(passwordConfirmed({ ...session, ...other }, proof, now)).toBe(false);
  });

  it("refuses a proof that was changed, made up, or given a later end", () => {
    const proof = createPasswordConfirmation(session, now);
    const [expires, signed] = proof.split(".") as [string, string];
    for (const value of [undefined, null, "", "true", ["x"], signed, `${expires}.`, `${expires}.${"A".repeat(43)}`, `${String(Number(expires) + 60)}.${signed}`, `${proof}x`]) expect(passwordConfirmed(session, value, now)).toBe(false);
    /** Even a well signed proof never lasts longer than it may. */
    expect(passwordConfirmed(session, createPasswordConfirmation(session, now + 60_000), now)).toBe(false);
  });

  it("reaches a sandboxed plugin as a yes, or not at all", () => {
    const request = { method: "POST" as const, path: "/", query: {}, params: {}, body: null, headers: {}, session: null };
    expect(wireRequest({ ...request, passwordConfirmed: true })["passwordConfirmed"]).toBe(true);
    expect(wireRequest(request)).not.toHaveProperty("passwordConfirmed");
  });
});
