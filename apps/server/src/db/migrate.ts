import path from "node:path";
import { sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { runMigrations } from "graphile-worker";
import { config } from "../config";
import { SERVER_ROOT } from "../paths";
import { getDb, getPool } from "./client";
import { logger } from "../logger";
import { workerLogger } from "../jobs/logger";

// Separately managed migrations can be disabled. Never run the new web or
// worker code against legacy rows without the old visibility and queue rules.
export async function assertEventTransferComplete(db = getDb()) {
  const { rows } = await db.execute<{ legacy: boolean }>(
    sql`SELECT to_regclass('public.events') IS NOT NULL AS legacy`,
  );
  if (rows[0]?.legacy) throw new Error("Run the CRM event transfer and database migrations before starting.");
}

export function migrationsFolder(): string {
  return config().MIGRATIONS_DIR ?? path.join(SERVER_ROOT, "drizzle");
}

/**
 * Applies the SQL migrations and the job queue's own schema. Runs under an
 * advisory lock so parallel deploys wait for each other.
 */
export async function runAllMigrations() {
  const pool = getPool();
  const client = await pool.connect();
  try {
    await client.query("select pg_advisory_lock(hashtext('crm.migrations'))");
    logger.info({ folder: migrationsFolder() }, "applying database migrations");
    await migrate(getDb(), { migrationsFolder: migrationsFolder() });
    await runMigrations({ pgPool: pool, logger: workerLogger });
    logger.info("database migrations applied");
  } finally {
    await client.query("select pg_advisory_unlock(hashtext('crm.migrations'))").catch(() => undefined);
    client.release();
  }
}
