// SPDX-License-Identifier: MIT

import { createPrivateKey, sign } from "node:crypto";
import { z } from "zod";
import { getSiteSetting, setSiteSetting } from "../settings/site-settings.js";
import { decryptSecret, encryptSecret } from "../security/secret-box.js";
import type { OidcProvider } from "./oidc.js";

/**
 * Social sign-in for members (#175): "Continue with Google" and "Continue with
 * Apple" on the site's own sign-in and registration pages. Each is an OpenID
 * Connect provider run through the same checked flow as staff single sign-on
 * (PKCE, state, nonce, ID token checks), but kept apart from it: these
 * providers never sign in a staff account, may create a member account on
 * first sign-in when the site allows it, and are linked and unlinked from the
 * member's account page. Stored per site under `members.socialLogin`.
 */

export const SOCIAL_SETTING_KEY = "members.socialLogin";
export const SOCIAL_KINDS = ["google", "apple"] as const;
export type SocialKind = (typeof SOCIAL_KINDS)[number];

/** Identities from these providers are stored as `social:<kind>`, never mixed with staff providers. */
export function socialIdentityId(kind: SocialKind): string {
  return `social:${kind}`;
}

const KIND_META: Record<SocialKind, { name: string; issuer: string; scopes: string[] }> = {
  google: { name: "Google", issuer: "https://accounts.google.com", scopes: ["openid", "email", "profile"] },
  apple: { name: "Apple", issuer: "https://appleid.apple.com", scopes: ["openid", "email", "name"] },
};

export interface SocialProvider {
  kind: SocialKind;
  enabled: boolean;
  /** Google: the OAuth client id. Apple: the Services ID. */
  clientId: string;
  /** Google only, encrypted with APP_SECRET. */
  clientSecretCipher: string;
  /** Apple only: the team id and key id of the Sign in with Apple key. */
  teamId: string;
  keyId: string;
  /** Apple only: the key's private key (.p8), encrypted with APP_SECRET. */
  privateKeyCipher: string;
}

export interface SocialSettings {
  /** Create a member account the first time someone signs in with a provider. */
  createAccounts: boolean;
  providers: SocialProvider[];
}

export interface SocialProviderView extends Omit<SocialProvider, "clientSecretCipher" | "privateKeyCipher"> {
  name: string;
  clientSecretSet: boolean;
  privateKeySet: boolean;
}

const InputSchema = z.object({
  createAccounts: z.boolean().default(false),
  providers: z.array(z.object({
    kind: z.enum(SOCIAL_KINDS),
    enabled: z.boolean().default(false),
    clientId: z.string().trim().max(512).default(""),
    /** Write-only. Blank keeps the stored value. */
    clientSecret: z.string().max(4096).optional(),
    teamId: z.string().trim().max(20).default(""),
    keyId: z.string().trim().max(20).default(""),
    /** Write-only. Blank keeps the stored value. */
    privateKey: z.string().max(8192).optional(),
  })).max(SOCIAL_KINDS.length).default([]),
});

