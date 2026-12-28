// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

const root = path.resolve(import.meta.dirname, "../..");

/**
 * An upload replaces the files of a plugin the server has loaded. Watching them
 * restarts the dev server before it can answer, which the admin shows as
 * "Failed to fetch". The path is relative to apps/server: tsx does not match
 * a leading double star against files outside its working directory.
 */
test("the dev server does not restart when an installed plugin is replaced", () => {
  const { scripts } = JSON.parse(fs.readFileSync(path.join(root, "apps/server/package.json"), "utf8"));
  assert.match(scripts.dev, /^tsx watch /);
  assert.ok(scripts.dev.includes('--exclude "../../packages-installed/**"'), scripts.dev);
});
