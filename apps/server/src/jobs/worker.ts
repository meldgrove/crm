import { writeFile } from "node:fs/promises";
import { parseCronItems, run, type Runner, type TaskList } from "graphile-worker";
import { config } from "../config";
import { getPool } from "../db/client";
import { errorForLog, logger } from "../logger";
import { workerLogger } from "./logger";
import { CRON, TASKS } from "./tasks";

/** Starts the background worker. Returns the runner so the caller can stop it. */
export async function startWorker(): Promise<Runner> {
  const taskList: TaskList = {};
  for (const task of TASKS) {
    taskList[task.name] = async (raw, helpers) => {
      const parsed = task.schema.safeParse(raw);
      if (!parsed.success) {
        // A malformed payload never becomes valid: log it and drop the job.
        logger.error(
          { task: task.name, jobId: helpers.job.id, code: "invalid_job_payload" },
          "invalid job payload",
        );
        return;
      }
      try {
        await (task.handler as (payload: unknown, h: typeof helpers) => Promise<void>)(parsed.data, helpers);
      } catch (error) {
        // The job queue persists the exception message on each failed attempt.
        throw errorForLog(error);
      }
    };
  }
  const runner = await run({
    pgPool: getPool(),
    logger: workerLogger,
    concurrency: config().WORKER_CONCURRENCY,
    noHandleSignals: true,
    pollInterval: 2000,
    taskList,
    parsedCronItems: parseCronItems(
      CRON.map((item) => ({ task: item.task, match: item.match, identifier: item.identifier ?? item.task })),
    ),
  });
  runner.events.on("job:error", ({ job, error }) => {
    logger.warn(
      { task: job.task_identifier, jobId: job.id, attempts: job.attempts, err: error },
      "job failed",
    );
  });
  runner.events.on("job:failed", ({ job, error }) => {
    logger.error({ task: job.task_identifier, jobId: job.id, err: error }, "job failed permanently");
  });
  const heartbeatFile = config().WORKER_HEARTBEAT_FILE;
  if (heartbeatFile) {
    const beat = () =>
      writeFile(heartbeatFile, new Date().toISOString()).catch((error: unknown) =>
        logger.warn({ err: error }, "could not write the worker heartbeat"),
      );
    void beat();
    const timer = setInterval(beat, 30_000);
    timer.unref();
    void runner.promise.finally(() => clearInterval(timer));
  }
  logger.info({ tasks: TASKS.length, schedules: CRON.length }, "worker started");
  return runner;
}
