import { sql } from "drizzle-orm";
import type { DbOrTx } from "../db/client";

/**
 * Custom field definitions and record writes of one type coordinate through
 * a transaction-scoped advisory lock: record writes hold it shared while they
 * validate values against the definitions; changes that depend on stored
 * values (type changes, removing options) hold it exclusively, so no value of
 * the old shape lands after their check.
 */
const key = (entityType: string) => sql`hashtext(${`custom-fields:${entityType}`})`;

export async function lockDefinitionsShared(db: DbOrTx, entityType: string) {
  await db.execute(sql`select pg_advisory_xact_lock_shared(${key(entityType)})`);
}

export async function lockDefinitionsExclusive(db: DbOrTx, entityType: string) {
  await db.execute(sql`select pg_advisory_xact_lock(${key(entityType)})`);
}