function emptyProvider(kind: SocialKind): SocialProvider {
  return { kind, enabled: false, clientId: "", clientSecretCipher: "", teamId: "", keyId: "", privateKeyCipher: "" };
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** Settings as stored, with one entry per provider kind. */
export function normalizeSocialSettings(raw: unknown): SocialSettings {
  const row = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const stored = Array.isArray(row["providers"]) ? (row["providers"] as Array<Record<string, unknown>>) : [];
  return {
    createAccounts: row["createAccounts"] === true,
    providers: SOCIAL_KINDS.map((kind) => {
      const found = stored.find((item) => item && item["kind"] === kind);
      if (!found) return emptyProvider(kind);
      return {
        kind,
        enabled: found["enabled"] === true,
        clientId: str(found["clientId"]),
        clientSecretCipher: str(found["clientSecretCipher"]),
        teamId: str(found["teamId"]),
        keyId: str(found["keyId"]),
        privateKeyCipher: str(found["privateKeyCipher"]),
      };
    }),
  };
}

export async function getSocialSettings(siteId: string): Promise<SocialSettings> {
  return normalizeSocialSettings(await getSiteSetting(siteId, SOCIAL_SETTING_KEY).catch(() => null));
}

/** Whether a provider has everything it needs to sign someone in. */
export function socialProviderReady(provider: SocialProvider): boolean {
  if (!provider.enabled || !provider.clientId) return false;
  if (provider.kind === "google") return Boolean(provider.clientSecretCipher);
  return Boolean(provider.teamId && provider.keyId && provider.privateKeyCipher);
}

export function socialProviderView(provider: SocialProvider): SocialProviderView {
  const { clientSecretCipher, privateKeyCipher, ...rest } = provider;
  return { ...rest, name: KIND_META[provider.kind].name, clientSecretSet: Boolean(clientSecretCipher), privateKeySet: Boolean(privateKeyCipher) };
}

/** The providers a visitor may use on this site, by name. */
export async function readySocialProviders(siteId: string): Promise<Array<{ id: SocialKind; name: string }>> {
  return (await getSocialSettings(siteId)).providers.filter(socialProviderReady).map((provider) => ({ id: provider.kind, name: KIND_META[provider.kind].name }));
}

/** Validate and store the settings. Secrets are write-only: blank keeps what is stored. */
export async function saveSocialSettings(siteId: string, raw: unknown): Promise<SocialSettings> {
  const parsed = InputSchema.safeParse(raw);
  if (!parsed.success) throw new Error(parsed.error.issues[0] ? `${parsed.error.issues[0].path.join(".")}: ${parsed.error.issues[0].message}` : "Invalid social sign-in settings");
  const existing = await getSocialSettings(siteId);
  const providers = SOCIAL_KINDS.map((kind): SocialProvider => {
    const before = existing.providers.find((item) => item.kind === kind) ?? emptyProvider(kind);
    const input = parsed.data.providers.find((item) => item.kind === kind);
    if (!input) return before;
    const secret = input.clientSecret?.trim();
    const key = input.privateKey?.trim();
    if (key) {
      try {
        createPrivateKey(key);
      } catch {
        throw new Error("Apple: the private key is not a valid .p8 key");
      }
    }
    const next: SocialProvider = {
      kind,
      enabled: input.enabled,
      clientId: input.clientId,
      clientSecretCipher: kind === "google" ? (secret ? encryptSecret(secret) : before.clientSecretCipher) : "",
      teamId: kind === "apple" ? input.teamId : "",
      keyId: kind === "apple" ? input.keyId : "",
      privateKeyCipher: kind === "apple" ? (key ? encryptSecret(key) : before.privateKeyCipher) : "",
    };
    if (next.enabled && !socialProviderReady(next)) {
      throw new Error(kind === "google" ? "Google: enter the client ID and client secret before turning it on" : "Apple: enter the Services ID, team ID, key ID and private key before turning it on");
    }
    return next;
  });
  const settings: SocialSettings = { createAccounts: parsed.data.createAccounts, providers };
  await setSiteSetting(siteId, SOCIAL_SETTING_KEY, settings);
  return settings;
}

/**
 * Apple's client secret: a token signed with the Sign in with Apple key (ES256),
 * valid for at most six months; one day here, as each discovery makes a new one.
 */
export function appleClientSecret(provider: Pick<SocialProvider, "clientId" | "teamId" | "keyId" | "privateKeyCipher">, now = Date.now()): string {
  const key = createPrivateKey(decryptSecret(provider.privateKeyCipher));
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const iat = Math.floor(now / 1000);
  const head = encode({ alg: "ES256", kid: provider.keyId });
  const body = encode({ iss: provider.teamId, iat, exp: iat + 24 * 60 * 60, aud: "https://appleid.apple.com", sub: provider.clientId });
  const signature = sign("sha256", Buffer.from(`${head}.${body}`), { key, dsaEncoding: "ieee-p1363" }).toString("base64url");
  return `${head}.${body}.${signature}`;
}

/** The provider as the OpenID Connect flow runs it. */
export function socialOidcProvider(provider: SocialProvider): OidcProvider {
  const meta = KIND_META[provider.kind];
  return {
    id: provider.kind,
    name: meta.name,
    enabled: provider.enabled,
    issuer: meta.issuer,
    clientId: provider.clientId,
    clientSecretCipher: provider.kind === "google" ? provider.clientSecretCipher : "",
    scopes: meta.scopes,
    allowedDomains: [],
    mfaAmr: [],
    mfaAcr: [],
    ...(provider.kind === "apple" ? { clientSecretFactory: () => appleClientSecret(provider), formPost: true } : {}),
  };
}

/** Apple sends the person's name only on the first sign-in, as the `user` form field. */
export function appleUserName(raw: unknown): string {
  if (typeof raw !== "string" || raw.length > 2000) return "";
  try {
    const value = JSON.parse(raw) as { name?: { firstName?: unknown; lastName?: unknown } };
    return [value.name?.firstName, value.name?.lastName].filter((part): part is string => typeof part === "string" && part.trim() !== "").map((part) => part.trim()).join(" ").slice(0, 255);
  } catch {
    return "";
  }
}

/** A username from the email's local part, made unique by the caller with a suffix. */
export function usernameFrom(email: string): string {
  const base = (email.split("@")[0] ?? "").toLowerCase().replace(/[^a-z0-9._-]+/g, "").replace(/^[._-]+|[._-]+$/g, "").slice(0, 40);
  return base.length >= 2 ? base : "member";
}
