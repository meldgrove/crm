import { sql } from "drizzle-orm";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { expect, it, vi } from "vitest";
import { resetConfigForTests } from "../config";
import { addressHash } from "../core/crypto";
import health from "../modules/health/routes";
import { withTemporaryDatabase } from "../test/temporary-database";
import { getDb, getPool } from "./client";
import { migrationsFolder, runAllMigrations } from "./migrate";

it("stays unready through an incomplete upgrade and recovers with a single connection", async () => {
  vi.stubEnv("DATABASE_POOL_SIZE", "1");
  try {
    await withTemporaryDatabase(async () => {
      const pool = getPool();
      // Bound a regression that waits for a second connection forever.
      pool.options.connectionTimeoutMillis = 3000;
      const ready = async () => (await health.request("/-/readyz")).status;
      expect(await ready()).toBe(503);
      expect((await health.request("/-/livez")).status).toBe(200);
      await pool.query(`
      create schema drizzle;
      create table drizzle.__drizzle_migrations (id serial primary key, hash text not null, created_at bigint)`);
      expect(await ready()).toBe(503);

      // Start before native sign-in and the status repair, with an existing stale contact.
      const files = readMigrationFiles({ migrationsFolder: migrationsFolder() });
      const upgrade = files.findIndex((file) => file.sql[0]?.includes('CREATE TABLE "iam_logout_receipts"'));
      expect(upgrade).toBeGreaterThan(0);
      await getDb().transaction(async (tx) => {
        for (const migration of files.slice(0, upgrade)) {
          for (const statement of migration.sql) await tx.execute(sql.raw(statement));
          await tx.execute(sql`insert into drizzle.__drizzle_migrations (hash, created_at)
          values (${migration.hash}, ${migration.folderMillis})`);
        }
      });
      await pool.query(`insert into contacts(first_name, email, additional_emails) values
      ('Ada', 'ada@example.org', array['other@example.org']), ('Bo', 'bo@example.org', '{}')`);
      await pool.query(
        `insert into email_suppressions(address_hash, reason, source) values
      ($1,'unsubscribed','test'), ($2,'bounced','test')`,
        [addressHash("ada@example.org"), addressHash("other@example.org")],
      );
      expect(await ready()).toBe(503);
      // Interrupt an upgrade, then retry on the same pool after removing the obstruction.
      await pool.query("create table iam_logout_receipts (id int)");
      await expect(runAllMigrations()).rejects.toThrow();
      expect(await ready()).toBe(503);
      expect(
        (await pool.query("select 1 from pg_locks where pid = pg_backend_pid() and locktype = 'advisory'"))
          .rowCount,
      ).toBe(0);
      await pool.query("drop table iam_logout_receipts");
      await runAllMigrations();
      expect(await ready()).toBe(200);
      await pool.query("select native_sid from sessions limit 0");
      await runAllMigrations();
      expect(
        (await pool.query("select email_status, version from contacts order by first_name")).rows,
      ).toEqual([
        { email_status: "bounced", version: 2 },
        { email_status: "active", version: 1 },
      ]);
      expect((await pool.query("select changes from audit_log where entity_type = 'contact'")).rows).toEqual([
        { changes: { emailStatus: ["active", "bounced"] } },
      ]);
      expect((await pool.query("select * from drizzle.__drizzle_migrations")).rowCount).toBe(files.length);
      expect((await pool.query("select * from graphile_worker.migrations")).rowCount).toBeGreaterThan(0);
      await pool.query("update drizzle.__drizzle_migrations set hash = 'unexpected' where id = 1");
      expect(await ready()).toBe(503);
    });
  } finally {
    vi.unstubAllEnvs();
    resetConfigForTests();
  }
});
