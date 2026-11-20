import { and, asc, eq, inArray, lt, sql } from "drizzle-orm";
import {
  AUDIENCE_STATUSES,
  type EmailSchedule,
  type EmailScheduleCreate,
  type EmailScheduleKind,
  type EmailSchedulePatch,
} from "@crm/shared/api/events";
import type { Db, DbOrTx } from "../../db/client";
import { getDb } from "../../db/client";
import {
  apiKeys,
  emailTemplates,
  eventEmailSchedules,
  eventInvitations,
  segments,
  users,
} from "../../db/schema";
import type { ServiceContext } from "../../core/context";
import { audit } from "../../core/audit";
import { sanitizeRichText } from "../../core/sanitize";
import { requireAccess } from "../../access/records";
import { AppError, conflict, fieldError, notFound, validationError } from "../../http/errors";
import { validateMergeFields } from "../../email/merge";
import { logger } from "../../logger";
import { startMailing } from "../mailings/start";
import { maySendMailings, requireMailingSender } from "../mailings/permissions";
import { backgroundContext, creatorColumns, loadCreator } from "./creator";
import { recipientMergeData } from "./merge-fields";
import { loadEventRow, type EventRow } from "./model";
import { eventForRead, eventForWrite, requireWriter } from "./service";

/**
 * Event email schedules: invitations, reminders and follow-ups prepared as a
 * mailing at a set time. Each runs with the access of whoever created it:
 * only contacts they can read receive it. Emails to registrations need write
 * access to the event; emails to a segment also need the permission to send
 * mailings (managers), when they are saved and when they run. Status:
 * pending → processing → prepared (with its mailing) | failed (with the
 * reason) | cancelled.
 */

type ScheduleRow = typeof eventEmailSchedules.$inferSelect;

const KIND_NAMES: Record<EmailScheduleKind, string> = {
  invitation: "Invitation",
  reminder: "Reminder",
  followup: "Follow-up",
};

// ── Representation ───────────────────────────────────────────────────────

async function presentSchedules(db: DbOrTx, rows: ScheduleRow[]): Promise<EmailSchedule[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((row) => row.id);
  const segmentIds = [...new Set(rows.flatMap((row) => (row.segmentId ? [row.segmentId] : [])))];
  const templateIds = [...new Set(rows.flatMap((row) => (row.templateId ? [row.templateId] : [])))];
  const userIds = [...new Set(rows.flatMap((row) => (row.createdBy ? [row.createdBy] : [])))];
  const keyIds = [...new Set(rows.flatMap((row) => (row.createdByApiKeyId ? [row.createdByApiKeyId] : [])))];
  const names = async (
    table: typeof segments | typeof emailTemplates | typeof users | typeof apiKeys,
    list: string[],
  ) =>
    new Map(
      list.length === 0
        ? []
        : (
            await db.select({ id: table.id, name: table.name }).from(table).where(inArray(table.id, list))
          ).map((row) => [row.id, row.name] as const),
    );
  // One after the other: `db` is often a transaction, whose single connection can't run
  // queries in parallel (pg queues them and warns; pg 9 refuses).
  const segmentNames = await names(segments, segmentIds);
  const templateNames = await names(emailTemplates, templateIds);
  const userNames = await names(users, userIds);
  const keyNames = await names(apiKeys, keyIds);
  const invitations = await db
    .select({ id: eventInvitations.id, scheduleId: eventInvitations.scheduleId })
    .from(eventInvitations)
    .where(inArray(eventInvitations.scheduleId, ids));
  const invitationOf = new Map(invitations.map((row) => [row.scheduleId!, row.id]));
  const ref = (id: string | null, map: Map<string, string>) =>
    id ? { id, label: map.get(id) ?? "Removed" } : null;
  return rows.map((row) => ({
    id: row.id,
    eventId: row.eventId,
    kind: row.kind,
    statuses: (row.audience.statuses ?? []).filter((status): status is (typeof AUDIENCE_STATUSES)[number] =>
      (AUDIENCE_STATUSES as readonly string[]).includes(status),
    ),
    segment: ref(row.segmentId, segmentNames),
    template: ref(row.templateId, templateNames),
    subject: row.subject,
    bodyHtml: row.bodyHtml,
    scheduledAt: row.scheduledAt.toISOString(),
    status: row.status,
    mailingId: row.mailingId,
    lastError: row.lastError,
    invitationId: invitationOf.get(row.id) ?? null,
    createdBy: row.createdBy
      ? ref(row.createdBy, userNames)
      : row.createdByApiKeyId
        ? ref(row.createdByApiKeyId, keyNames)
        : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }));
}

