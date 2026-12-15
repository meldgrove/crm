import { randomUUID } from "node:crypto";
import pg from "pg";
import { TEST_DATABASE_URL } from "./env";
import { resetConfigForTests } from "../config";
import { closeDb } from "../db/client";

/** For migration tests and benchmarks that need a separate, initially empty database. */
export async function withTemporaryDatabase(run: () => Promise<void>) {
  const name = "crm_temp_" + randomUUID().replaceAll("-", "");
  const url = new URL(TEST_DATABASE_URL);
  url.searchParams.delete("database");
  url.searchParams.delete("dbname");
  url.pathname = "/postgres";
  const admin = new pg.Client({ connectionString: url.href });
  await admin.connect();
  try {
    await admin.query("create database " + name);
    const previous = process.env.DATABASE_URL;
    try {
      await closeDb();
      url.pathname = "/" + name;
      process.env.DATABASE_URL = url.href;
      resetConfigForTests();
      await run();
    } finally {
      process.env.DATABASE_URL = previous;
      resetConfigForTests();
      await closeDb();
      await admin.query("drop database " + name + " with (force)");
    }
  } finally {
    await admin.end();
  }
}
