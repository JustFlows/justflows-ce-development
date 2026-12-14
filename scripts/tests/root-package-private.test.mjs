// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

/**
 * The repository root is named `justflows`, the name the npm package will use (#382).
 * It stays private so a stray `npm publish` from the root cannot publish the whole
 * monorepo under that name; the real package is built from the production release (#384).
 */
test("the repository root package.json is private", () => {
  const manifest = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));
  assert.equal(manifest.private, true);
});
