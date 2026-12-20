// SPDX-License-Identifier: MIT

import { BlockList, isIP } from "node:net";

/**
 * IP allowlists: single addresses and CIDR ranges, IPv4 and IPv6 (justflows-ce#406).
 *
 * Used by the restricted public API and by API keys' own address lists. An
 * IPv4 client that reaches the server over a dual-stack socket shows up as
 * `::ffff:203.0.113.7`; it matches an IPv4 entry the same as `203.0.113.7`.
 */

/** Most entries one allowlist holds. */
export const IP_ALLOWLIST_MAX = 50;

export interface ParsedIpEntry {
  address: string;
  prefix: number;
  family: "ipv4" | "ipv6";
}

/** `::ffff:1.2.3.4` as `1.2.3.4`; any other address unchanged. */
export function unmapIpv4(ip: string): string {
  const match = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(ip.trim());
  return match ? match[1]! : ip.trim();
}

/** One entry (`203.0.113.7`, `203.0.113.0/24`, `2001:db8::/32`), or null when it is not one. */
export function parseIpEntry(value: string): ParsedIpEntry | null {
  const raw = value.trim();
  if (!raw || raw.length > 64) return null;
  const [addressPart, prefixPart, ...rest] = raw.split("/");
  if (rest.length > 0) return null;
  const address = unmapIpv4(addressPart ?? "");
  const version = isIP(address);
  if (version === 0) return null;
  const max = version === 4 ? 32 : 128;
  let prefix = max;
  if (prefixPart !== undefined) {
    if (!/^\d{1,3}$/.test(prefixPart)) return null;
    prefix = Number(prefixPart);
    if (prefix > max) return null;
  }
  return { address, prefix, family: version === 4 ? "ipv4" : "ipv6" };
}

/** The entries that are not valid addresses or ranges, for a validation message. */
export function invalidIpEntries(values: readonly string[]): string[] {
  return values.filter((value) => parseIpEntry(value) === null);
}

/** Trimmed, unique, valid entries in their written form, at most `IP_ALLOWLIST_MAX`. */
export function normalizeIpAllowlist(values: unknown): string[] {
  if (!Array.isArray(values)) return [];
  const seen = new Set<string>();
  for (const value of values) {
    if (typeof value !== "string") continue;
    const entry = value.trim();
    if (parseIpEntry(entry)) seen.add(entry);
  }
  return [...seen].slice(0, IP_ALLOWLIST_MAX);
}

/**
 * Whether `ip` is on the list. An empty list allows every address; an entry
 * that does not parse never matches, so a typo fails closed.
 */
export function ipOnAllowlist(entries: readonly string[], ip: string): boolean {
  if (entries.length === 0) return true;
  const client = unmapIpv4(ip);
  const family = isIP(client);
  if (family === 0) return false;
  const list = new BlockList();
  for (const value of entries) {
    const entry = parseIpEntry(value);
    if (!entry) continue;
    if (entry.prefix === (entry.family === "ipv4" ? 32 : 128)) list.addAddress(entry.address, entry.family);
    else list.addSubnet(entry.address, entry.prefix, entry.family);
  }
  return list.check(client, family === 4 ? "ipv4" : "ipv6");
}
