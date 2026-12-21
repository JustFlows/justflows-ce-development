import { describe, expect, it } from "vitest";
import { PluginDiagnosticRegistry } from "../../src/diagnostic-registry.js";

describe("PluginDiagnosticRegistry", () => {
  it("namespaces, runs, and removes plugin checks", async () => {
    const registry = new PluginDiagnosticRegistry();
    registry.register("acme.demo", {
      id: "provider",
      label: "Provider",
      run: () => ({ status: "ok", summary: "Ready" }),
    });
    expect(await registry.run()).toEqual([
      {
        pluginId: "acme.demo",
        id: "provider",
        label: "Provider",
        result: { status: "ok", summary: "Ready" },
      },
    ]);
    registry.removePlugin("acme.demo");
    expect(registry.list()).toEqual([]);
  });

  it("converts check failures into safe error results", async () => {
    const registry = new PluginDiagnosticRegistry();
    registry.register("acme.demo", {
      id: "broken",
      label: "Broken",
      run: () => {
        throw new Error("Unavailable");
      },
    });
    expect((await registry.run())[0]?.result).toEqual({ status: "error", summary: "Unavailable" });
  });

  it("runs an allSites check through the host's runner, and on the current site without one", async () => {
    const registry = new PluginDiagnosticRegistry();
    const run = () => ({ status: "ok" as const, summary: "This site" });
    registry.register("acme.demo", { id: "everywhere", label: "Everywhere", allSites: true, run });
    registry.register("acme.demo", { id: "here", label: "Here", run });
    const runner = async (check: { pluginId: string; id: string }) => ({ status: "warning" as const, summary: `${check.pluginId}/${check.id} on every site` });
    const results = await registry.run(5_000, { allSites: runner });
    expect(results.map((item) => item.result.summary)).toEqual(["acme.demo/everywhere on every site", "This site"]);
    expect((await registry.run())[0]?.result).toEqual({ status: "ok", summary: "This site" });
  });

  it("bounds an allSites check by its own time limit", async () => {
    const registry = new PluginDiagnosticRegistry();
    registry.register("acme.demo", { id: "slow", label: "Slow", allSites: true, run: () => ({ status: "ok", summary: "x" }) });
    const never = () => new Promise<never>(() => {});
    const results = await registry.run(5_000, { allSites: never, allSitesTimeoutMs: 10 });
    expect(results[0]?.result).toEqual({ status: "error", summary: "Check timed out" });
  });
});
