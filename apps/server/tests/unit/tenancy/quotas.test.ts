// SPDX-License-Identifier: MIT

import { beforeEach, describe, expect, it, vi } from "vitest";

const control = {
  query: vi.fn(async (_sql: string, _params?: readonly unknown[]): Promise<Array<Record<string, unknown>>> => []),
  run: vi.fn(async (_sql: string, _params?: readonly unknown[]): Promise<void> => undefined),
  transaction: vi.fn(async (fn: (tx: { run: typeof control.run; query: typeof control.query }) => Promise<void>) => {
    await fn(control);
  }),
};

vi.mock("../../../src/lib/database/db.js", () => ({
  getControlDb: async () => control,
  runWithControlDatabase: async (_client: unknown, work: () => Promise<unknown>) => work(),
  getDb: async () => control,
  runWithDatabase: async (_client: unknown, fn: () => Promise<unknown>) => fn(),
}));

/** A `quota.effectiveLimit` filter a test sets; none passes the stored value on. */
const effective = vi.hoisted(() => ({ filter: null as ((value: unknown, event: { key: string }) => unknown) | null }));
vi.mock("../../../src/lib/plugins/plugin-runtime.js", () => ({
  getRuntimeHooks: () => ({
    applyFilter: async (_name: string, value: unknown, event: { key: string }) => (effective.filter ? effective.filter(value, event) : value),
    dispatchAction: async () => undefined,
  }),
}));

/** Features a test holds off for the site's workspace (#408). */
const held = vi.hoisted(() => ({ keys: new Set<string>() }));
vi.mock("../../../src/lib/tenancy/feature-holds.js", () => ({ heldFeaturesForSite: async () => held.keys }));

vi.mock("../../../src/lib/tenancy/connections.js", () => ({
  separateDatabaseForSite: async () => null,
  borrowSeparateDatabase: async () => null,
}));

const TENANT = "155ca2c8-713b-4e65-a5da-7fd309f088fc";
const SITE = "5e291899-3229-49bb-bc32-bed27379ead6";

describe("quota decisions", () => {
  it("lets a filter tighten a limit and refuses to raise it", async () => {
    const { clampQuotaLimit, quotaDecision } = await import("../../../src/lib/tenancy/quotas.js");
    expect(clampQuotaLimit(10, 4)).toBe(4);
    expect(clampQuotaLimit(10, 20)).toBe(10);
    expect(clampQuotaLimit(10, null)).toBe(10);
    expect(clampQuotaLimit(null, 3)).toBe(3);
    expect(clampQuotaLimit(null, "nope")).toBeNull();
    expect(quotaDecision(2, 1, null)).toEqual({ ok: true, limit: null, used: 2, remaining: null });
    expect(quotaDecision(2, 1, 2).ok).toBe(false);
    expect(quotaDecision(1, 1, 2)).toMatchObject({ ok: true, remaining: 1 });
  });
});

