import { z } from "zod";
import { getDb } from "../../db/client";
import { settings } from "../../db/schema";
import { defineTask } from "../../jobs/define";
import { sql } from "drizzle-orm";

// A timer in a worker would keep ticking even if it stopped taking jobs.
export const pulse = defineTask("status.pulse", z.object({}), async () => {
  await getDb()
    .insert(settings)
    .values({ key: "workerPulse", value: true })
    .onConflictDoUpdate({ target: settings.key, set: { updatedAt: sql`now()` } });
});
