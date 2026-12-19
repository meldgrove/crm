import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { config } from "../../config";
import { notify } from "../../core/notify";
import { getDb, type DbOrTx } from "../../db/client";
import { settings } from "../../db/schema";
import { logger } from "../../logger";

export async function recordBackup() {
  await getDb()
    .insert(settings)
    .values({ key: "backupCompleted", value: true })
    .onConflictDoUpdate({ target: settings.key, set: { updatedAt: sql`now()` } });
}

const stateSchema = z.object({
  worker: z.boolean(),
  backup: z.boolean(),
  email: z.number(),
  webhook: z.number(),
  mailing: z.number(),
});
type State = z.infer<typeof stateSchema>;
const observation = stateSchema.extend({ pending: stateSchema.keyof().array() });
export async function operationalState(db: DbOrTx) {
  const limit = config().BACKUP_MAX_AGE_HOURS;
  const [state] = (
    await db.execute<State>(sql`select
      (not exists(select 1 from settings where key='workerPulse' and updated_at>now()-interval '5 minutes')
        or exists(select 1 from graphile_worker._private_jobs j
          left join graphile_worker._private_job_queues q on q.id = j.job_queue_id
          where j.attempts<j.max_attempts and j.locked_at is null and q.locked_at is null
          and j.run_at < now()-interval '5 minutes')) as worker,
      (${limit !== undefined} and not exists(select 1 from settings where key='backupCompleted' and updated_at>now()-make_interval(hours=>${limit ?? 0}))) as backup,
      (select count(*)::int from outbound_messages where status in ('failed','unknown')) as email,
      (select count(*)::int from mailing_recipients where status in ('failed','unknown')) as mailing,
      (select count(*)::int from webhook_deliveries where status='failed') as webhook`)
  ).rows;
  return state;
}
const labels = {
  worker: "Background worker stalled",
  backup: "Backup overdue",
  email: "Email delivery failed or unconfirmed",
  webhook: "Webhook delivery failed",
  mailing: "Mailing delivery failed or unconfirmed",
};

// Run on the web process. A stalled worker cannot process its own alerts.
// Share the previous observation across restarts and multiple web replicas.
export async function checkOperations() {
  const raised = await getDb().transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('crm.monitor'))`);
    const [saved] = await tx.select().from(settings).where(eq(settings.key, "operations"));
    const previous = observation.safeParse(saved?.value).data;
    const state = await operationalState(tx);
    if (!state) return [];
    const keys = Object.keys(labels) as (keyof State)[];
    const unchanged = previous && keys.every((key) => previous[key] === state[key]);
    if (unchanged && !previous.pending.length) return [];
    // On upgrade, establish a baseline for historical delivery failures.
    const changes = keys.filter((key) =>
      previous ? Number(state[key]) > Number(previous[key]) : state[key] === true,
    );
    // If setup is still in progress, retry the bell notification once an
    // administrator is available. The incident is logged only on transition.
    const alerts = keys.filter(
      (key) => state[key] && (changes.includes(key) || previous?.pending.includes(key)),
    );
    let pending: (keyof State)[] = [];
    if (alerts.length) {
      // Use verified directory roles for external group policies. Local
      // roles there can differ from the rights of the signed-in person.
      const admins = await tx.execute<{ id: string }>(sql`select u.id from users u
        join staff_policies p on p.active
        left join staff_links l on l.revision=p.id and l.user_id=u.id
        where u.is_active and (p.policy->>'mode'='migration' or l.user_id is not null)
        and (case when p.policy->>'mode'='groups' and not coalesce((p.policy->>'native')::boolean,false)
          then l.directory_role else u.role end) in ('admin','superadmin')`);
      if (!admins.rows.length) {
        if (unchanged) return [];
        pending = alerts;
      }
      for (const { id } of admins.rows)
        for (const key of alerts)
          await notify(tx, { userId: id, type: `operations_${key}`, title: labels[key] });
    }
    const value = { ...state, pending };
    await tx
      .insert(settings)
      .values({ key: "operations", value })
      .onConflictDoUpdate({ target: settings.key, set: { value, updatedAt: sql`now()` } });
    return changes;
  });
  for (const alert of raised) logger.error({ alert }, labels[alert]);
}

export function startMonitoring() {
  // Give a fresh worker time to start and execute the first pulse.
  let running = false;
  const timer = setInterval(() => {
    if (running) return;
    running = true;
    void checkOperations()
      .catch((err: unknown) => logger.error({ err }, "Operational checks failed"))
      .finally(() => {
        running = false;
      });
  }, 2 * 60_000);
  timer.unref();
  return () => clearInterval(timer);
}
