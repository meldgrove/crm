import { sql } from "drizzle-orm";
import type { DbOrTx } from "../db/client";
import type { TaskName, TaskPayload } from "./tasks";

export type EnqueueOptions = {
  runAt?: Date;
  maxAttempts?: number;
  /** Replaces a pending job with the same key instead of adding another. */
  jobKey?: string;
  /** Jobs in one named queue run one at a time, in order. */
  queueName?: string;
  priority?: number;
};

/**
 * Adds a background job inside the caller's transaction: the job exists if and
 * only if the transaction commits. This is why there is no outbox or recovery
 * logic around jobs.
 */
export async function enqueue<N extends TaskName>(
  db: DbOrTx,
  task: N,
  payload: TaskPayload<N>,
  options: EnqueueOptions = {},
): Promise<void> {
  await db.execute(sql`select graphile_worker.add_job(
    identifier => ${task},
    payload => ${JSON.stringify(payload)}::json,
    queue_name => ${options.queueName ?? null},
    run_at => ${options.runAt?.toISOString() ?? null}::timestamptz,
    max_attempts => ${options.maxAttempts ?? 10},
    job_key => ${options.jobKey ?? null},
    priority => ${options.priority ?? 0}
  )`);
}
