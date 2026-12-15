// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";
import {
  contentFiltersToParams,
  DEFAULT_CONTENT_FILTERS,
  readContentFilters,
} from "../../src/lib/content-list-filters";
import { runLimited } from "../../src/lib/run-limited";

describe("content list filters", () => {
  it("round-trips through the address bar and drops unknown values", () => {
    const filters = { ...DEFAULT_CONTENT_FILTERS, type: "recipe", status: "draft" as const, author: "me" as const };
    expect(readContentFilters(contentFiltersToParams(filters))).toEqual(filters);
    expect(contentFiltersToParams(DEFAULT_CONTENT_FILTERS).toString()).toBe("");
    expect(readContentFilters(new URLSearchParams("status=gone&type=<x>&updated=1y"))).toEqual(DEFAULT_CONTENT_FILTERS);
  });

});

describe("runLimited", () => {
  it("keeps order, caps how many run at once, and survives failures", async () => {
    let running = 0;
    let peak = 0;
    const results = await runLimited([1, 2, 3, 4, 5], 2, async (n) => {
      running += 1;
      peak = Math.max(peak, running);
      await new Promise((resolve) => setTimeout(resolve, 5));
      running -= 1;
      if (n === 3) throw new Error("nope");
      return n * 10;
    });
    expect(peak).toBe(2);
    expect(results.map((result) => (result.ok ? result.value : "failed"))).toEqual([10, 20, "failed", 40, 50]);
  });
});

describe("term filter in the address bar", () => {
  it("reads a term id, drops a malformed one, and leaves it out when unset", async () => {
    const { readContentFilters, contentFiltersToParams } = await import("../../src/lib/content-list-filters");
    expect(readContentFilters(new URLSearchParams("term=6f1c2b9e-1d2a-4f3b-9c8d-7e6f5a4b3c2d")).term).toBe("6f1c2b9e-1d2a-4f3b-9c8d-7e6f5a4b3c2d");
    expect(readContentFilters(new URLSearchParams("term=x' or 1")).term).toBe("");
    expect(contentFiltersToParams(readContentFilters(new URLSearchParams(""))).has("term")).toBe(false);
  });
});
