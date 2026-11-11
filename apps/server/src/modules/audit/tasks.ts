import { z } from "zod";
import { sql } from "drizzle-orm";
import { defineTask, type CronDefinition } from "../../jobs/define";
import { getDb, type DbOrTx } from "../../db/client";
import { config } from "../../config";
import { logger } from "../../logger";

const BATCH = 5_000;

/** Deletes audit entries older than `days` in batches. Returns how many were deleted. */
export async function deleteAuditEntriesOlderThan(db: DbOrTx, days: number): Promise<number> {
  let deleted = 0;
  for (;;) {
    const result = await db.execute(sql`
      delete from audit_log where id in (
        select id from audit_log
        where created_at < now() - make_interval(days => ${days})
        limit ${BATCH}
      )`);
    const count = result.rowCount ?? 0;
    deleted += count;
    if (count < BATCH) return deleted;
  }
}

/** Applies AUDIT_LOG_RETENTION_DAYS; does nothing when it is unset. */
const retention = defineTask("audit.retention", z.object({}).passthrough(), async () => {
  const days = config().AUDIT_LOG_RETENTION_DAYS;
  if (!days) return;
  const deleted = await deleteAuditEntriesOlderThan(getDb(), days);
  if (deleted > 0) logger.info({ deleted, days }, "old audit entries deleted");
});

export const auditTasks = [retention] as const;
export const auditCron: CronDefinition[] = [{ task: "audit.retention", match: "41 3 * * *" }];