async function presentSchedule(db: DbOrTx, row: ScheduleRow): Promise<EmailSchedule> {
  return (await presentSchedules(db, [row]))[0]!;
}

/** `GET /events/{id}/emails`. */
export async function listSchedules(
  ctx: ServiceContext,
  eventId: string,
): Promise<{ items: EmailSchedule[] }> {
  await eventForRead(ctx, eventId);
  const rows = await ctx.db
    .select()
    .from(eventEmailSchedules)
    .where(eq(eventEmailSchedules.eventId, eventId))
    .orderBy(asc(eventEmailSchedules.scheduledAt), asc(eventEmailSchedules.createdAt));
  return { items: await presentSchedules(ctx.db, rows) };
}

// ── Validation ───────────────────────────────────────────────────────────

/** Subject and body: known merge fields only; the body sanitized. */
function cleanContent(subject: string, bodyHtml: string) {
  const unknown = validateMergeFields([subject, bodyHtml]);
  if (unknown.length > 0) {
    const message = `Unknown merge fields: ${unknown.map((key) => `{{${key}}}`).join(", ")}`;
    throw validationError({ bodyHtml: [message] }, message);
  }
  const html = sanitizeRichText(bodyHtml);
  if (!html.replace(/<[^>]*>/g, "").trim() && !/<img\b/i.test(html))
    throw fieldError("bodyHtml", "Write the email");
  return { subject: subject.trim().replace(/[\r\n]+/g, " "), bodyHtml: html };
}

async function checkReadable(
  ctx: ServiceContext,
  db: DbOrTx,
  type: "segment" | "email_template",
  id: string,
  field: string,
) {
  try {
    await requireAccess(ctx, type, id, "read", db);
  } catch (error) {
    if (error instanceof AppError) {
      throw fieldError(
        field,
        type === "segment" ? "Choose a segment you can see" : "Choose a template you can use",
      );
    }
    throw error;
  }
}

/**
 * An email to a segment is a mailing to its contacts: it needs the
 * permission to send mailings (managers), not only write access to the event.
 */
function requireSegmentSender(ctx: ServiceContext) {
  requireMailingSender(ctx, "Only managers can email a segment");
}

/** Registration statuses, or a segment: exactly one. */
async function cleanAudience(
  ctx: ServiceContext,
  db: DbOrTx,
  statuses: string[] | undefined,
  segmentId: string | null | undefined,
) {
  const unique = [...new Set(statuses ?? [])];
  if (segmentId && unique.length > 0) throw fieldError("statuses", "Choose statuses or a segment, not both");
  if (!segmentId && unique.length === 0) throw fieldError("statuses", "Choose who receives this email");
  if (segmentId) {
    requireSegmentSender(ctx);
    await checkReadable(ctx, db, "segment", segmentId, "segmentId");
  }
  return { audience: segmentId ? {} : { statuses: unique }, segmentId: segmentId ?? null };
}

// ── Create, change, cancel, delete ───────────────────────────────────────

/** Inserts a schedule (used by `POST /events/{id}/emails` and by invitations). */
export async function insertSchedule(
  tx: DbOrTx,
  ctx: ServiceContext,
  event: EventRow,
  input: EmailScheduleCreate,
): Promise<ScheduleRow> {
  const content = cleanContent(input.subject, input.bodyHtml);
  const audience = await cleanAudience(ctx, tx, input.statuses, input.segmentId);
  if (input.templateId) await checkReadable(ctx, tx, "email_template", input.templateId, "templateId");
  const [row] = await tx
    .insert(eventEmailSchedules)
    .values({
      eventId: event.id,
      kind: input.kind,
      ...audience,
      ...content,
      templateId: input.templateId ?? null,
      scheduledAt: new Date(input.scheduledAt),
      ...creatorColumns(ctx),
    })
    .returning();
  await audit(tx, ctx, {
    action: "update",
    entityType: "event",
    entityId: event.id,
    changes: { emailSchedule: [null, { id: row!.id, kind: row!.kind, scheduledAt: row!.scheduledAt }] },
  });
  return row!;
}

/** `POST /events/{id}/emails`. */
export async function createSchedule(
  ctx: ServiceContext,
  eventId: string,
  input: EmailScheduleCreate,
): Promise<EmailSchedule> {
  return ctx.db.transaction(async (tx) => {
    const event = await eventForWrite(ctx, tx, eventId);
    return presentSchedule(tx, await insertSchedule(tx, ctx, event, input));
  });
}