describe("enforceQuota", () => {
  beforeEach(() => {
    control.query.mockReset();
    control.run.mockReset();
  });

  it("allows a create when no limit is stored", async () => {
    control.query.mockImplementation(async (sql: string) => {
      if (sql.includes("quota_limits")) return [];
      if (sql.includes("FROM sites WHERE tenant_id")) return [{ total: 9 }];
      return [];
    });
    const { enforceQuota } = await import("../../../src/lib/tenancy/quotas.js");
    expect(await enforceQuota("sites", TENANT, 1)).toBeNull();
  });

  it("refuses another site when the workspace is at its limit", async () => {
    control.query.mockImplementation(async (sql: string) => {
      if (sql.includes("quota_limits")) return [{ meter_key: "sites", limit_value: 2 }];
      if (sql.includes("FROM sites WHERE tenant_id")) return [{ total: 2 }];
      return [];
    });
    const { enforceQuota } = await import("../../../src/lib/tenancy/quotas.js");
    const block = await enforceQuota("sites", TENANT, 1);
    expect(block).toMatchObject({ status: 409, code: "quota_exceeded", meter: "sites" });
  });

  it("counts only this site's active plugins and blocks the next activation at the limit", async () => {
    let active = 0;
    control.query.mockImplementation(async (sql: string, params?: readonly unknown[]) => {
      if (sql.includes("quota_limits")) return [{ meter_key: "plugins", limit_value: 3 }];
      if (sql.includes("FROM sites s JOIN tenants")) return [{ tenant_id: TENANT, database_choice: "shared", database_mode: "shared" }];
      if (sql.includes("FROM plugins")) {
        expect(sql).toContain("site_id = ? AND status = 'active'");
        expect(params).toEqual([SITE]);
        return [{ total: active }];
      }
      return [];
    });
    const { enforceQuota } = await import("../../../src/lib/tenancy/quotas.js");
    expect(await enforceQuota("plugins", SITE)).toBeNull();
    active = 2;
    expect(await enforceQuota("plugins", SITE)).toBeNull();
    active = 3;
    expect(await enforceQuota("plugins", SITE)).toMatchObject({ status: 409, error: "The limit for Active plugins has been reached (3)." });
    expect(control.query.mock.calls.some(([sql]) => sql.includes("FROM plugins"))).toBe(true);
  });

  it("does not count guest accounts as users, in an isolated or a shared workspace", async () => {
    let mode = "isolated";
    const counted: string[] = [];
    control.query.mockImplementation(async (sql: string) => {
      if (sql.includes("quota_limits")) return [{ meter_key: "users", limit_value: 5 }];
      if (sql.includes("SELECT t.user_mode")) return [{ user_mode: mode }];
      if (sql.includes("FROM sites s JOIN tenants")) return [{ tenant_id: TENANT, database_choice: "shared", database_mode: "shared" }];
      if (sql.includes("COUNT(*) AS total") && sql.includes("users")) {
        counted.push(sql);
        return [{ total: 4 }];
      }
      return [];
    });
    const { enforceQuota } = await import("../../../src/lib/tenancy/quotas.js");
    expect(await enforceQuota("users", SITE)).toBeNull();
    mode = "shared";
    expect(await enforceQuota("users", SITE)).toBeNull();
    expect(counted).toHaveLength(2);
    expect(counted[0]).toContain("role <> 'guest'");
    expect(counted[1]).toContain("u.role <> 'guest'");
    expect(counted[1]).toContain("m.role <> 'guest'");
  });

  it("rejects a meter on the wrong scope and saves one the plugin registered", async () => {
    const { registerPluginMeter, replaceQuotaLimits, unregisterPluginMeters } = await import("../../../src/lib/tenancy/quotas.js");
    expect(() => registerPluginMeter("acme.shop", { key: "other.products", scope: "site", label: "Products", unit: "count" })).toThrow(/acme\.shop/);
    const dispose = registerPluginMeter("acme.shop", {
      key: "acme.shop.products",
      scope: "site",
      label: "Products",
      unit: "count",
    });
    const wrongScope = await replaceQuotaLimits("workspace", TENANT, { "acme.shop.products": 5 }, null);
    expect(wrongScope).toMatchObject({ ok: false, status: 400 });
    control.query.mockImplementation(async (sql: string) => {
      if (sql.includes("FROM sites WHERE id")) return [{ id: SITE }];
      if (sql.includes("storage_quota_locks")) return [{ site_id: SITE }];
      if (sql.includes("quota_limits")) return [];
      if (sql.includes("user_mode")) return [{ user_mode: "isolated" }];
      if (sql.includes("COUNT(*)") || sql.includes("SUM(size_bytes)")) return [{ total: 0 }];
      return [];
    });
    const saved = await replaceQuotaLimits("site", SITE, { "acme.shop.products": 5 }, null);
    expect(saved.ok).toBe(true);
    expect(control.run).toHaveBeenCalled();
    dispose();
    unregisterPluginMeters("acme.shop");
  });
});

describe("large quota assignments", () => {
  beforeEach(() => {
    control.query.mockReset();
    control.run.mockReset();
  });

  it("saves and clears more than 50 displayed meters while validating every field", async () => {
    const { listQuotaDefaultMeters, registerPluginMeter, replaceQuotaDefaults, replaceQuotaLimits, unregisterPluginMeters } = await import("../../../src/lib/tenancy/quotas.js");
    const pluginId = "acme.large";
    let defaults: unknown = null;
    control.query.mockImplementation(async (sql: string) => {
      if (sql.includes("platform_settings")) return defaults === null ? [] : [{ value: defaults }];
      if (sql.includes("FROM sites WHERE id")) return [{ id: SITE }];
      if (sql.includes("storage_quota_locks")) return [{ site_id: SITE }];
      return [];
    });
    control.run.mockImplementation(async (sql: string, params?: readonly unknown[]) => {
      if (sql.includes("platform_settings")) defaults = params?.[1];
    });
    try {
      for (let index = 0; index < 60; index++) {
        registerPluginMeter(pluginId, { key: `${pluginId}.meter${index}`, scope: "site", label: `Meter ${index}`, unit: "count" });
      }
      const displayed = await listQuotaDefaultMeters("site");
      const limits = Object.fromEntries(displayed.map((meter) => [meter.key, null])) as Record<string, number | null>;
      limits.users = 127;
      limits[`${pluginId}.meter0`] = 0;
      expect(Object.keys(limits).length).toBeGreaterThan(50);
      expect((await replaceQuotaLimits("site", SITE, limits, null)).ok).toBe(true);
      expect(control.run.mock.calls.some(([sql, params]) => sql.includes("INSERT INTO quota_limits") && params?.[2] === "users" && params?.[3] === 127)).toBe(true);
      expect(control.run.mock.calls.some(([sql, params]) => sql.includes("INSERT INTO quota_limits") && params?.[2] === `${pluginId}.meter0` && params?.[3] === 0)).toBe(true);
      const saved = await replaceQuotaDefaults("site", limits, null);
      expect(saved.ok).toBe(true);
      if (saved.ok) expect(saved.meters.find((meter) => meter.key === "users")?.limit).toBe(127);
      expect((await replaceQuotaDefaults("site", { ...limits, users: null }, null)).ok).toBe(true);
      expect((await replaceQuotaLimits("site", SITE, { ...limits, sites: 1 }, null))).toMatchObject({ ok: false, status: 400, error: 'Unknown quota meter "sites".' });
      expect((await replaceQuotaLimits("site", SITE, { ...limits, unknown: null }, null))).toMatchObject({ ok: false, status: 400, error: 'Unknown quota meter "unknown".' });
      expect((await replaceQuotaLimits("site", SITE, { ...limits, [`${pluginId}.meter59`]: -1 }, null))).toMatchObject({ ok: false, status: 400, error: "A quota limit must be a whole number, or empty for no limit." });
    } finally {
      unregisterPluginMeters(pluginId);
    }
  });
});

