// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";
import { AUTH_API_OPENAPI } from "../../../src/lib/http/openapi-auth.js";
import { MIN_PASSWORD_LENGTH } from "../../../src/lib/auth/password-policy.js";

/** Every `$ref` in a value, to check that each one resolves. */
function refs(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(refs);
  if (!value || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([key, entry]) => (key === "$ref" && typeof entry === "string" ? [entry] : refs(entry)));
}

describe("auth OpenAPI document", () => {
  it("describes the routes a frontend client's server calls", () => {
    expect(AUTH_API_OPENAPI.openapi).toBe("3.1.0");
    expect(AUTH_API_OPENAPI.servers).toEqual([{ url: "/api/auth" }]);
    expect(Object.keys(AUTH_API_OPENAPI.paths).sort()).toEqual(
      ["/email/confirm", "/email/confirm/resend", "/frontend/handoff", "/frontend/renew", "/frontend/token", "/login", "/logout", "/me", "/openapi.json", "/passkeys", "/passkeys/login/options", "/passkeys/login/verify", "/passkeys/register/options", "/passkeys/register/verify", "/passkeys/{id}", "/passkeys/{id}/revoke", "/password", "/password/forgot", "/password/reset", "/password/reset/verify", "/recovery-codes/regenerate", "/register", "/registration"].sort(),
    );
    expect(AUTH_API_OPENAPI.paths["/password/forgot"].get).toBeDefined();
    expect(AUTH_API_OPENAPI.paths["/password/forgot"].post).toBeDefined();
  });

  it("documents the email confirmation answers a frontend client acts on (#413)", () => {
    const code = (schema: unknown) => (schema as { properties: { code: { const: string } } }).properties.code.const;
    expect(code(AUTH_API_OPENAPI.paths["/login"].post.responses["403"].content["application/json"].schema)).toBe("email_unconfirmed");
    expect(code(AUTH_API_OPENAPI.paths["/email/confirm"].post.responses["400"].content["application/json"].schema)).toBe("confirm_link_invalid");
    expect(AUTH_API_OPENAPI.paths["/email/confirm/resend"].post.responses["200"]).toBeDefined();
  });

  it("documents the session handoff, and what the account may do (#435)", () => {
    const paths = AUTH_API_OPENAPI.paths;
    expect(paths["/frontend/handoff"].post.requestBody.content["application/json"].schema.required).toEqual(["returnUrl", "codeChallenge"]);
    expect(paths["/frontend/token"].post.requestBody.content["application/json"].schema.required).toEqual(["code", "codeVerifier"]);
    expect(paths["/me"].get.responses["200"].content["application/json"].schema.required).toContain("capabilities");
  });

  it("documents renewing the shopper's token (#436)", () => {
    const { post } = AUTH_API_OPENAPI.paths["/frontend/renew"];
    expect(post.responses["200"].content["application/json"].schema).toEqual({ $ref: "#/components/schemas/ShopperSignedIn" });
    expect(post.parameters.map((parameter) => parameter.name)).toContain("X-Justflows-Shopper");
  });

  it("documents passkeys for a frontend's shoppers (#438)", () => {
    const { paths, components } = AUTH_API_OPENAPI;
    expect(paths["/passkeys/login/verify"].post.responses["200"].content["application/json"].schema).toEqual({ $ref: "#/components/schemas/ShopperSignedIn" });
    expect(paths["/passkeys/login/verify"].post.parameters.map((parameter) => parameter.name)).not.toContain("X-Justflows-Shopper");
    const properties = (schema: unknown) => (schema as { properties: Record<string, unknown> }).properties;
    expect(properties(paths["/passkeys/register/verify"].post.responses["201"].content["application/json"].schema).recoveryCodes).toBeDefined();
    expect(properties(paths["/login"].post.requestBody.content["application/json"].schema).passkey).toEqual({ $ref: "#/components/schemas/PasskeyAnswer" });
    expect(components.schemas.SecondFactorRequired.properties.passkeyOptions).toEqual({ $ref: "#/components/schemas/PasskeyOptions" });
  });

  it("requires the frontend client key everywhere but on itself", () => {
    expect(AUTH_API_OPENAPI.security).toEqual([{ frontendClient: [] }]);
    expect(AUTH_API_OPENAPI.paths["/openapi.json"].get.security).toEqual([{}]);
  });

  it("answers sign-in and registration with a shopper token", () => {
    const signedIn = { $ref: "#/components/schemas/ShopperSignedIn" };
    expect(AUTH_API_OPENAPI.paths["/login"].post.responses["200"].content["application/json"].schema).toEqual(signedIn);
    expect(AUTH_API_OPENAPI.paths["/register"].post.responses["201"].content["application/json"].schema).toEqual(signedIn);
    expect(AUTH_API_OPENAPI.components.schemas.ShopperSignedIn.required).toContain("shopperToken");
  });

  it("documents the shopper headers and the password policy", () => {
    const names = AUTH_API_OPENAPI.paths["/me"].get.parameters.map((parameter) => parameter.name);
    expect(names).toEqual(["X-Justflows-Shopper", "X-Justflows-Shopper-IP", "X-Justflows-Shopper-Agent", "X-Justflows-Shopper-Locale"]);
    expect(AUTH_API_OPENAPI.paths["/login"].post.parameters.map((parameter) => parameter.name)).not.toContain("X-Justflows-Shopper");
    const body = AUTH_API_OPENAPI.paths["/register"].post.requestBody.content["application/json"].schema as {
      properties: { password: { minLength: number } };
    };
    expect(body.properties.password.minLength).toBe(MIN_PASSWORD_LENGTH);
  });

  it("only refers to schemas it defines", () => {
    for (const ref of refs(AUTH_API_OPENAPI.paths)) {
      const name = ref.replace("#/components/schemas/", "");
      expect(AUTH_API_OPENAPI.components.schemas).toHaveProperty(name);
    }
  });
});
