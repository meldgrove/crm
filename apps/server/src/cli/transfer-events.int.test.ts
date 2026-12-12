import { randomUUID, createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/node-postgres";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { runMigrations } from "graphile-worker";
import pg from "pg";
import { expect, it } from "vitest";
import { schema } from "../db/client";
import { assertEventTransferComplete, migrationsFolder } from "../db/migrate";
import { SERVER_ROOT } from "../paths";
import { TEST_DATABASE_URL } from "../test/env";
import { transferEvents } from "./transfer-events";

// The ordinary integration database has the *new* schema. Rehearse a real
// upgrade separately, preserving even the pending Graphile delivery jobs.
it("refuses an unverified or stale transfer and retires only legacy event data", async () => {
  const name = "crm_transfer_" + randomUUID().replaceAll("-", "");
  const admin = new pg.Client({ connectionString: TEST_DATABASE_URL });
  await admin.connect();
  const url = new URL(TEST_DATABASE_URL);
  url.pathname = "/" + name;
  const pool = new pg.Pool({ connectionString: url.toString() });
  try {
    await admin.query("CREATE DATABASE " + name);
    const db = drizzle(pool, { schema });
    const files = readMigrationFiles({ migrationsFolder: migrationsFolder() });
    const index = files.findIndex((file) => file.sql[0]?.includes("CREATE TEMP VIEW event_transfer AS"));
    expect(index).toBeGreaterThan(0);
    for (const migration of files.slice(0, index))
      for (const statement of migration.sql) await pool.query(statement);
    await runMigrations({ pgPool: pool });
    await pool.query(await readFile(join(SERVER_ROOT, "src/test/legacy-events.sql"), "utf8"));
    const upgrade = async () => {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        for (const statement of files[index]!.sql) await client.query(statement);
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    };
    const transfer = async (command: string, proof?: unknown) => {
      let output = "";
      await transferEvents(
        [command],
        {
          readStdin: async () => JSON.stringify(proof),
          out: (text) => {
            output += text;
          },
          err: (text) => {
            throw new Error(text);
          },
        },
        db,
      );
      return output;
    };
    await expect(upgrade()).rejects.toThrow("Transfer required");
    await expect(assertEventTransferComplete(db)).rejects.toThrow("event transfer");
    const counts = {
      events: 1,
      registrations: 3,
      schedules: 1,
      sessions: 1,
      fields: 1,
      invitations: 1,
      grants: 1,
      permissions: 1,
      mailings: 2,
      recipients: 1,
      outbound: 1,
      customFields: 0,
      groups: 0,
      views: 0,
      activities: 3,
    };
    expect(JSON.parse(await transfer("inventory"))).toMatchObject({ counts });
    const file = await transfer("export");
    expect(await transfer("export")).toBe(file);
    expect(file).not.toContain("test-only");
    expect(JSON.parse(file)).toMatchObject({
      events: [
        {
          id: "10000000-0000-4000-8000-000000000001",
          public_path: "/public/events/workshop",
          is_listed: false,
        },
      ],
      registrations: expect.arrayContaining([
        expect.objectContaining({ status: "attended", email: "a@example.org" }),
      ]),
    });
    const sha256 = createHash("sha256").update(file).digest("hex");
    const receipt = { version: 1, sha256, counts, activated: true };
    await expect(transfer("verify", { ...receipt, activated: false })).rejects.toThrow("receipt");
    for (const key of ["outbound", "groups", "activities", "customFields", "views"]) {
      const incomplete: Record<string, number> = { ...counts };
      delete incomplete[key];
      await expect(transfer("verify", { ...receipt, counts: incomplete })).rejects.toThrow("does not match");
    }
    await expect(transfer("verify", { ...receipt, sha256: "0".repeat(64) })).rejects.toThrow(
      "does not match",
    );
    await expect(transfer("verify", { ...receipt, counts: { ...counts, grants: 0 } })).rejects.toThrow(
      "does not match",
    );
    await expect(upgrade()).rejects.toThrow("Transfer required");
    await transfer("verify", receipt);
    await pool.query("UPDATE events SET title = 'Revised'");
    await expect(upgrade()).rejects.toThrow("Event data changed");
    await pool.query("UPDATE events SET title = 'Workshop'");
    await pool.query(
      "UPDATE graphile_worker._private_jobs SET locked_at = now() WHERE payload ->> 'invitationId' IS NOT NULL",
    );
    await expect(upgrade()).rejects.toThrow("still locked");
    await pool.query("UPDATE graphile_worker._private_jobs SET locked_at = null");
    await upgrade();
    await assertEventTransferComplete(db);
    const rows = async (query: string) => (await pool.query(query)).rows;
    expect(await rows("SELECT to_regclass('events') AS id")).toEqual([{ id: null }]);
    expect(await rows("SELECT count(*)::int AS n FROM contacts")).toEqual([{ n: 3 }]);
    expect(await rows("SELECT title FROM forms")).toEqual([{ title: "Survey" }]);
    expect(await rows("SELECT type FROM activities")).toEqual([{ type: "note" }]);
    expect(await rows("SELECT scopes FROM api_keys")).toEqual([{ scopes: ["contacts:read"] }]);
    expect(await rows("SELECT topic FROM webhook_deliveries")).toEqual([{ topic: "contact.created" }]);
    expect(await rows("SELECT topics,is_active FROM webhook_subscriptions ORDER BY name")).toEqual([
      { topics: [], is_active: false },
      { topics: ["contact.created"], is_active: true },
    ]);
    expect(await rows("SELECT name,status FROM mailings")).toEqual([
      { name: "General", status: "scheduled" },
    ]);
    expect(await rows("SELECT kind FROM outbound_messages")).toEqual([{ kind: "other" }]);
    expect(
      await rows(
        "SELECT m.kind FROM graphile_worker._private_jobs j LEFT JOIN outbound_messages m ON j.payload ->> 'messageId' = m.id::text",
      ),
    ).toEqual([{ kind: "other" }]);
    await expect(transfer("export")).rejects.toThrow("no legacy");
  } finally {
    await pool.end();
    await admin.query("DROP DATABASE IF EXISTS " + name + " WITH (FORCE)");
    await admin.end();
  }
}, 30_000);
