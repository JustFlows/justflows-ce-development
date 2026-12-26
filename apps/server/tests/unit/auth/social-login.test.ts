// SPDX-License-Identifier: MIT
import { createPublicKey, generateKeyPairSync, verify } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

/** Social sign-in settings for members (#175): stored shape, write-only secrets, Apple's client secret. */
process.env.APP_SECRET ||= "social-test-secret-of-at-least-thirty-two-chars";

const store = vi.hoisted(() => ({ value: null as unknown, writes: 0 }));
vi.mock("../../../src/lib/settings/site-settings.js", () => ({
  getSiteSetting: async () => store.value,
  setSiteSetting: async (_siteId: string, _key: string, value: unknown) => { store.value = value; store.writes += 1; },
}));

const social = await import("../../../src/lib/auth/social-login.js");
const { decryptSecret } = await import("../../../src/lib/security/secret-box.js");

const p8 = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ type: "pkcs8", format: "pem" }).toString();

beforeEach(() => {
  store.value = null;
  store.writes = 0;
});

describe("social sign-in settings", () => {
  it("normalizes to one entry per provider, off by default", () => {
    const settings = social.normalizeSocialSettings({ createAccounts: "yes", providers: [{ kind: "google", enabled: true, clientId: 5 }, { kind: "facebook", enabled: true }] });
    expect(settings.createAccounts).toBe(false);
    expect(settings.providers.map((provider) => provider.kind)).toEqual(["google", "apple"]);
    expect(settings.providers[0]).toMatchObject({ enabled: true, clientId: "" });
    expect(settings.providers[1]?.enabled).toBe(false);
    expect(social.socialIdentityId("apple")).toBe("social:apple");
  });

  it("stores secrets encrypted, keeps them when left blank, and never shows them", async () => {
    await social.saveSocialSettings("site-1", { createAccounts: true, providers: [{ kind: "google", enabled: true, clientId: "client.apps", clientSecret: "shh" }] });
    const saved = await social.getSocialSettings("site-1");
    const google = saved.providers.find((provider) => provider.kind === "google")!;
    expect(google.clientSecretCipher).not.toContain("shh");
    expect(decryptSecret(google.clientSecretCipher)).toBe("shh");
    await social.saveSocialSettings("site-1", { createAccounts: true, providers: [{ kind: "google", enabled: true, clientId: "client.apps" }] });
    expect(decryptSecret((await social.getSocialSettings("site-1")).providers[0]!.clientSecretCipher)).toBe("shh");
    const view = social.socialProviderView(google);
    expect(view).toMatchObject({ kind: "google", name: "Google", clientSecretSet: true, privateKeySet: false });
    expect(JSON.stringify(view)).not.toContain("Cipher");
    expect(await social.readySocialProviders("site-1")).toEqual([{ id: "google", name: "Google" }]);
  });

  it("refuses to turn on an incomplete provider or an invalid Apple key", async () => {
    await expect(social.saveSocialSettings("site-1", { providers: [{ kind: "google", enabled: true, clientId: "client.apps" }] })).rejects.toThrow(/client secret/);
    await expect(social.saveSocialSettings("site-1", { providers: [{ kind: "apple", enabled: true, clientId: "com.example.web", teamId: "TEAM", keyId: "KEY" }] })).rejects.toThrow(/private key/);
    await expect(social.saveSocialSettings("site-1", { providers: [{ kind: "apple", enabled: false, privateKey: "not a key" }] })).rejects.toThrow(/valid \.p8/);
    await expect(social.saveSocialSettings("site-1", { providers: [{ kind: "twitter", enabled: true }] })).rejects.toThrow();
    expect(store.writes).toBe(0);
  });

  it("is ready only when switched on with every credential", () => {
    const base = { kind: "apple" as const, enabled: true, clientId: "com.example.web", clientSecretCipher: "", teamId: "TEAM", keyId: "KEY", privateKeyCipher: "x" };
    expect(social.socialProviderReady(base)).toBe(true);
    expect(social.socialProviderReady({ ...base, enabled: false })).toBe(false);
    expect(social.socialProviderReady({ ...base, keyId: "" })).toBe(false);
    expect(social.socialProviderReady({ ...base, kind: "google" })).toBe(false);
  });
});

describe("Apple", () => {
  it("signs a client secret with the .p8 key that Apple can verify", async () => {
    await social.saveSocialSettings("site-1", { providers: [{ kind: "apple", enabled: true, clientId: "com.example.web", teamId: "TEAM123", keyId: "KEY456", privateKey: p8 }] });
    const apple = (await social.getSocialSettings("site-1")).providers.find((provider) => provider.kind === "apple")!;
    const now = Date.UTC(2026, 11, 22);
    const token = social.appleClientSecret(apple, now);
    const [head, body, signature] = token.split(".") as [string, string, string];
    expect(JSON.parse(Buffer.from(head, "base64url").toString())).toEqual({ alg: "ES256", kid: "KEY456" });
    const claims = JSON.parse(Buffer.from(body, "base64url").toString());
    expect(claims).toEqual({ iss: "TEAM123", iat: now / 1000, exp: now / 1000 + 86400, aud: "https://appleid.apple.com", sub: "com.example.web" });
    expect(verify("sha256", Buffer.from(`${head}.${body}`), { key: createPublicKey(p8), dsaEncoding: "ieee-p1363" }, Buffer.from(signature, "base64url"))).toBe(true);

    const provider = social.socialOidcProvider(apple);
    expect(provider).toMatchObject({ id: "apple", issuer: "https://appleid.apple.com", formPost: true, clientSecretCipher: "" });
    expect(provider.clientSecretFactory?.().split(".")).toHaveLength(3);
    expect(social.socialOidcProvider({ ...apple, kind: "google" }).formPost).toBeUndefined();
  });

  it("reads the name Apple sends once, and ignores anything else", () => {
    expect(social.appleUserName(JSON.stringify({ name: { firstName: " Ada ", lastName: "Lovelace" } }))).toBe("Ada Lovelace");
    expect(social.appleUserName("{not json")).toBe("");
    expect(social.appleUserName({ name: "Ada" })).toBe("");
    expect(social.appleUserName("x".repeat(3000))).toBe("");
  });
});

describe("usernameFrom", () => {
  it("uses the email's local part, or a neutral fallback", () => {
    expect(social.usernameFrom("Ada.Lovelace+shop@example.com")).toBe("ada.lovelaceshop");
    expect(social.usernameFrom("é@example.com")).toBe("member");
    expect(social.usernameFrom("-x-@example.com")).toBe("member");
  });
});
