import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runCli } from "../../cli/main";
import { checkOperations, operationalState } from "./monitor";
import { sql } from "drizzle-orm";
import { statusSchema } from "@crm/shared/api/status";
import { resetConfigForTests } from "../../config";
import { getDb } from "../../db/client";
import { outboundMessages, notifications } from "../../db/schema";
import { enqueue } from "../../jobs/queue";
import {
  createApiKey,
  createUser,
  request,
  runTask,
  resetDatabase,
  setSystemEmail,
  signIn,
} from "../../test/helpers";

const PASSWORD = "correct-horse-battery";

describe("status", () => {
  beforeEach(resetDatabase);
  afterEach(() => {
    delete process.env.BACKUP_MAX_AGE_HOURS;
    delete process.env.APP_VERSION;
    resetConfigForTests();
  });

  it("reports database, jobs, schedules, queues and configuration without secrets", async () => {
    const admin = await createUser({ role: "admin", password: PASSWORD });
    const cookie = await signIn(admin.email, PASSWORD);
    const db = getDb();
    await setSystemEmail();
    await enqueue(db, "audit.retention", {});
    await enqueue(db, "audit.retention", {}, { runAt: new Date(Date.now() + 3_600_000) });
    await enqueue(db, "maintenance.cleanup", {}, { maxAttempts: 1 });
    // A job that ran out of attempts.
    await db.execute(sql`update graphile_worker._private_jobs
      set attempts = max_attempts, last_error = ${"boom ".repeat(200)}
      where task_id = (select id from graphile_worker._private_tasks where identifier = 'maintenance.cleanup')`);
    await db.execute(sql`update graphile_worker._private_jobs set run_at = now() - interval '5 minutes'
      where task_id = (select id from graphile_worker._private_tasks where identifier = 'audit.retention') and run_at <= now()`);
    await db.insert(outboundMessages).values([
      {
        kind: "invitation",
        toEmail: "a@example.org",
        subject: "s",
        bodyHtml: "",
        bodyText: "",
        status: "failed",
      },
      {
        kind: "invitation",
        toEmail: "b@example.org",
        subject: "s",
        bodyHtml: "",
        bodyText: "",
        status: "unknown",
      },
    ]);

    const response = await request("GET", "/api/v1/status", { cookie });
    expect(response.status).toBe(200);
    const status = statusSchema.parse(response.body);
    expect(status.database.ok).toBe(true);
    expect(status.database.latencyMs).toBeGreaterThanOrEqual(0);
    expect(status.database.migrations).toBe(0);
    expect(status.worker.queues).toEqual([
      { task: "audit.retention", pending: 2, running: 0, failed: 0 },
      { task: "maintenance.cleanup", pending: 0, running: 0, failed: 1 },
    ]);
    expect(status.worker.totals).toEqual({ pending: 2, running: 0, failed: 1 });
    expect(status.worker.oldestPendingSeconds).toBeGreaterThanOrEqual(299);
    expect(status.worker.recentFailures).toHaveLength(1);
    expect(status.worker.recentFailures[0]).toMatchObject({ task: "maintenance.cleanup", permanent: true });
    expect(status.worker.recentFailures[0]!.lastError).toBeNull();
    expect(status.worker.schedules.map((schedule) => schedule.identifier)).toContain("audit.retention");
    expect(status.email).toMatchObject({ failedTransactional: 1, unclearTransactional: 1 });
    await runTask("status.pulse", {});
    await checkOperations();
    expect((await db.select().from(notifications)).map((row) => row.type)).toEqual(["operations_worker"]);
    // The invitation of the admin's sign-in is not queued; the setup enqueued nothing else.
    expect(status.configuration).toMatchObject({
      appUrl: "http://localhost:3000",
      singleSignOn: false,
      smtpFallback: true,
      mailFrom: true,
      auditRetentionDays: null,
    });
    expect(JSON.stringify(response.body)).not.toMatch(/test-secret|smtp:\/\//);
    // Built from source: no release version.
    expect(status.version).toBeNull();

    const member = await createUser({ role: "manager", password: PASSWORD });
    expect(
      (await request("GET", "/api/v1/status", { cookie: await signIn(member.email, PASSWORD) })).status,
    ).toBe(403);
    const { token } = await createApiKey({ role: "admin" });
    expect((await request("GET", "/api/v1/status", { token })).status).toBe(403);
  });

  it("only counts overdue jobs when their queue can run", async () => {
    const db = getDb();
    await runTask("status.pulse", {});
    await enqueue(db, "audit.retention", {}, { queueName: "busy", runAt: new Date(Date.now() - 6 * 60_000) });
    await db.execute(sql`update graphile_worker._private_job_queues set locked_at=now(), locked_by='busy'`);
    expect((await operationalState(db))?.worker).toBe(false);
    await db.execute(sql`update graphile_worker._private_job_queues set locked_at=null, locked_by=null`);
    expect((await operationalState(db))?.worker).toBe(true);
  });

  it("alerts administrators once across web replicas and re-arms after recovery", async () => {
    const db = getDb();
    const admin = await createUser({ role: "admin" });
    await createUser({ role: "member" });
    await runTask("status.pulse", {});
    expect(await operationalState(db)).toMatchObject({ worker: false, backup: false });
    await checkOperations();
    expect(await db.select().from(notifications)).toHaveLength(0);
    process.env.BACKUP_MAX_AGE_HOURS = "24";
    resetConfigForTests();
    await db.execute(sql`update settings set updated_at=now()-interval '6 minutes' where key='workerPulse'`);
    await db.insert(outboundMessages).values({
      kind: "invitation",
      toEmail: "invite@example.org",
      subject: "Invitation",
      bodyHtml: "",
      bodyText: "",
      status: "unknown",
    });
    await Promise.all([checkOperations(), checkOperations()]);
    const alerts = await db.select().from(notifications);
    expect(alerts.map((a) => a.type).sort()).toEqual([
      "operations_backup",
      "operations_email",
      "operations_worker",
    ]);
    expect(alerts.every((a) => a.userId === admin.id)).toBe(true);
    await runTask("status.pulse", {});
    expect(
      await runCli(["backup-completed"], { readStdin: async () => "", out: () => {}, err: () => {} }),
    ).toBe(0);
    expect(await operationalState(db)).toMatchObject({ worker: false, backup: false });
    await checkOperations();
    await db.execute(sql`update notifications set created_at=now()-interval '1 day'`);
    await db.execute(
      sql`update settings set updated_at=now()-interval '25 hours' where key='backupCompleted'`,
    );
    await checkOperations();
    expect(await db.select().from(notifications)).toHaveLength(4);
  });

  it("notifies the first admin of an incident that started before setup", async () => {
    await checkOperations();
    const admin = await createUser({ role: "admin" });
    await checkOperations();
    expect(await getDb().select().from(notifications)).toMatchObject([
      { userId: admin.id, type: "operations_worker" },
    ]);
  });

  it("reports the version of a release image", async () => {
    process.env.APP_VERSION = "1.4.0";
    resetConfigForTests();
    const admin = await createUser({ role: "admin", password: PASSWORD });
    const cookie = await signIn(admin.email, PASSWORD);
    const response = await request("GET", "/api/v1/status", { cookie });
    expect(statusSchema.parse(response.body).version).toBe("1.4.0");
  });
});
