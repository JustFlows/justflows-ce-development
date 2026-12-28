// SPDX-License-Identifier: MIT
import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApiKey, updateApiKey, type ApiKeyRecord } from "../../../src/lib/auth/api-keys.js";
import { createDeviceSession, extendDeviceSession, isDeviceSessionActive, revokeDeviceSession } from "../../../src/lib/auth/device-sessions.js";
import { continueHandoff, startHandoff, takeHandoffCode } from "../../../src/lib/auth/frontend-handoff.js";
import type { SessionPayload } from "../../../src/lib/auth/session.js";
import { getDb, type DbClient } from "../../../src/lib/database/db.js";
import { sqlTimestamp } from "../../../src/lib/database/sql-time.js";
import { runAllMigrations, type DbDriver } from "../../../src/lib/database/run-migrations.js";

/**
 * The session handoff for frontend clients (justflows-ce#435) on a real
 * database: the key's setting, the one-time rows and who gets them.
 *
 *   DB_DRIVER=… DB_HOST=… DB_PORT=… DB_USER=… DB_PASSWORD=… \
 *   node scripts/run-database-suites.mjs frontend-handoff
 */
const enabled = process.env.FRONTEND_HANDOFF_TEST_DATABASE === "1" && process.env.DB_NAME === "frontend_handoff_test";
process.env.APP_SECRET ||= "integration-test-secret-of-at-least-32-chars";

const VERIFIER = "v".repeat(43);
const challenge = createHash("sha256").update(VERIFIER).digest("base64url");
const RETURN = "https://shop.example/callback";

describe.skipIf(!enabled)("the session handoff on a real database", () => {
  const siteId = randomUUID();
  const userId = randomUUID();
  const owner = { userId, siteId, role: "administrator" };
  let db: DbClient;
  let key: ApiKeyRecord;
  let session: SessionPayload;

  const requestOf = async (): Promise<string> => (await startHandoff(key, RETURN, challenge))!;
  const codeOf = async (): Promise<string> =>
    new URL((await continueHandoff(siteId, await requestOf(), session, async () => true))!).searchParams.get("code")!;

  beforeAll(async () => {
    db = await getDb();
    await runAllMigrations(db, process.env.DB_DRIVER as DbDriver);
    const tenantId = randomUUID();
    await db.run("INSERT INTO tenants (id, slug, name, status) VALUES (?, ?, ?, 'active')", [tenantId, `t-${tenantId.slice(0, 8)}`, "Handoff"]);
    await db.run("INSERT INTO sites (id, tenant_id, name, url) VALUES (?, ?, ?, ?)", [siteId, tenantId, "Handoff", `https://${siteId}.example`]);
    await db.run(
      "INSERT INTO users (id, site_id, email, username, display_name, password_hash, role) VALUES (?, ?, 'admin@example.com', 'admin', 'Admin', 'hash', 'administrator')",
      [userId, siteId],
    );
    key = (await createApiKey({
      siteId, name: "Storefront", owner, capabilities: ["content:read"], allowedIps: ["10.0.0.5"],
      frontendShoppers: true, frontendAccountUrl: "https://shop.example/account",
    })).record;
    const sid = await createDeviceSession({ userId, siteId });
    session = { sid: sid!, userId, siteId, role: "administrator", email: "admin@example.com", tv: 0, iat: 1_700_000_000 };
  }, 120_000);

  afterAll(async () => {
    await db?.close();
  });

  it("recognises staff only once the key allows it", async () => {
    expect(key.frontendStaff).toBe(false);
    const refused = await continueHandoff(siteId, await requestOf(), session, async () => true);
    expect(new URL(refused!).searchParams.get("error")).toBe("login_required");
    key = (await updateApiKey(siteId, key.id, { frontendStaff: true }, owner))!;
    expect(key.frontendStaff).toBe(true);
    expect(await codeOf()).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it("gives the code to one of several callers at the same time", async () => {
    const code = await codeOf();
    const taken = await Promise.all(Array.from({ length: 8 }, () => takeHandoffCode(siteId, key.id, code, VERIFIER)));
    const winners = taken.filter(Boolean);
    expect(winners).toEqual([{ userId, sessionId: session.sid, issuedAt: 1_700_000_000 }]);
    expect(await isDeviceSessionActive(winners[0]!.sessionId, userId, siteId)).toBe(true);
  });

  it("extends an active session only, and never shortens one (#436)", async () => {
    const id = (await createDeviceSession({ userId, siteId }))!;
    const inDays = (days: number) => new Date(Date.now() + days * 24 * 60 * 60 * 1000);
    const lasts = async (days: number) =>
      (await db.query("SELECT id FROM user_sessions WHERE id = ? AND expires_at > ?", [id, sqlTimestamp(inDays(days))])).length === 1;
    await extendDeviceSession(id, userId, siteId, inDays(30));
    expect(await lasts(29)).toBe(true);
    await extendDeviceSession(id, userId, siteId, inDays(10));
    expect(await lasts(29)).toBe(true);
    await extendDeviceSession(id, userId, randomUUID(), inDays(60));
    expect(await lasts(31)).toBe(false);
    await db.run("UPDATE user_sessions SET expires_at = ? WHERE id = ?", ["2020-01-01 00:00:00", id]);
    await extendDeviceSession(id, userId, siteId, inDays(30));
    expect(await isDeviceSessionActive(id, userId, siteId)).toBe(false);
    const revoked = (await createDeviceSession({ userId, siteId }))!;
    await revokeDeviceSession(revoked, userId, siteId);
    await extendDeviceSession(revoked, userId, siteId, inDays(30));
    expect(await db.query("SELECT id FROM user_sessions WHERE id = ? AND expires_at > ?", [revoked, sqlTimestamp(inDays(20))])).toHaveLength(0);
  });

  it("stores no usable code, refuses another site, and removes what expired", async () => {
    const code = await codeOf();
    const rows = await db.query<{ token_hash: string }>("SELECT token_hash FROM frontend_handoffs WHERE kind = ?", ["code"]);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((row) => row.token_hash !== code)).toBe(true);
    expect(await takeHandoffCode(randomUUID(), key.id, code, VERIFIER)).toBeNull();
    await db.run("UPDATE frontend_handoffs SET expires_at = ?", ["2020-01-01 00:00:00"]);
    expect(await takeHandoffCode(siteId, key.id, code, VERIFIER)).toBeNull();
    await requestOf();
    expect(await db.query("SELECT kind FROM frontend_handoffs")).toHaveLength(1);
  });
});