describe("quota defaults", () => {
  beforeEach(() => {
    control.query.mockReset();
    control.run.mockReset();
  });

  it("stores a workspace default and copies it onto a new workspace", async () => {
    let stored: unknown = null;
    control.query.mockImplementation(async (sql: string) => {
      if (sql.includes("platform_settings")) return stored == null ? [] : [{ value: stored }];
      if (sql.includes("quota_limits")) return [];
      return [];
    });
    control.run.mockImplementation(async (sql: string, params?: readonly unknown[]) => {
      if (sql.includes("platform_settings")) stored = params?.[1];
    });
    const { applyQuotaDefaults, replaceQuotaDefaults } = await import("../../../src/lib/tenancy/quotas.js");
    const wrong = await replaceQuotaDefaults("workspace", { users: 3 }, null);
    expect(wrong).toMatchObject({ ok: false, status: 400 });
    const saved = await replaceQuotaDefaults("workspace", { sites: 4 }, null);
    expect(saved.ok).toBe(true);
    if (saved.ok) expect(saved.meters.find((meter) => meter.key === "sites")?.limit).toBe(4);

    await applyQuotaDefaults("workspace", TENANT);
    const insert = control.run.mock.calls.find((call) => String(call[0]).includes("INSERT INTO quota_limits"));
    expect(insert?.[1]).toEqual([
      "workspace",
      TENANT,
      "sites",
      4,
      expect.any(String),
    ]);
  });

  it("clears a default back to unlimited and does not copy it", async () => {
    let stored: unknown = JSON.stringify({ workspace: { sites: 4 }, site: {} });
    control.query.mockImplementation(async (sql: string) => {
      if (sql.includes("platform_settings")) return [{ value: stored }];
      return [];
    });
    control.run.mockImplementation(async (sql: string, params?: readonly unknown[]) => {
      if (sql.includes("platform_settings")) stored = params?.[1];
    });
    const { applyQuotaDefaults, replaceQuotaDefaults } = await import("../../../src/lib/tenancy/quotas.js");
    const saved = await replaceQuotaDefaults("workspace", { sites: null }, null);
    expect(saved.ok).toBe(true);
    if (saved.ok) expect(saved.meters.find((meter) => meter.key === "sites")?.limit).toBeNull();
    control.run.mockClear();
    await applyQuotaDefaults("workspace", TENANT);
    expect(control.run.mock.calls.some((call) => String(call[0]).includes("quota_limits"))).toBe(false);
  });

  it("lists a plugin content type on website defaults and copies that limit", async () => {
    let stored: unknown = null;
    control.query.mockImplementation(async (sql: string) => {
      if (sql.includes("platform_settings")) return stored == null ? [] : [{ value: stored }];
      if (sql.includes("FROM sites WHERE status")) return [{ id: SITE }];
      if (sql.includes("JOIN tenants")) return [{ tenant_id: TENANT, database_choice: "current", database_mode: "current" }];
      if (sql.includes("FROM content_types")) return [{ slug: "product", label: "Product" }, { slug: "post", label: "Post" }];
      if (sql.includes("quota_limits")) return [];
      return [];
    });
    control.run.mockImplementation(async (sql: string, params?: readonly unknown[]) => {
      if (sql.includes("platform_settings")) stored = params?.[1];
    });
    const { applyQuotaDefaults, listQuotaDefaultMeters, replaceQuotaDefaults } = await import("../../../src/lib/tenancy/quotas.js");
    const listed = await listQuotaDefaultMeters("site");
    expect(listed.some((meter) => meter.key === "content.product" && meter.label === "Product")).toBe(true);
    expect(listed.filter((meter) => meter.key === "content.post")).toHaveLength(1);

    const saved = await replaceQuotaDefaults("site", { "content.product": 12 }, null);
    expect(saved.ok).toBe(true);
    await applyQuotaDefaults("site", SITE);
    const insert = control.run.mock.calls.find((call) => String(call[0]).includes("INSERT INTO quota_limits") && String(call[1]).includes("content.product"));
    expect(insert?.[1]).toEqual(["site", SITE, "content.product", 12, expect.any(String)]);
  });

  it("treats a feature left unset as on and a stored zero as off", async () => {
    control.query.mockImplementation(async (sql: string) => {
      if (sql.includes("quota_limits") && sql.includes("feature.comments")) return [];
      if (sql.includes("quota_limits")) return [{ meter_key: "feature.comments", limit_value: 0 }];
      return [];
    });
    const { enforceQuota } = await import("../../../src/lib/tenancy/quotas.js");
    control.query.mockImplementation(async (sql: string) => (sql.includes("quota_limits") ? [] : []));
    expect(await enforceQuota("feature.comments", SITE, 0)).toBeNull();
    control.query.mockImplementation(async (sql: string) => (
      sql.includes("quota_limits") ? [{ meter_key: "feature.comments", limit_value: 0 }] : []
    ));
    expect(await enforceQuota("feature.comments", SITE, 0)).toMatchObject({ status: 403, code: "feature_disabled" });
  });
});

