import type { z } from "zod";
import type { JobHelpers } from "graphile-worker";

/**
 * A background task: a name, a payload schema and a handler. Handlers must be
 * idempotent: a job can run again after a crash or a retry. Throwing retries
 * the job with backoff until its attempts run out.
 */
export type TaskDefinition<S extends z.ZodType = z.ZodType> = {
  name: string;
  schema: S;
  handler: (payload: z.infer<S>, helpers: JobHelpers) => Promise<void>;
};

export function defineTask<const N extends string, S extends z.ZodType>(
  name: N,
  schema: S,
  handler: (payload: z.infer<S>, helpers: JobHelpers) => Promise<void>,
): TaskDefinition<S> & { name: N } {
  return { name, schema, handler };
}

/** A recurring task. `match` is a cron expression in UTC. */
export type CronDefinition = { task: string; match: string; identifier?: string };
