import { z } from "zod";

export const taskQueueSchema = z.object({
  task: z.string(),
  /** Waiting to run (including retries scheduled for later). */
  pending: z.number().int(),
  running: z.number().int(),
  /** Out of attempts; kept until removed. */
  failed: z.number().int(),
});

export const jobFailureSchema = z.object({
  id: z.string(),
  task: z.string(),
  lastError: z.string().nullable(),
  attempts: z.number().int(),
  maxAttempts: z.number().int(),
  /** True when no attempts are left. */
  permanent: z.boolean(),
  updatedAt: z.string(),
});

export const scheduleSchema = z.object({
  identifier: z.string(),
  task: z.string(),
  /** Cron expression (UTC). */
  match: z.string(),
  lastExecution: z.string().nullable(),
});

export const statusSchema = z
  .object({
    checkedAt: z.string(),
    /** Version of a release image (APP_VERSION); null for images built from source. */
    version: z.string().nullable(),
    database: z.object({
      ok: z.boolean(),
      latencyMs: z.number().nullable(),
      migrations: z.number().int().nullable(),
    }),
    backup: z.object({ maxHours: z.number(), overdue: z.boolean().nullable() }).nullable(),
    worker: z.object({
      stalled: z.boolean().nullable(),
      ok: z.boolean(),
      queues: z.array(taskQueueSchema),
      totals: z.object({ pending: z.number().int(), running: z.number().int(), failed: z.number().int() }),
      /** Age of the oldest job that is due but not running, in seconds. */
      oldestPendingSeconds: z.number().nullable(),
      recentFailures: z.array(jobFailureSchema),
      schedules: z.array(scheduleSchema),
    }),
    email: z.object({
      pendingTransactional: z.number().int(),
      failedTransactional: z.number().int(),
      /** The mail server got them but did not confirm them; they are not sent again. */
      unclearTransactional: z.number().int(),
      failedMailing: z.number(),
      failedInbound: z.number().int(),
    }),
    webhooks: z.object({ failedDeliveries: z.number().int(), pendingDeliveries: z.number().int() }),
    configuration: z.object({
      appUrl: z.string(),
      publicUrl: z.string(),
      appRole: z.string(),
      singleSignOn: z.boolean(),
      singleSignOnName: z.string().nullable(),
      passwordLogin: z.boolean(),
      smtpFallback: z.boolean(),
      mailFrom: z.boolean(),
      trustProxy: z.boolean(),
      /** Days audit entries are kept; null keeps everything. */
      auditRetentionDays: z.number().int().nullable(),
    }),
  })
  .meta({ id: "SystemStatus" });
export type SystemStatus = z.infer<typeof statusSchema>;
