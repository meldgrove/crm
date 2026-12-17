import { sql, type SQL } from "drizzle-orm";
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

/**
 * Lets a job whose worker crashed run again at once. Graphile Worker keeps the
 * locks of a dead worker for 4 hours: on the job and on its named queue, so
 * every other job of that queue waits too. Its own `force_unlock_workers`
 * frees everything the worker process holds, also when that process is alive
 * and busy with other jobs, so this frees only jobs locked for longer than
 * `lockedFor` whose payload contains `payload`.
 */
export async function releaseInterruptedJobs<N extends TaskName>(
  db: DbOrTx,
  task: N,
  payload: Partial<TaskPayload<N>>,
  lockedFor: SQL,
): Promise<void> {
  await db.execute(sql`
    with interrupted as (
      select j.id, j.job_queue_id, j.locked_by from graphile_worker._private_jobs j
      join graphile_worker._private_tasks t on t.id = j.task_id
      where t.identifier = ${task} and j.payload::jsonb @> ${JSON.stringify(payload)}::jsonb
        and j.locked_at < now() - ${lockedFor}
      for update of j
    ), jobs as (
      update graphile_worker._private_jobs j set locked_at = null, locked_by = null
      from interrupted i where j.id = i.id
    )
    update graphile_worker._private_job_queues q set locked_at = null, locked_by = null
    from interrupted i where q.id = i.job_queue_id and q.locked_by = i.locked_by`);
}
