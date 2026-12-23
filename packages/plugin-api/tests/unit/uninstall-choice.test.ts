import { describe, expect, it } from "vitest";
import { App, type AppConfig } from "@justflows/core";
import { pluginShouldDeleteData, type PluginContext, type PluginModule } from "@justflows/sdk";
import { PluginLoader } from "../../src/loader.js";
import { declaredUninstallDefault, resolveUninstallChoice } from "../../src/uninstall-choice.js";

const CONFIG = {
  env: "test",
  url: "http://localhost:3000",
  logLevel: "error",
} as unknown as AppConfig;

const keepByDefault = {
  settingsSchema: { deleteDataOnUninstall: { type: "boolean", label: "Remove data", default: false } },
};

describe("uninstall choices", () => {
  it("reads the default the manifest declares", () => {
    expect(declaredUninstallDefault(keepByDefault, "deleteDataOnUninstall")).toBe(false);
    expect(
      declaredUninstallDefault(
        { settingsSchema: { deleteDataOnUninstall: { type: "boolean", default: true } } },
        "deleteDataOnUninstall",
      ),
    ).toBe(true);
  });

  it("counts a declared setting without a default as off, like the unticked box", () => {
    expect(
      declaredUninstallDefault(
        { settingsSchema: { deleteDataOnUninstall: { type: "boolean", label: "Remove data" } } },
        "deleteDataOnUninstall",
      ),
    ).toBe(false);
  });

  it("knows no default when the plugin offers no such setting", () => {
    expect(declaredUninstallDefault({ settingsSchema: {} }, "deleteDataOnUninstall")).toBeUndefined();
    expect(declaredUninstallDefault(undefined, "deleteDataOnUninstall")).toBeUndefined();
  });

  it("never deletes on a never-saved choice whose declared default is off", () => {
    expect(resolveUninstallChoice(undefined, keepByDefault, "deleteDataOnUninstall")).toBe(false);
    expect(resolveUninstallChoice(null, keepByDefault, "deleteDataOnUninstall")).toBe(false);
  });

  it("lets a saved choice win over the default", () => {
    expect(resolveUninstallChoice(true, keepByDefault, "deleteDataOnUninstall")).toBe(true);
    expect(resolveUninstallChoice("1", keepByDefault, "deleteDataOnUninstall")).toBe(true);
    expect(resolveUninstallChoice("false", { settingsSchema: {} }, "deleteDataOnUninstall")).toBe(false);
  });

  it("still cleans up a plugin that offers no choice", () => {
    expect(resolveUninstallChoice(undefined, { settingsSchema: {} }, "deleteDataOnUninstall")).toBe(true);
  });
});

describe("deleteData() hook context", () => {
  function plugin(
    settingsSchema: Record<string, unknown> | undefined,
    seen: { value?: boolean },
  ): PluginModule {
    return {
      manifest: {
        id: "justflows.test",
        name: "Acme Test",
        version: "1.0.0",
        license: "GPL-2.0-or-later",
        permissions: [],
        main: "index.js",
        ...(settingsSchema ? { settingsSchema } : {}),
      } as PluginModule["manifest"],
      activate: () => undefined,
      deleteData: async (ctx: PluginContext) => {
        seen.value = await pluginShouldDeleteData(ctx);
      },
    };
  }

  async function run(module: PluginModule, saved?: unknown): Promise<void> {
    const app = new App(CONFIG);
    const loader = new PluginLoader(app);
    loader.register(module);
    if (saved !== undefined) await app.settings.set("site-1", "justflows.test:deleteDataOnUninstall", saved);
    await loader.deleteData("justflows.test", "site-1");
  }

  it("gives the declared default to a hook whose fallback would delete", async () => {
    const seen: { value?: boolean } = {};
    await run(plugin(keepByDefault.settingsSchema, seen));
    expect(seen.value).toBe(false);
  });

  it("gives the saved choice when there is one", async () => {
    const seen: { value?: boolean } = {};
    await run(plugin(keepByDefault.settingsSchema, seen), true);
    expect(seen.value).toBe(true);
  });

  it("leaves the hook's own fallback when the plugin offers no choice", async () => {
    const seen: { value?: boolean } = {};
    await run(plugin(undefined, seen));
    expect(seen.value).toBe(true);
  });
});
