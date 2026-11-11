import { z } from "zod";
import { defineTask, type CronDefinition } from "../../jobs/define";
import { getDb } from "../../db/client";
import { systemPrincipal } from "../../auth/principal";
import { logger } from "../../logger";
import { refreshAllMemberCounts } from "./service";

/** Hourly: recounts the stored member count of every segment (dynamic ones change with contact data). */
const refreshCounts = defineTask("segments.refresh-counts", z.object({}).passthrough(), async () => {
  const result = await refreshAllMemberCounts({ db: getDb(), principal: systemPrincipal("Segments") });
  if (result.failed > 0) logger.warn(result, "segments whose filter can't be evaluated kept their count");
});

// Background tasks of the segments module.
export const segmentTasks = [refreshCounts] as const;
export const segmentCron: CronDefinition[] = [{ task: "segments.refresh-counts", match: "17 * * * *" }];
