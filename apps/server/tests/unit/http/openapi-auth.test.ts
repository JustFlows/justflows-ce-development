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
      ["/login", "/logout", "/me", "/openapi.json", "/password", "/password/forgot", "/password/reset", "/password/reset/verify", "/register", "/registration"].sort(),
    );
    expect(AUTH_API_OPENAPI.paths["/password/forgot"].get).toBeDefined();
    expect(AUTH_API_OPENAPI.paths["/password/forgot"].post).toBeDefined();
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
    expect(names).toEqual(["X-Justflows-Shopper", "X-Justflows-Shopper-IP", "X-Justflows-Shopper-Agent"]);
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