describe("flagsTurnedOff (#408)", () => {
  it("reads stored switches once and answers as checkQuota does, unknown and non-flag keys left out", async () => {
    control.query.mockReset();
    control.query.mockImplementation(async (sql: string) => (
      sql.includes("quota_limits") ? [{ meter_key: "feature.comments", limit_value: 0 }, { meter_key: "feature.trash", limit_value: 1 }, { meter_key: "users", limit_value: 0 }] : []
    ));
    const { flagsTurnedOff } = await import("../../../src/lib/tenancy/quotas.js");
    const off = await flagsTurnedOff(SITE, ["feature.comments", "feature.trash", "feature.design", "users", "feature.nope"]);
    expect([...off]).toEqual(["feature.comments"]);
    expect(control.query.mock.calls.filter(([sql]) => String(sql).includes("quota_limits"))).toHaveLength(1);
  });

  it("follows the quota.effectiveLimit filter, which may turn a switch off but never on", async () => {
    effective.filter = (value, event) => (event.key === "feature.design" ? 0 : event.key === "feature.comments" ? 5 : value);
    try {
      control.query.mockImplementation(async (sql: string) => (sql.includes("quota_limits") ? [{ meter_key: "feature.comments", limit_value: 0 }] : []));
      const { flagsTurnedOff } = await import("../../../src/lib/tenancy/quotas.js");
      expect([...(await flagsTurnedOff(SITE, ["feature.comments", "feature.design"]))].sort()).toEqual(["feature.comments", "feature.design"]);
    } finally {
      effective.filter = null;
    }
  });

  it("turns a held feature off whatever is stored, and never a plugin's own flag (#408)", async () => {
    held.keys = new Set(["feature.comments", "feature.contentType.product", "justflows.acme.enabled"]);
    try {
      control.query.mockReset();
      control.query.mockImplementation(async (sql: string) => (sql.includes("quota_limits") ? [{ meter_key: "feature.comments", limit_value: 1 }] : []));
      const { flagsTurnedOff, checkQuota } = await import("../../../src/lib/tenancy/quotas.js");
      expect([...(await flagsTurnedOff(SITE, ["feature.comments", "feature.contentType.product", "feature.trash"]))].sort()).toEqual(["feature.comments", "feature.contentType.product"]);
      expect(await checkQuota("feature.comments", SITE, { delta: 0 })).toMatchObject({ ok: false, limit: 0 });
    } finally {
      held.keys = new Set();
    }
  });

  it("knows a custom content type's switch without a registration (#408)", async () => {
    control.query.mockReset();
    control.query.mockImplementation(async (sql: string) => (
      sql.includes("quota_limits") ? [{ meter_key: "feature.contentType.product", limit_value: 0 }, { meter_key: "feature.contentType.event", limit_value: 1 }] : []
    ));
    const { flagsTurnedOff } = await import("../../../src/lib/tenancy/quotas.js");
    const off = await flagsTurnedOff(SITE, ["feature.contentType.product", "feature.contentType.event", "feature.contentType.Bad"]);
    expect([...off]).toEqual(["feature.contentType.product"]);
  });
});
