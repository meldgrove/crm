import { operationalState } from "./monitor";
import { signInOptions } from "../../auth/staff";
import { sql } from "drizzle-orm";
import type { SystemStatus } from "@crm/shared/api/status";
import type { Db } from "../../db/client";
import { requireAdmin, type ServiceContext } from "../../core/context";
import { config } from "../../config";
import { CRON } from "../../jobs/tasks";
import { readSystemEmail } from "../../email/system-email";
import { iso } from "../users/service";
import { logger } from "../../logger";

async function timed<T>(work: () => Promise<T>): Promise<{ value: T; ms: number }> {
  const started = performance.now();
  const value = await work();
  return { value, ms: Math.round((performance.now() - started) * 10) / 10 };
}

/** Runs a status query; a failure yields `fallback` (the page shows what it can). */
async function attempt<T>(
  label: string,
  work: () => Promise<T>,
  fallback: T,
): Promise<{ value: T; ok: boolean }> {
  try {
    return { value: await work(), ok: true };
  } catch (error) {
    logger.warn({ err: error, check: label }, "status check failed");
    return { value: fallback, ok: false };
  }
}

async function migrationCount(db: Db): Promise<number | null> {
  const result = await db.execute<{ count: number }>(
    sql`select count(*)::int as count from drizzle.__drizzle_migrations`,
  );
  return Number(result.rows[0]?.count ?? 0);
}

type QueueRow = { task: string; pending: number; running: number; failed: number };

async function workerQueues(db: Db) {
  const queues = await db.execute<QueueRow>(sql`
    select t.identifier as task,
      count(*) filter (where j.locked_at is null and j.attempts < j.max_attempts)::int as pending,
      count(*) filter (where j.locked_at is not null)::int as running,
      count(*) filter (where j.locked_at is null and j.attempts >= j.max_attempts)::int as failed
    from graphile_worker._private_jobs j
    join graphile_worker._private_tasks t on t.id = j.task_id
    group by t.identifier
    order by t.identifier`);
  const oldest = await db.execute<{ seconds: number | null }>(sql`
    select extract(epoch from now() - min(run_at))::float8 as seconds
    from graphile_worker._private_jobs
    where locked_at is null and attempts < max_attempts and run_at <= now()`);
  const failures = await db.execute<{
    id: string;
    task: string;
    attempts: number;
    max_attempts: number;
    updated_at: unknown;
  }>(sql`
    select j.id::text as id, t.identifier as task, j.attempts, j.max_attempts, j.updated_at
    from graphile_worker._private_jobs j
    join graphile_worker._private_tasks t on t.id = j.task_id
    where j.last_error is not null
    order by j.updated_at desc
    limit 20`);
  const crontabs = await db.execute<{ identifier: string; last_execution: unknown }>(
    sql`select identifier, last_execution from graphile_worker._private_known_crontabs`,
  );
  return {
    queues: queues.rows,
    oldest: oldest.rows[0]?.seconds ?? null,
    failures: failures.rows,
    crontabs: crontabs.rows,
  };
}

async function messageCounts(db: Db) {
  const result = await db.execute<{
    pending_outbound: number;
    failed_outbound: number;
    unclear_outbound: number;
    failed_inbound: number;
    failed_webhooks: number;
    pending_webhooks: number;
  }>(sql`select
    (select count(*)::int from outbound_messages where status in ('pending','sending')) as pending_outbound,
    (select count(*)::int from outbound_messages where status = 'failed') as failed_outbound,
    (select count(*)::int from outbound_messages where status = 'unknown') as unclear_outbound,
    (select count(*)::int from inbound_messages where status = 'failed') as failed_inbound,
    (select count(*)::int from webhook_deliveries where status = 'failed') as failed_webhooks,
    (select count(*)::int from webhook_deliveries where status = 'pending') as pending_webhooks`);
  return result.rows[0]!;
}

