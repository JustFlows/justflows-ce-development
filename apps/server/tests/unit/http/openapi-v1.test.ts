import { describe, expect, it } from "vitest";
import { PUBLIC_API_OPENAPI } from "../../../src/lib/http/openapi-v1.js";

describe("public OpenAPI document", () => {
  it("describes the v1 content, types, media, and menus surfaces", () => {
    expect(PUBLIC_API_OPENAPI.openapi).toBe("3.1.0");
    expect(PUBLIC_API_OPENAPI.paths["/content"]).toBeDefined();
    expect(PUBLIC_API_OPENAPI.paths["/content/{slug}"]).toBeDefined();
    expect(PUBLIC_API_OPENAPI.paths["/content-types"]).toBeDefined();
    expect(PUBLIC_API_OPENAPI.paths["/media"]).toBeDefined();
    expect(PUBLIC_API_OPENAPI.paths["/menus"]).toBeDefined();
    expect(PUBLIC_API_OPENAPI.paths["/openapi.json"]).toBeDefined();
  });

  it("documents the read token of the restricted mode as optional (justflows-ce#406)", () => {
    expect(PUBLIC_API_OPENAPI.components.securitySchemes.readToken).toMatchObject({ type: "http", scheme: "bearer" });
    expect(PUBLIC_API_OPENAPI.security).toEqual([{}, { readToken: [] }]);
    expect(PUBLIC_API_OPENAPI.info.description).toContain("Restricted");
  });
});
