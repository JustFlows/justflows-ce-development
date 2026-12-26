// SPDX-License-Identifier: MIT

import express from "express";
import type { AddressInfo } from "node:net";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Sign-in settings (justflows-ce#54): administrators only, the client secret
 * is write-only and kept when left blank, issuers must use https, and every
 * change is audited.
 */
process.env.APP_SECRET ||= "sign-in-settings-test-secret-32-characters";
delete process.env.JF_OIDC_ALLOW_HTTP;
delete process.env.JF_SAML_ALLOW_HTTP;

const state = vi.hoisted(() => ({ settings: new Map<string, unknown>(), audits: [] as string[] }));

vi.mock("../../../../src/middleware/auth.js", () => ({
  requireRole: (...roles: string[]) => (req: express.Request, res: express.Response, next: express.NextFunction) => {
    const role = req.header("x-test-role");
    if (!role) return void res.status(401).json({ error: "Unauthorized" });
    if (!roles.includes(role)) return void res.status(403).json({ error: "Forbidden" });
    next();
  },
}));
vi.mock("../../../../src/lib/settings/site-settings.js", () => ({
  getSiteId: async () => "site-1",
  getSiteSetting: async (_siteId: string, key: string) => state.settings.get(key) ?? null,
  setSiteSetting: async (_siteId: string, key: string, value: unknown) => void state.settings.set(key, value),
}));
vi.mock("../../../../src/lib/security/audit-log.js", () => ({
  auditFromRequest: (_req: unknown, action: string) => state.audits.push(action),
  auditLog: () => undefined,
  auditContext: () => ({}),
}));
vi.mock("../../../../src/lib/auth/assignable-roles.js", () => ({
  listAssignableRoles: async () => [{ id: "administrator", label: "Administrator" }, { id: "editor", label: "Editor" }],
}));
vi.mock("../../../../src/lib/ai/ai-settings.js", () => ({ publicOrigin: () => "https://site.example" }));

const { default: securityRoutes } = await import("../../../../src/routes/system/security.js");

const app = express();
app.use(express.json());
app.use("/api/security", securityRoutes);
const server = app.listen(0);
await new Promise((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/security/sign-in`;
afterAll(() => new Promise((resolve) => server.close(() => resolve(null))));

async function call(method: "GET" | "PUT", role: string | null, body?: unknown) {
  const res = await fetch(base, {
    method,
    headers: { "content-type": "application/json", ...(role ? { "x-test-role": role } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, body: (await res.json()) as Record<string, any> };
}

const provider = { id: "corp", name: "Corp SSO", issuer: "https://login.corp.example", clientId: "justflows", clientSecret: "shh", allowedDomains: ["Corp.Example"] };

beforeEach(() => {
  state.settings.clear();
  state.audits = [];
});

describe("sign-in settings route", () => {
  it("is for administrators only", async () => {
    expect((await call("GET", null)).status).toBe(401);
    expect((await call("GET", "editor")).status).toBe(403);
    expect((await call("PUT", "editor", { mfa: { requiredRoles: [] } })).status).toBe(403);
    const ok = await call("GET", "administrator");
    expect(ok.status).toBe(200);
    expect(ok.body.roles).toEqual([{ id: "administrator", name: "Administrator" }, { id: "editor", name: "Editor" }]);
    expect(ok.body.callbackBase).toBe("https://site.example/api/auth/oidc/");
    expect(ok.body.samlMetadataBase).toBe("https://site.example/api/auth/saml/");
    expect(ok.body.samlProviders).toEqual([]);
  });

  it("saves the MFA policy and providers, never returns the secret, and keeps it when left blank", async () => {
    const saved = await call("PUT", "administrator", { mfa: { requiredRoles: ["administrator"] }, providers: [provider] });
    expect(saved.status).toBe(200);
    expect(saved.body.mfa).toEqual({ requiredRoles: ["administrator"] });
    expect(saved.body.providers[0]).toMatchObject({ id: "corp", clientSecretSet: true, allowedDomains: ["corp.example"], scopes: ["openid", "email", "profile"] });
    expect(JSON.stringify(saved.body)).not.toContain("shh");
    const stored = state.settings.get("security.oidc") as { providers: Array<{ clientSecretCipher: string }> };
    expect(stored.providers[0]!.clientSecretCipher).not.toContain("shh");
    expect(state.audits).toEqual(["security.mfa_policy_changed", "security.oidc_providers_changed"]);

    const { clientSecret: _omit, ...withoutSecret } = provider;
    const kept = await call("PUT", "administrator", { providers: [{ ...withoutSecret, name: "Corp" }] });
    expect(kept.body.providers[0]).toMatchObject({ name: "Corp", clientSecretSet: true });
    expect((state.settings.get("security.oidc") as { providers: Array<{ clientSecretCipher: string }> }).providers[0]!.clientSecretCipher).toBe(stored.providers[0]!.clientSecretCipher);
  });

  it("refuses plain-http issuers, duplicate ids, and unknown role formats", async () => {
    expect((await call("PUT", "administrator", { providers: [{ ...provider, issuer: "http://login.corp.example" }] })).status).toBe(400);
    expect((await call("PUT", "administrator", { providers: [provider, provider] })).status).toBe(400);
    expect((await call("PUT", "administrator", { mfa: { requiredRoles: ["Bad Role"] } })).status).toBe(400);
    expect(state.settings.size).toBe(0);
  });

  it("saves a SAML provider from metadata, never returns its key, and keeps the certificate when left blank", async () => {
    const { generate } = await import("selfsigned");
    const generated = await generate([{ name: "commonName", value: "Test IdP" }], { algorithm: "sha256", keySize: 2048 });
    const certificate = generated.cert.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "");
    const metadataXml = `<EntityDescriptor xmlns="urn:oasis:names:tc:SAML:2.0:metadata" entityID="https://idp.example/metadata"><IDPSSODescriptor protocolSupportEnumeration="urn:oasis:names:tc:SAML:2.0:protocol"><KeyDescriptor use="signing"><KeyInfo xmlns="http://www.w3.org/2000/09/xmldsig#"><X509Data><ds:X509Certificate>${certificate}</ds:X509Certificate></X509Data></KeyInfo></KeyDescriptor><SingleSignOnService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect" Location="https://idp.example/sso"/></IDPSSODescriptor></EntityDescriptor>`;
    const saved = await call("PUT", "administrator", { samlProviders: [{ id: "corp", name: "Corp SAML", metadataXml, allowedDomains: ["Corp.Example"] }] });
    expect(saved.status).toBe(200);
    expect(saved.body.samlProviders[0]).toMatchObject({ id: "corp", idpEntityId: "https://idp.example/metadata", ssoUrl: "https://idp.example/sso", certificateSet: true, allowedDomains: ["corp.example"] });
    expect(JSON.stringify(saved.body)).not.toContain("PRIVATE KEY");
    expect(JSON.stringify(saved.body)).not.toContain(certificate);
    const stored = state.settings.get("security.saml") as { providers: Array<{ spKeyCipher: string; certificates: string[] }> };
    expect(stored.providers[0]!.spKeyCipher).not.toContain("PRIVATE KEY");
    expect(state.audits).toEqual(["security.saml_providers_changed"]);

    const kept = await call("PUT", "administrator", { samlProviders: [{ id: "corp", name: "Corp", idpEntityId: "https://idp.example/metadata", ssoUrl: "https://idp.example/sso", certificate: "" }] });
    expect(kept.body.samlProviders[0]).toMatchObject({ name: "Corp", certificateSet: true });
    expect((state.settings.get("security.saml") as { providers: Array<{ spKeyCipher: string }> }).providers[0]!.spKeyCipher).toBe(stored.providers[0]!.spKeyCipher);
    expect((await call("PUT", "administrator", { samlProviders: [{ id: "corp", name: "Corp", idpEntityId: "https://idp.example/metadata", ssoUrl: "http://idp.example/sso", certificate: generated.cert }] })).status).toBe(400);
  });

  it("saves members' social sign-in with write-only secrets, its redirect URIs, and an audit entry", async () => {
    const first = await call("GET", "administrator");
    expect(first.body.social).toEqual({
      createAccounts: false,
      providers: [
        expect.objectContaining({ kind: "google", enabled: false, clientSecretSet: false, redirectUri: "https://site.example/api/auth/oidc/social/google/callback" }),
        expect.objectContaining({ kind: "apple", enabled: false, privateKeySet: false, redirectUri: "https://site.example/api/auth/oidc/social/apple/callback" }),
      ],
    });
    const saved = await call("PUT", "administrator", { social: { createAccounts: true, providers: [{ kind: "google", enabled: true, clientId: "client.apps", clientSecret: "shh" }] } });
    expect(saved.status).toBe(200);
    expect(saved.body.social.createAccounts).toBe(true);
    expect(saved.body.social.providers[0]).toMatchObject({ kind: "google", enabled: true, clientId: "client.apps", clientSecretSet: true });
    expect(JSON.stringify(saved.body)).not.toContain("shh");
    expect(state.audits).toEqual(["security.social_sign_in_changed"]);
    /** Saving the same again is not a change. */
    await call("PUT", "administrator", { social: { createAccounts: true, providers: [{ kind: "google", enabled: true, clientId: "client.apps" }] } });
    expect(state.audits).toEqual(["security.social_sign_in_changed"]);
    expect((await call("PUT", "administrator", { social: { providers: [{ kind: "apple", enabled: true, clientId: "com.example.web" }] } })).status).toBe(400);
    expect((await call("PUT", "editor", { social: { createAccounts: true } })).status).toBe(403);
  });
});