async function scheduleForWrite(ctx: ServiceContext, tx: DbOrTx, id: string) {
  requireWriter(ctx);
  const [located] = await tx
    .select({ eventId: eventEmailSchedules.eventId })
    .from(eventEmailSchedules)
    .where(eq(eventEmailSchedules.id, id));
  if (!located) throw notFound();
  const event = await eventForWrite(ctx, tx, located.eventId);
  const [row] = await tx
    .select()
    .from(eventEmailSchedules)
    .where(eq(eventEmailSchedules.id, id))
    .for("update");
  if (!row) throw notFound();
  return { event, row };
}

function notEditable(row: ScheduleRow) {
  if (row.status === "processing") return conflict("This email is being prepared right now");
  if (row.status === "prepared") return conflict("This email was already prepared as a mailing");
  return conflict("This email was cancelled. Schedule a new one.");
}

/**
 * `PATCH /event-emails/{id}`: pending and failed schedules. Saving a failed
 * one schedules it again.
 */
export async function updateSchedule(
  ctx: ServiceContext,
  id: string,
  patch: EmailSchedulePatch,
): Promise<EmailSchedule> {
  return ctx.db.transaction(async (tx) => {
    const { event, row } = await scheduleForWrite(ctx, tx, id);
    if (row.status !== "pending" && row.status !== "failed") throw notEditable(row);
    // Saving makes the email run with this principal's access.
    if (row.segmentId) requireSegmentSender(ctx);
    const values: Partial<typeof eventEmailSchedules.$inferInsert> = {};
    if (patch.kind !== undefined) values.kind = patch.kind;
    if (patch.subject !== undefined || patch.bodyHtml !== undefined) {
      Object.assign(values, cleanContent(patch.subject ?? row.subject, patch.bodyHtml ?? row.bodyHtml));
    }
    if (patch.statuses !== undefined || patch.segmentId !== undefined) {
      Object.assign(
        values,
        await cleanAudience(
          ctx,
          tx,
          patch.statuses ?? (patch.segmentId ? [] : row.audience.statuses),
          patch.segmentId !== undefined ? patch.segmentId : patch.statuses?.length ? null : row.segmentId,
        ),
      );
    }
    if (patch.templateId !== undefined) {
      if (patch.templateId) await checkReadable(ctx, tx, "email_template", patch.templateId, "templateId");
      values.templateId = patch.templateId;
    }
    if (patch.scheduledAt !== undefined) values.scheduledAt = new Date(patch.scheduledAt);
    const [updated] = await tx
      .update(eventEmailSchedules)
      .set({ ...values, status: "pending", lastError: null, ...creatorColumns(ctx), updatedAt: new Date() })
      .where(eq(eventEmailSchedules.id, id))
      .returning();
    await audit(tx, ctx, {
      action: "update",
      entityType: "event",
      entityId: event.id,
      changes: { [`emailSchedules.${id}`]: Object.keys(values) },
    });
    return presentSchedule(tx, updated!);
  });
}

/** `POST /event-emails/{id}/cancel`: stops a pending (or failed) schedule. A prepared one answers 409. */
export async function cancelSchedule(ctx: ServiceContext, id: string): Promise<EmailSchedule> {
  return ctx.db.transaction(async (tx) => {
    const { event, row } = await scheduleForWrite(ctx, tx, id);
    if (row.status === "cancelled") return presentSchedule(tx, row);
    if (row.status !== "pending" && row.status !== "failed") throw notEditable(row);
    const [updated] = await tx
      .update(eventEmailSchedules)
      .set({ status: "cancelled", updatedAt: new Date() })
      .where(eq(eventEmailSchedules.id, id))
      .returning();
    await audit(tx, ctx, {
      action: "update",
      entityType: "event",
      entityId: event.id,
      changes: { [`emailSchedules.${id}.status`]: [row.status, "cancelled"] },
    });
    return presentSchedule(tx, updated!);
  });
}

/** `DELETE /event-emails/{id}`: any schedule but one being prepared. A prepared mailing stays. */
export async function deleteSchedule(ctx: ServiceContext, id: string): Promise<void> {
  await ctx.db.transaction(async (tx) => {
    const { event, row } = await scheduleForWrite(ctx, tx, id);
    if (row.status === "processing") throw notEditable(row);
    await tx.delete(eventEmailSchedules).where(eq(eventEmailSchedules.id, id));
    await audit(tx, ctx, {
      action: "update",
      entityType: "event",
      entityId: event.id,
      changes: { emailSchedule: [{ id, kind: row.kind, status: row.status }, null] },
    });
  });
}

// ── Processing ───────────────────────────────────────────────────────────

/** A schedule that can't run, with a reason for the people who set it up. */
class ScheduleFailure extends Error {}

/** A schedule left in `processing` this long (a crashed worker) is tried again. */
const STUCK_AFTER_MS = 15 * 60 * 1000;

/**
 * The cron task (every minute): claims due schedules with `for update skip
 * locked`, then prepares each as a mailing. Invitation schedules wait until
 * their invitation run registered everyone. Returns the ids it handled.
 */
