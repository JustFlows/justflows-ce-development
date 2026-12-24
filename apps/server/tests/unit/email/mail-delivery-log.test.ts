// SPDX-License-Identifier: MIT

import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * MariaDB and MySQL refuse an ISO string with `T` and `Z` in a DATETIME
 * column, so every timestamp the mail code writes must be zone-less.
 */
const SQL_TIME = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;

const state = vi.hoisted(() => ({
  writes: [] as Array<{ sql: string; params: unknown[] }>,
  sendStatus: "sent" as "sent" | "deferred",
  enqueued: [] as string[],
}));

vi.mock("../../../src/lib/settings/site-settings.js", () => ({
  getSiteId: async () => "site-a",
  getSiteSetting: async (_siteId: string, key: string) =>
    key === "mail" ? { transport: "plugin:test.mail", fromAddress: "shop@example.test" } : null,
  setSiteSetting: async () => {},
  settingsKeyColumn: () => "setting_key",
  parseSettingValue: (exists: boolean, value: unknown) => (exists ? value : null),
}));
vi.mock("../../../src/lib/database/db.js", () => {
  const db = {
    query: async () => [],
    run: async (sql: string, params: unknown[] = []) => {
      state.writes.push({ sql, params });
    },
  };
  return {
    getDb: async () => db,
    getControlDb: async () => ({
      query: async (sql: string) => (sql.includes("FROM sites s JOIN tenants") ? [{ id: "site-a" }] : []),
    }),
  };
});
vi.mock("../../../src/lib/tenancy/registry.js", () => ({ installationRootSiteId: async () => "site-a" }));
vi.mock("../../../src/lib/settings/general-settings.js", () => ({
  getGeneralSettings: async () => ({ adminEmail: "owner@example.test" }),
}));
vi.mock("../../../src/lib/security/secret-box.js", () => ({
  encryptSecret: (value: string) => `enc:${value.length}`,
  decryptSecret: (value: string) => value,
}));
vi.mock("../../../src/lib/plugins/plugin-runtime.js", () => ({ getRuntimeHooks: () => null }));
vi.mock("../../../src/lib/plugins/plugin-jobs.js", () => ({
  getPluginJobScheduler: () => ({
    register: () => {},
    unregister: () => {},
    enqueue: (name: string) => state.enqueued.push(name),
  }),
}));
vi.mock("../../../src/lib/email/mail-transports.js", () => ({
  getRegisteredMailTransport: () => ({
    send: async () =>
      state.sendStatus === "sent"
        ? { status: "sent", response: "250 Ok", messageId: "<m@example.test>" }
        : { status: "deferred", response: "421 temporary failure" },
  }),
  listRegisteredMailTransports: () => [],
}));

import { addEmailSuppression, sendMail } from "../../../src/lib/email/mail.js";

/** Every DATETIME parameter a write sent, by column name. */
function timestamps(sql: string, params: unknown[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const insert = sql.match(/\(([^)]*)\)\s*VALUES/i);
  const columns = insert
    ? insert[1]!.split(",").map((name) => name.trim())
    : [...sql.matchAll(/(\w+)\s*=\s*\?/g)].map((match) => match[1]!);
  columns.forEach((column, index) => {
    if (/_at$/.test(column) && params[index] !== null) out[column] = params[index];
  });
  return out;
}

describe("email delivery log timestamps", () => {
  beforeEach(() => {
    state.writes = [];
    state.enqueued = [];
    state.sendStatus = "sent";
  });

  it("logs a sent message with zone-less timestamps", async () => {
    const result = await sendMail({ to: "buyer@example.test", subject: "Hello", text: "Hi" });
    expect(result.ok).toBe(true);
    const insert = state.writes.find((write) => write.sql.includes("INSERT INTO email_deliveries"));
    const update = state.writes.find((write) => write.sql.includes("UPDATE email_deliveries"));
    expect(insert).toBeDefined();
    expect(update).toBeDefined();
    const inserted = timestamps(insert!.sql, insert!.params);
    const updated = timestamps(update!.sql, update!.params);
    expect(Object.keys(inserted).sort()).toEqual(["created_at", "updated_at"]);
    expect(Object.keys(updated).sort()).toEqual(["sent_at", "updated_at"]);
    for (const value of [...Object.values(inserted), ...Object.values(updated)]) expect(value).toMatch(SQL_TIME);
  });

  it("writes the retry time of a deferred message zone-less", async () => {
    state.sendStatus = "deferred";
    const result = await sendMail({ to: "buyer@example.test", subject: "Hello", text: "Hi" });
    expect(result.ok).toBe(false);
    expect(state.enqueued).toHaveLength(1);
    const update = state.writes.filter((write) => write.sql.includes("UPDATE email_deliveries")).at(-1);
    const values = timestamps(update!.sql, update!.params);
    expect(values.next_attempt_at).toMatch(SQL_TIME);
    expect(values.updated_at).toMatch(SQL_TIME);
  });

  it("stores a suppression with a zone-less timestamp", async () => {
    await addEmailSuppression("site-a", "buyer@example.test", "newsletter");
    const insert = state.writes.find((write) => write.sql.includes("INSERT INTO email_suppressions"));
    expect(timestamps(insert!.sql, insert!.params).created_at).toMatch(SQL_TIME);
  });
});
