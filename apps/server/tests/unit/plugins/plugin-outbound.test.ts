// SPDX-License-Identifier: MIT
import { afterEach, describe, expect, it, vi } from "vitest";
import { createPluginOutboundApi, OUTBOUND_MAX_BYTES, privateEndpointOrigins } from "../../../src/lib/plugins/plugin-outbound.js";

/** Route pinned requests back to the stubbed global fetch, as the safe-fetch tests do. */
vi.mock("../../../src/lib/security/pinned-fetch.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/lib/security/pinned-fetch.js")>()),
  pinnedFetch: (url: URL | string, { allowPrivate: _allowPrivate, ...init }: RequestInit & { allowPrivate?: boolean } = {}) =>
    fetch(url, init),
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("ctx.outbound", () => {
  it("returns the status, headers without cookies, and text body", async () => {
    const fetchMock = vi.fn(async () => new Response("BEGIN:VCALENDAR", { status: 200, headers: { "content-type": "text/calendar", "set-cookie": "a=b" } }));
    vi.stubGlobal("fetch", fetchMock);
    const result = await createPluginOutboundApi("acme.cal").fetch("https://93.184.216.34/cal.ics");
    expect(result).toMatchObject({ ok: true, status: 200, body: "BEGIN:VCALENDAR" });
    if (!result.ok) throw new Error("expected ok");
    expect(result.headers["content-type"]).toBe("text/calendar");
    expect(result.headers["set-cookie"]).toBeUndefined();
    const init = (fetchMock.mock.calls[0] as unknown as [unknown, RequestInit])[1];
    expect((init.headers as Record<string, string>)["user-agent"]).toContain("acme.cal");
  });

  it("refuses private addresses and redirects to them without throwing", async () => {
    const api = createPluginOutboundApi("acme.cal");
    expect(await api.fetch("http://127.0.0.1/x")).toMatchObject({ ok: false, code: "blocked" });
    expect(await api.fetch("http://169.254.169.254/latest/meta-data")).toMatchObject({ ok: false, code: "blocked" });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 302, headers: { location: "http://10.0.0.1/" } })));
    expect(await api.fetch("https://93.184.216.34/cal.ics")).toMatchObject({ ok: false, code: "blocked" });
  });

  it("reports bodies over the limit and unknown methods", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(new Uint8Array(4096))));
    const api = createPluginOutboundApi("acme.cal");
    expect(await api.fetch("https://93.184.216.34/big", { maxBytes: 1024 })).toMatchObject({ ok: false, code: "too_large" });
    expect(await api.fetch("https://93.184.216.34/x", { method: "TRACE" as never })).toMatchObject({ ok: false, code: "failed" });
  });

  it("lets a plugin ask for up to 40 MiB and caps a larger ask there", async () => {
    expect(OUTBOUND_MAX_BYTES).toBe(40 * 1_048_576);
    const api = createPluginOutboundApi("acme.feed");
    vi.stubGlobal("fetch", vi.fn(async () => new Response("x", { headers: { "content-length": String(30 * 1_048_576) } })));
    expect(await api.fetch("https://93.184.216.34/feed.xml", { maxBytes: 35 * 1_048_576 })).toMatchObject({ ok: true });
    vi.stubGlobal("fetch", vi.fn(async () => new Response("x", { headers: { "content-length": String(41 * 1_048_576) } })));
    expect(await api.fetch("https://93.184.216.34/feed.xml", { maxBytes: 100 * 1_048_576 })).toMatchObject({ ok: false, code: "too_large" });
  });
});

describe("private endpoints the operator allows (PLUGIN_PRIVATE_ENDPOINTS)", () => {
  it("reads one exact origin per plugin and ignores malformed entries", () => {
    const value = "acme.search=http://127.0.0.1:8108/ignored/path, other.plugin=http://10.0.0.5:9200 acme.search=https://search.internal acme.search=ftp://x bad acme.search=http://u:p@10.0.0.9 =http://1.2.3.4";
    expect([...privateEndpointOrigins("acme.search", value)]).toEqual(["http://127.0.0.1:8108", "https://search.internal"]);
    expect([...privateEndpointOrigins("other.plugin", value)]).toEqual(["http://10.0.0.5:9200"]);
    expect([...privateEndpointOrigins("acme.cal", value)]).toEqual([]);
    expect([...privateEndpointOrigins("acme.search", "")]).toEqual([]);
  });

  it("lets only the named plugin reach only that origin", async () => {
    vi.stubEnv("PLUGIN_PRIVATE_ENDPOINTS", "acme.search=http://127.0.0.1:8108");
    const fetchMock = vi.fn(async () => new Response('{"ok":true}', { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    expect(await createPluginOutboundApi("acme.search").fetch("http://127.0.0.1:8108/health")).toMatchObject({ ok: true, body: '{"ok":true}' });
    /** Another port, another host, another plugin: still refused. */
    expect(await createPluginOutboundApi("acme.search").fetch("http://127.0.0.1:8109/health")).toMatchObject({ ok: false, code: "blocked" });
    expect(await createPluginOutboundApi("acme.search").fetch("http://10.0.0.1:8108/health")).toMatchObject({ ok: false, code: "blocked" });
    expect(await createPluginOutboundApi("acme.cal").fetch("http://127.0.0.1:8108/health")).toMatchObject({ ok: false, code: "blocked" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not follow a redirect from an allowed endpoint", async () => {
    vi.stubEnv("PLUGIN_PRIVATE_ENDPOINTS", "acme.search=http://127.0.0.1:8108");
    const fetchMock = vi.fn(async () => new Response(null, { status: 302, headers: { location: "http://169.254.169.254/" } }));
    vi.stubGlobal("fetch", fetchMock);
    expect(await createPluginOutboundApi("acme.search").fetch("http://127.0.0.1:8108/x")).toMatchObject({ ok: true, status: 302 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect((fetchMock.mock.calls[0] as unknown as [unknown, RequestInit])[1].redirect).toBe("manual");
  });

  it("keeps the size limit and the timeout", async () => {
    vi.stubEnv("PLUGIN_PRIVATE_ENDPOINTS", "acme.search=http://127.0.0.1:8108");
    vi.stubGlobal("fetch", vi.fn(async () => new Response(new Uint8Array(4096))));
    expect(await createPluginOutboundApi("acme.search").fetch("http://127.0.0.1:8108/big", { maxBytes: 1024 })).toMatchObject({ ok: false, code: "too_large" });
    vi.stubGlobal("fetch", vi.fn(async () => { throw Object.assign(new Error("timed out"), { name: "TimeoutError" }); }));
    expect(await createPluginOutboundApi("acme.search").fetch("http://127.0.0.1:8108/slow", { timeoutMs: 10 })).toMatchObject({ ok: false, code: "timeout" });
  });
});
