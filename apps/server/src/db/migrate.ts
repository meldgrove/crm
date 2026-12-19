import path from "node:path";
import { sql } from "drizzle-orm";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { drizzle } from "drizzle-orm/node-postgres";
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
  if (rows[0]?.legacy)
    throw new Error(
      "Complete the CRM event transfer with cli transfer-events retain and run migrations before starting.",
    );
}

export function migrationsFolder(): string {
  return config().MIGRATIONS_DIR ?? path.join(SERVER_ROOT, "drizzle");
}

let required: { folder: string; entries: string[] } | undefined;

/** Cache the shipped files, never the state of the database being checked. */
export async function hasRequiredMigrations() {
  const folder = migrationsFolder();
  if (required?.folder !== folder) {
    const files = readMigrationFiles({ migrationsFolder: folder });
    required = { folder, entries: files.map((file) => `${file.folderMillis}:${file.hash}`) };
  }
  const { rows } = await getPool().query<{ created_at: number; hash: string }>(
    "select created_at, hash from drizzle.__drizzle_migrations",
  );
  const applied = new Set(rows.map((row) => `${row.created_at}:${row.hash}`));
  return required.entries.length > 0 && required.entries.every((entry) => applied.has(entry));
}

// Migration 0006 shipped with instructions for an external handover. Keep its
// bytes intact. Startup redacts exceptions, so log only these fixed messages.
const eventUpgradeHints = [
  [
    "Transfer required.",
    "Keep events in CRM. Stop CRM, back up and export existing events, then run cli transfer-events retain before migrating. See docs/event-transfer.md.",
  ],
  [
    "Event data changed.",
    "Event data changed. Stop writes, reconcile changes and any previous handover, then back up and export again. For a local upgrade run cli transfer-events retain. See docs/event-transfer.md.",
  ],
  [
    "An event job is still locked.",
    "An event job is still locked. Stop old workers and reconcile in-flight deliveries before retrying. See docs/event-transfer.md.",
  ],
] as const;

/** Serialize CRM schema changes on the connection holding the lock. */
export async function runAllMigrations() {
  const pool = getPool();
  const client = await pool.connect();
  try {
    await client.query("select pg_advisory_lock(hashtext('crm.migrations'))");
    logger.info({ folder: migrationsFolder() }, "applying database migrations");
    await migrate(drizzle(client), { migrationsFolder: migrationsFolder() });
  } catch (error) {
    const cause = error instanceof Error ? error.cause : null;
    const hint = eventUpgradeHints.find(([prefix]) =>
      [error, cause].some((e) => e instanceof Error && e.message.startsWith(prefix)),
    )?.[1];
    if (hint) {
      logger.error(hint);
      throw new Error(hint, { cause: error });
    }
    throw error;
  } finally {
    // Never return a possibly locked session to the pool.
    const unlocked = await client
      .query("select pg_advisory_unlock(hashtext('crm.migrations'))")
      .catch(() => null);
    client.release(!unlocked);
  }
  // Graphile handles concurrent upgrades itself and checks out its own
  // connection. Release ours first, even on a pool of size one.
  await runMigrations({ pgPool: pool, logger: workerLogger });
  logger.info("database migrations applied");
}
