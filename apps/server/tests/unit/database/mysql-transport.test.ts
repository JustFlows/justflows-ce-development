// SPDX-License-Identifier: MIT
import { afterEach, describe, expect, it, vi } from "vitest";
import { mysqlTransport } from "../../../src/lib/database/mysql-transport.js";

const createPool = vi.hoisted(() => vi.fn((_options: Record<string, unknown>) => ({})));
vi.mock("mysql2/promise", () => ({ createPool, default: { createPool } }));

describe("mysqlTransport", () => {
  it("uses TLS 1.2+ and never fetches the RSA key over TLS", () => {
    expect(mysqlTransport(true, true)).toEqual({ ssl: { minVersion: "TLSv1.2", rejectUnauthorized: true } });
    expect(mysqlTransport(true, false)).toEqual({ ssl: { minVersion: "TLSv1.2", rejectUnauthorized: false } });
  });

  it("fetches the RSA key for MySQL 8 logins without TLS", () => {
    expect(mysqlTransport(false, true)).toEqual({ allowPublicKeyRetrieval: true });
  });
});

describe("MySQL pool login options", () => {
  const saved = process.env.DB_SSL;
  afterEach(() => {
    if (saved === undefined) delete process.env.DB_SSL;
    else process.env.DB_SSL = saved;
    createPool.mockClear();
  });

  async function poolOptions(host: string): Promise<Record<string, unknown>> {
    const { createDbClient } = await import("../../../src/lib/database/db.js");
    await createDbClient({ driver: "mysql", host, port: "3306", database: "jf", username: "jf", password: "secret" });
    return createPool.mock.calls[0]![0];
  }

  it("lets a local server without TLS send its RSA key", async () => {
    delete process.env.DB_SSL;
    const options = await poolOptions("127.0.0.1");
    expect(options.allowPublicKeyRetrieval).toBe(true);
    expect(options.ssl).toBeUndefined();
  });

  it("keeps a remote server on TLS without fetching the key", async () => {
    delete process.env.DB_SSL;
    const options = await poolOptions("db.example.com");
    expect(options.ssl).toEqual({ minVersion: "TLSv1.2", rejectUnauthorized: true });
    expect(options.allowPublicKeyRetrieval).toBeUndefined();
  });
});
