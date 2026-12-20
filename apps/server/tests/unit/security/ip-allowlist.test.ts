// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";
import { invalidIpEntries, IP_ALLOWLIST_MAX, ipOnAllowlist, normalizeIpAllowlist, parseIpEntry, unmapIpv4 } from "../../../src/lib/security/ip-allowlist.js";

describe("IP allowlists (justflows-ce#406)", () => {
  it("parses addresses and CIDR ranges of both families", () => {
    expect(parseIpEntry("203.0.113.7")).toEqual({ address: "203.0.113.7", prefix: 32, family: "ipv4" });
    expect(parseIpEntry(" 203.0.113.0/24 ")).toEqual({ address: "203.0.113.0", prefix: 24, family: "ipv4" });
    expect(parseIpEntry("2001:db8::/32")).toEqual({ address: "2001:db8::", prefix: 32, family: "ipv6" });
    expect(parseIpEntry("::ffff:198.51.100.1")).toEqual({ address: "198.51.100.1", prefix: 32, family: "ipv4" });
  });

  it("refuses anything that is not an address or range", () => {
    for (const bad of ["", "example.com", "203.0.113.0/33", "2001:db8::/129", "1.2.3.4/24/1", "1.2.3.4/x", "999.1.1.1", "a".repeat(65)]) {
      expect(parseIpEntry(bad), bad).toBeNull();
    }
    expect(invalidIpEntries(["10.0.0.1", "nope", "10.0.0.0/8"])).toEqual(["nope"]);
  });

  it("allows every address with an empty list", () => {
    expect(ipOnAllowlist([], "198.51.100.1")).toBe(true);
  });

  it("matches single addresses, ranges and IPv4-mapped clients", () => {
    const list = ["203.0.113.7", "10.0.0.0/8", "2001:db8::/32"];
    expect(ipOnAllowlist(list, "203.0.113.7")).toBe(true);
    expect(ipOnAllowlist(list, "::ffff:203.0.113.7")).toBe(true);
    expect(ipOnAllowlist(list, "10.250.3.4")).toBe(true);
    expect(ipOnAllowlist(list, "2001:db8:1::5")).toBe(true);
    expect(ipOnAllowlist(list, "203.0.113.8")).toBe(false);
    expect(ipOnAllowlist(list, "2001:db9::1")).toBe(false);
    expect(ipOnAllowlist(list, "not-an-ip")).toBe(false);
  });

  it("fails closed on a list holding only invalid entries", () => {
    expect(ipOnAllowlist(["typo"], "203.0.113.7")).toBe(false);
  });

  it("normalises a list: valid, trimmed, unique, capped", () => {
    expect(normalizeIpAllowlist([" 10.0.0.1 ", "10.0.0.1", "nope", 5, "2001:db8::/32"])).toEqual(["10.0.0.1", "2001:db8::/32"]);
    expect(normalizeIpAllowlist("10.0.0.1")).toEqual([]);
    expect(normalizeIpAllowlist(Array.from({ length: 60 }, (_, i) => `10.0.0.${String(i)}`))).toHaveLength(IP_ALLOWLIST_MAX);
    expect(unmapIpv4("::FFFF:1.2.3.4")).toBe("1.2.3.4");
  });
});
