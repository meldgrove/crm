import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { runMigrations } from "graphile-worker";
import { TEST_DATABASE_URL } from "./env";

const here = path.dirname(fileURLToPath(import.meta.url));

/**
 * Creates a fresh test database from the current TypeScript schema (not the
 * migration files), so schema changes can be tested before generating a
 * migration. `npm run db:generate` keeps the migrations in step.
 */
export default async function setup() {
  const url = new URL(TEST_DATABASE_URL);
  const database = url.pathname.slice(1);
  if (!/^[a-z0-9_]+$/.test(database)) throw new Error(`Unsafe test database name: ${database}`);
  const admin = new pg.Client({
    connectionString: Object.assign(new URL(url), { pathname: "/postgres" }).toString(),
  });
  await admin.connect();
  await admin.query(`drop database if exists ${database} with (force)`);
  await admin.query(`create database ${database}`);
  await admin.end();

  const pool = new pg.Pool({ connectionString: TEST_DATABASE_URL, max: 2 });
  pool.on("error", () => undefined);
  const bootstrap = await readFile(path.join(here, "../db/sql/bootstrap.sql"), "utf8");
  for (const statement of bootstrap.split("--> statement-breakpoint")) {
    if (statement.trim()) await pool.query(statement);
  }
  const { generateDrizzleJson, generateMigration } = await import("drizzle-kit/api");
  const schema = await import("../db/schema");
  const statements = await generateMigration(generateDrizzleJson({}), generateDrizzleJson({ ...schema }));
  for (const statement of statements) await pool.query(statement);
  // The status page counts migrations. This schema-only database has no applied files.
  await pool.query(
    "create schema if not exists drizzle; create table if not exists drizzle.__drizzle_migrations (id serial primary key, hash text not null, created_at bigint)",
  );
  await runMigrations({ pgPool: pool });
  await pool.end();
}
