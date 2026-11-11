import { z } from "zod";
import { and, isNotNull, lt, or, sql } from "drizzle-orm";
import { defineTask, type CronDefinition } from "../../jobs/define";
import { getDb } from "../../db/client";
import { notifications } from "../../db/schema";

/** Removes read notifications after 90 days and all notifications after a year. */
const cleanup = defineTask("notifications.cleanup", z.object({}).passthrough(), async () => {
  await getDb()
    .delete(notifications)
    .where(
      or(
        and(isNotNull(notifications.readAt), lt(notifications.createdAt, sql`now() - interval '90 days'`)),
        lt(notifications.createdAt, sql`now() - interval '365 days'`),
      ),
    );
});

export const notificationTasks = [cleanup] as const;
export const notificationCron: CronDefinition[] = [{ task: "notifications.cleanup", match: "41 3 * * *" }];
