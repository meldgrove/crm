import { z } from "zod";
import { lt, sql } from "drizzle-orm";
import { defineTask, type CronDefinition } from "./define";
import { getDb } from "../db/client";
import { apiIdempotency, hubGrants, hubRequests, rateLimitBuckets } from "../db/schema";

/** Removes expired Hub requests and grants, rate-limit buckets and idempotency records. */
const cleanup = defineTask("maintenance.cleanup", z.object({}).passthrough(), async () => {
  const db = getDb();
  await db.delete(hubRequests).where(lt(hubRequests.expiresAt, new Date()));
  await db.delete(hubGrants).where(lt(hubGrants.expiresAt, new Date()));
  await db.delete(rateLimitBuckets).where(lt(rateLimitBuckets.resetAt, new Date()));
  await db.delete(apiIdempotency).where(lt(apiIdempotency.createdAt, sql`now() - interval '24 hours'`));
});

export const maintenanceTasks = [cleanup] as const;
export const maintenanceCron: CronDefinition[] = [{ task: "maintenance.cleanup", match: "17 * * * *" }];