export async function processDueSchedules(db: Db = getDb(), now = new Date()): Promise<string[]> {
  await db
    .update(eventEmailSchedules)
    .set({ status: "pending", updatedAt: now })
    .where(
      and(
        eq(eventEmailSchedules.status, "processing"),
        lt(eventEmailSchedules.updatedAt, new Date(now.getTime() - STUCK_AFTER_MS)),
      ),
    );
  const claimed = await db.transaction(async (tx) => {
    const due = await tx.execute<{ id: string }>(sql`
      select s.id from event_email_schedules s
      where s.status = 'pending' and s.scheduled_at <= ${now.toISOString()}::timestamptz
        and not exists (
          select 1 from event_invitations i where i.schedule_id = s.id and i.status in ('pending', 'running')
        )
      order by s.scheduled_at, s.id
      limit 20
      for update of s skip locked`);
    const ids = due.rows.map((row) => row.id);
    if (ids.length > 0) {
      await tx
        .update(eventEmailSchedules)
        .set({ status: "processing", updatedAt: now })
        .where(inArray(eventEmailSchedules.id, ids));
    }
    return ids;
  });
  for (const id of claimed) await runSchedule(db, id);
  return claimed;
}

/**
 * Prepares one claimed schedule: the creator must still be active and able to
 * read the event, its template and segment; then `startMailing` creates the
 * mailing in the same transaction that marks the schedule prepared.
 */
export async function runSchedule(db: Db, id: string): Promise<void> {
  try {
    await db.transaction(async (tx) => {
      const [schedule] = await tx
        .select()
        .from(eventEmailSchedules)
        .where(eq(eventEmailSchedules.id, id))
        .for("update");
      if (!schedule || schedule.status !== "processing") return;
      const creator = await loadCreator(db, schedule);
      if (!creator.principal) throw new ScheduleFailure(creator.reason);
      const ctx = backgroundContext(db, creator.principal);
      const event = await loadEventRow(tx, schedule.eventId, { includeDeleted: true });
      if (event.deletedAt) throw new ScheduleFailure("The event was deleted");
      try {
        await requireAccess(ctx, "event", event.id, "read", tx);
        if (schedule.templateId) await requireAccess(ctx, "email_template", schedule.templateId, "read", tx);
        if (schedule.segmentId) await requireAccess(ctx, "segment", schedule.segmentId, "read", tx);
      } catch (error) {
        if (error instanceof AppError) {
          throw new ScheduleFailure(
            "The person who scheduled this email can no longer read the event, its template or segment",
          );
        }
        throw error;
      }
      if (!schedule.segmentId && !(schedule.audience.statuses ?? []).length) {
        throw new ScheduleFailure("The email has no recipients chosen");
      }
      if (schedule.segmentId && !maySendMailings(creator.principal)) {
        throw new ScheduleFailure(
          "The person who scheduled this email may no longer send mailings to a segment",
        );
      }
      const result = await startMailing(tx, ctx, {
        name: `${event.title}: ${KIND_NAMES[schedule.kind]}`,
        subject: schedule.subject,
        bodyHtml: schedule.bodyHtml,
        templateId: schedule.templateId,
        ownerId: creator.principal.kind === "user" ? creator.principal.id : event.ownerId,
        teamId: event.teamId,
        audience: schedule.segmentId
          ? { kind: "segment", segmentId: schedule.segmentId }
          : { kind: "event", eventId: event.id, statuses: schedule.audience.statuses ?? [] },
        eventId: event.id,
        recipientMergeData: recipientMergeData(event),
      });
      await tx
        .update(eventEmailSchedules)
        .set({ status: "prepared", mailingId: result.mailingId, lastError: null, updatedAt: new Date() })
        .where(eq(eventEmailSchedules.id, id));
      await audit(tx, ctx, {
        action: "update",
        entityType: "event",
        entityId: event.id,
        changes: {
          [`emailSchedules.${id}.status`]: ["processing", "prepared"],
          mailingId: result.mailingId,
          recipientCount: result.recipientCount,
        },
      });
    });
  } catch (error) {
    const reason =
      error instanceof ScheduleFailure || error instanceof AppError
        ? error.message
        : "Preparing the mailing failed. Edit the email to try again.";
    if (!(error instanceof ScheduleFailure))
      logger.warn({ err: error, scheduleId: id }, "event email schedule failed");
    await db
      .update(eventEmailSchedules)
      .set({ status: "failed", lastError: reason, updatedAt: new Date() })
      .where(and(eq(eventEmailSchedules.id, id), eq(eventEmailSchedules.status, "processing")));
  }
}