/**
 * Health of the installation for administrators: database, background jobs,
 * schedules, message queues and which optional features are configured.
 * Shows presence of settings only, never their values (except public URLs).
 */
export async function getStatus(ctx: ServiceContext): Promise<SystemStatus> {
  requireAdmin(ctx);
  const db = ctx.db;
  const ping = await attempt("database", () => timed(() => db.execute(sql`select 1`)), null);
  const migrations = await attempt("migrations", () => migrationCount(db), null);
  const worker = await attempt("worker", () => workerQueues(db), null);
  const health = await attempt("operations", () => operationalState(db), undefined);
  const counts = await attempt("messages", () => messageCounts(db), null);
  const systemEmail = await attempt("system email", () => readSystemEmail(db), null);

  const queues = (worker.value?.queues ?? []).map((row) => ({
    task: row.task,
    pending: Number(row.pending),
    running: Number(row.running),
    failed: Number(row.failed),
  }));
  const totals = queues.reduce(
    (sum, row) => ({
      pending: sum.pending + row.pending,
      running: sum.running + row.running,
      failed: sum.failed + row.failed,
    }),
    { pending: 0, running: 0, failed: 0 },
  );
  const lastRun = new Map(
    (worker.value?.crontabs ?? []).map((row) => [row.identifier, iso(row.last_execution)]),
  );
  const settings = config();
  const login = await attempt("staff sign-in", () => signInOptions(db), null);
  return {
    checkedAt: new Date().toISOString(),
    version: settings.APP_VERSION ?? null,
    database: {
      ok: ping.ok,
      latencyMs: ping.value?.ms ?? null,
      migrations: migrations.value,
    },
    backup: settings.BACKUP_MAX_AGE_HOURS
      ? { maxHours: settings.BACKUP_MAX_AGE_HOURS, overdue: health.value?.backup ?? null }
      : null,
    worker: {
      ok: worker.ok && health.value?.worker === false,
      stalled: health.value?.worker ?? null,
      queues,
      totals,
      oldestPendingSeconds:
        worker.value?.oldest == null ? null : Math.max(0, Math.round(Number(worker.value.oldest))),
      recentFailures: (worker.value?.failures ?? []).map((row) => ({
        id: row.id,
        task: row.task,
        // Older jobs may still have sensitive database or mail errors stored.
        lastError: null,
        attempts: Number(row.attempts),
        maxAttempts: Number(row.max_attempts),
        permanent: Number(row.attempts) >= Number(row.max_attempts),
        updatedAt: iso(row.updated_at) ?? new Date(0).toISOString(),
      })),
      schedules: CRON.map((item) => {
        const identifier = item.identifier ?? item.task;
        return {
          identifier,
          task: item.task,
          match: item.match,
          lastExecution: lastRun.get(identifier) ?? null,
        };
      }),
    },
    email: {
      pendingTransactional: counts.value?.pending_outbound ?? 0,
      failedTransactional: counts.value?.failed_outbound ?? 0,
      unclearTransactional: counts.value?.unclear_outbound ?? 0,
      failedMailing: health.value?.mailing ?? 0,
      failedInbound: counts.value?.failed_inbound ?? 0,
    },
    webhooks: {
      failedDeliveries: counts.value?.failed_webhooks ?? 0,
      pendingDeliveries: counts.value?.pending_webhooks ?? 0,
    },
    configuration: {
      appUrl: settings.APP_URL,
      publicUrl: settings.publicUrl,
      appRole: settings.APP_ROLE,
      singleSignOn: Boolean(login.value?.sso.enabled),
      singleSignOnName: login.value?.sso.enabled ? login.value.sso.name : null,
      passwordLogin: Boolean(login.value?.passwordLogin),
      smtpFallback: Boolean(systemEmail.value?.smtpUrlEncrypted),
      mailFrom: Boolean(systemEmail.value?.from),
      trustProxy: settings.TRUST_PROXY > 0,
      auditRetentionDays: settings.AUDIT_LOG_RETENTION_DAYS ?? null,
    },
  };
}
