import { describe, expect, it } from "vitest";
import { App, type AppConfig } from "@justflows/core";
import type { PluginContext, PluginModule } from "@justflows/sdk";
import { PluginLoader } from "../../src/loader.js";

const CONFIG = { env: "test", url: "http://localhost:3000", logLevel: "error" } as unknown as AppConfig;

function plugin(permissions: string[], seen: { ctx?: PluginContext }): PluginModule {
  return {
    manifest: { id: "acme.market", name: "Acme Market", version: "1.0.0", license: "MIT", permissions, main: "index.js" } as PluginModule["manifest"],
    activate: (ctx) => { seen.ctx = ctx; },
    deleteData: async () => undefined,
  };
}

async function setup(permissions: string[], allow = true) {
  const app = new App(CONFIG);
  const published: Array<{ event: string; siteId: string }> = [];
  const calls: unknown[] = [];
  const loader = new PluginLoader(app, {
    eventPublisher: async (event, _payload, siteId) => void published.push({ event, siteId }),
    emitForSite: async (siteId, emit, call) => {
      calls.push({ siteId, call });
      if (!allow) return false;
      await emit();
      return true;
    },
  });
  const seen: { ctx?: PluginContext } = {};
  loader.register(plugin(permissions, seen));
  await loader.activate("acme.market", "root-site");
  return { ctx: seen.ctx!, published, calls };
}

const emit = (ctx: PluginContext, options: Record<string, unknown>) =>
  ctx.hooks.emit("acme.market.alert" as never, { id: "1" } as never, options as never);

describe("emitting on another site (SDK 1.12.0)", () => {
  it("queues the webhook on the named site through the host", async () => {
    const { ctx, published, calls } = await setup(["platform:tenancy"]);
    await emit(ctx, { durable: true, siteId: "0f2c9a4e-1111-2222-3333-444455556666" });
    expect(published).toEqual([{ event: "acme.market.alert", siteId: "0f2c9a4e-1111-2222-3333-444455556666" }]);
    expect(calls).toEqual([{ siteId: "0f2c9a4e-1111-2222-3333-444455556666", call: { callerId: "acme.market", targetId: "acme.market", method: "EMIT", path: "acme.market.alert" } }]);
  });

  it("needs durable delivery and platform:tenancy", async () => {
    const allowed = await setup(["platform:tenancy"]);
    await expect(emit(allowed.ctx, { siteId: "0f2c9a4e-1111-2222-3333-444455556666" })).rejects.toThrow(/durable/);
    const without = await setup([]);
    await expect(emit(without.ctx, { durable: true, siteId: "0f2c9a4e-1111-2222-3333-444455556666" })).rejects.toThrow(/platform:tenancy/);
    expect(without.published).toEqual([]);
  });

  it("throws when the host refuses the site or the id is malformed", async () => {
    const refused = await setup(["platform:tenancy"], false);
    await expect(emit(refused.ctx, { durable: true, siteId: "0f2c9a4e-1111-2222-3333-444455556666" })).rejects.toThrow(/not available/);
    await expect(emit(refused.ctx, { durable: true, siteId: "../etc" })).rejects.toThrow(/cannot emit/);
    expect(refused.published).toEqual([]);
  });

  it("keeps emitting on the current site without siteId", async () => {
    const { ctx, published, calls } = await setup(["platform:tenancy"]);
    await emit(ctx, { durable: true });
    expect(published).toEqual([{ event: "acme.market.alert", siteId: "root-site" }]);
    expect(calls).toEqual([]);
  });
});
