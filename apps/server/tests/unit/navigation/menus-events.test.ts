// SPDX-License-Identifier: MIT

import { beforeEach, describe, expect, it, vi } from "vitest";

/** What the fake database holds and what the hooks received. */
const state = {
  menuExists: true,
  dispatched: [] as Array<{ event: string; payload: unknown; context: unknown }>,
  dispatchFails: false,
};

vi.mock("../../../src/lib/database/db.js", () => ({
  getDb: async () => ({
    query: async (sql: string, params: unknown[] = []) => {
      if (/SELECT original_slug, slug FROM menus/.test(sql)) return [{ original_slug: "footer", slug: "menu-trash-m1" }];
      if (/AND id != \?/.test(sql)) return [];
      if (!state.menuExists) return [];
      if (/SELECT \* FROM menus/.test(sql)) {
        return [{ id: "m1", site_id: params[0], slug: params[1], name: "Footer", items: "[]", design: null, draft_items: null, draft_design: null }];
      }
      return [{ id: "m1" }];
    },
    run: async () => ({ changes: 1 }),
    close: async () => {},
  }),
  resetDb: () => {},
}));

vi.mock("../../../src/lib/plugins/plugin-runtime.js", () => ({
  getRuntimeHooks: () => ({
    has: () => false,
    applyFilter: async (_name: string, value: unknown) => value,
    dispatchAction: async (event: string, payload: unknown, context: unknown) => {
      if (state.dispatchFails) throw new Error("listener failed");
      state.dispatched.push({ event, payload, context });
    },
  }),
}));

vi.mock("../../../src/lib/search/search-db.js", () => ({ indexSearchContent: async () => {} }));
vi.mock("../../../src/lib/static-export/on-demand-notify.js", () => ({ notifyOnDemand: async () => {} }));

const { createMenu, updateMenu, deleteMenu } = await import("../../../src/lib/navigation/menus-db.js");
const { restoreTrashItem } = await import("../../../src/lib/content/trash.js");
const { CORE_WEBHOOK_EVENTS } = await import("../../../src/lib/http/webhooks.js");

const events = () => state.dispatched.map(({ event, payload }) => [event, payload]);

describe("menu change events", () => {
  beforeEach(() => {
    state.menuExists = true;
    state.dispatched = [];
    state.dispatchFails = false;
  });

  it("are webhook events", () => {
    expect(CORE_WEBHOOK_EVENTS).toEqual(expect.arrayContaining(["menu.created", "menu.updated", "menu.deleted"]));
  });

  it("fire menu.created when a menu is added, with the site and slug", async () => {
    await createMenu("site-1", "footer", "Footer");
    expect(events()).toEqual([["menu.created", { siteId: "site-1", slug: "footer" }]]);
    expect(state.dispatched[0]!.context).toEqual({ siteId: "site-1", source: "system" });
  });

  it("fire menu.updated when the live menu changes, never for a draft", async () => {
    await updateMenu("site-1", "footer", { items: [], draft: true });
    expect(events()).toEqual([]);
    await updateMenu("site-1", "footer", { items: [] });
    expect(events()).toEqual([["menu.updated", { siteId: "site-1", slug: "footer" }]]);
  });

  it("fire nothing for a menu that does not exist", async () => {
    state.menuExists = false;
    expect(await updateMenu("site-1", "nope", { items: [] })).toBeNull();
    expect(await deleteMenu("site-1", "nope")).toBe(false);
    expect(events()).toEqual([]);
  });

  it("fire menu.deleted when a menu goes to the trash, and menu.created when it comes back", async () => {
    expect(await deleteMenu("site-1", "footer", "user-1")).toBe(true);
    await restoreTrashItem("site-1", "menu", "m1");
    expect(events()).toEqual([
      ["menu.deleted", { siteId: "site-1", slug: "footer" }],
      ["menu.created", { siteId: "site-1", slug: "footer" }],
    ]);
  });

  it("never fail the write when a listener throws", async () => {
    state.dispatchFails = true;
    await expect(createMenu("site-1", "footer", "Footer")).resolves.toMatchObject({ slug: "footer" });
  });
});
