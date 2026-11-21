import { and, asc, desc, eq, gt, inArray, isNotNull, sql, type SQL } from "drizzle-orm";
import type { Invitation, InviteInput } from "@crm/shared/api/events";
import { EMPTY_FILTER, type FilterState } from "@crm/shared/filters";
import type { Db, DbOrTx } from "../../db/client";
import { getDb } from "../../db/client";
import {
  activities,
  apiKeys,
  contacts,
  eventInvitations,
  eventRegistrations,
  segments,
  users,
} from "../../db/schema";
import { actorOf } from "../../auth/principal";
import { requireScope, type ServiceContext } from "../../core/context";
import { audit } from "../../core/audit";
import { requireAccess, visibleWhere } from "../../access/records";
import { AppError, conflict, fieldError, notFound } from "../../http/errors";
import { enqueue } from "../../jobs/queue";
import { filterCondition } from "../../records/listing";
import { backgroundContext, creatorColumns, loadCreator } from "./creator";
import { isPast, loadEventRow, lockEvent } from "./model";
import { newRegistrationId } from "./registrations";
import { insertSchedule } from "./schedules";
import { eventForRead, eventForWrite } from "./service";

/**
 * Inviting a segment. The request saves an invitation run (and its email
 * schedule) and returns; the `events.invite` job registers the segment's
 * contacts that the inviting person can read and that have an email address,
 * in batches, as open invitations: `pending` with `invitedAt` set and no
 * RSVP. Contacts with a registration keep it — except an unconfirmed public
 * registration, which becomes an invitation too. The invitation email waits
 * until every contact is registered.
 */

type InvitationRow = typeof eventInvitations.$inferSelect;

const BATCH = 500;

async function presentInvitations(db: DbOrTx, rows: InvitationRow[]): Promise<Invitation[]> {
  if (rows.length === 0) return [];
  const segmentIds = [...new Set(rows.flatMap((row) => (row.segmentId ? [row.segmentId] : [])))];
  const userIds = [...new Set(rows.flatMap((row) => (row.createdBy ? [row.createdBy] : [])))];
  const keyIds = [...new Set(rows.flatMap((row) => (row.createdByApiKeyId ? [row.createdByApiKeyId] : [])))];
  const segmentNames = new Map(
    segmentIds.length
      ? (
          await db
            .select({ id: segments.id, name: segments.name })
            .from(segments)
            .where(inArray(segments.id, segmentIds))
        ).map((row) => [row.id, row.name] as const)
      : [],
  );
  const creatorNames = new Map([
    ...(userIds.length
      ? (
          await db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, userIds))
        ).map((row) => [row.id, row.name] as const)
      : []),
    ...(keyIds.length
      ? (
          await db
            .select({ id: apiKeys.id, name: apiKeys.name })
            .from(apiKeys)
            .where(inArray(apiKeys.id, keyIds))
        ).map((row) => [row.id, row.name] as const)
      : []),
  ]);
  return rows.map((row) => {
    const creator = row.createdBy ?? row.createdByApiKeyId;
    return {
      id: row.id,
      eventId: row.eventId,
      segment: row.segmentId
        ? { id: row.segmentId, label: segmentNames.get(row.segmentId) ?? "Removed" }
        : null,
      status: row.status,
      total: row.total,
      invitedCount: row.invitedCount,
      skippedCount: row.skippedCount,
      lastError: row.lastError,
      scheduleId: row.scheduleId,
      createdBy: creator ? { id: creator, label: creatorNames.get(creator) ?? "Removed" } : null,
      createdAt: row.createdAt.toISOString(),
      finishedAt: row.finishedAt ? row.finishedAt.toISOString() : null,
    };
  });
}

/** `GET /events/{id}/invitations`: the latest invitation runs with their progress. */
export async function listInvitations(
  ctx: ServiceContext,
  eventId: string,
): Promise<{ items: Invitation[] }> {
  await eventForRead(ctx, eventId);
  const rows = await ctx.db
    .select()
    .from(eventInvitations)
    .where(eq(eventInvitations.eventId, eventId))
    .orderBy(desc(eventInvitations.createdAt))
    .limit(20);
  return { items: await presentInvitations(ctx.db, rows) };
}

/**
 * `POST /events/{id}/invite`: starts registering the segment's contacts as
 * invited and returns at once. With `email`, the invitation email is
 * scheduled (default: now) and goes out once everyone is registered.
 */
export async function inviteSegment(
  ctx: ServiceContext,
  eventId: string,
  input: InviteInput,
): Promise<Invitation> {
  requireScope(ctx, "segments:read");
  const row = await ctx.db.transaction(async (tx) => {
    const event = await eventForWrite(ctx, tx, eventId);
    if (event.status === "cancelled" || event.status === "completed" || isPast(event)) {
      throw conflict("This event is over or cancelled");
    }
    try {
      await requireAccess(ctx, "segment", input.segmentId, "read", tx);
    } catch (error) {
      if (error instanceof AppError) throw fieldError("segmentId", "Choose a segment you can see");
      throw error;
    }
    const schedule = input.email
      ? await insertSchedule(tx, ctx, event, {
          kind: "invitation",
          segmentId: input.segmentId,
          subject: input.email.subject,
          bodyHtml: input.email.bodyHtml,
          templateId: input.email.templateId,
          scheduledAt: input.email.scheduledAt ?? new Date().toISOString(),
        })
      : null;
    const [invitation] = await tx
      .insert(eventInvitations)
      .values({
        eventId,
        segmentId: input.segmentId,
        scheduleId: schedule?.id ?? null,
        ...creatorColumns(ctx),
      })
      .returning();
    await enqueue(
      tx,
      "events.invite",
      { invitationId: invitation!.id },
      {
        jobKey: `events.invite:${invitation!.id}`,
        maxAttempts: 5,
      },
    );
    await audit(tx, ctx, {
      action: "update",
      entityType: "event",
      entityId: eventId,
      changes: {
        invitation: [
          null,
          { id: invitation!.id, segmentId: input.segmentId, scheduleId: schedule?.id ?? null },
        ],
      },
    });
    return invitation!;
  });
  return (await presentInvitations(ctx.db, [row]))[0]!;
}

/** SQL on `contacts`: members of the segment (static members, or the dynamic segment's filter). */
async function segmentMembers(ctx: ServiceContext, segmentId: string): Promise<SQL> {
  const [segment] = await ctx.db
    .select({ type: segments.type, filters: segments.filters })
    .from(segments)
    .where(eq(segments.id, segmentId));
  if (!segment) throw notFound();
  if (segment.type === "static") {
    return sql`${contacts.id} in (select m.contact_id from segment_members m where m.segment_id = ${segmentId}::uuid)`;
  }
  return (
    (await filterCondition(ctx, "contact", (segment.filters as FilterState | null) ?? EMPTY_FILTER)) ??
    sql`true`
  );
}

async function finish(db: Db, id: string, status: "done" | "failed", lastError: string | null = null) {
  await db
    .update(eventInvitations)
    .set({ status, lastError, finishedAt: new Date() })
    .where(and(eq(eventInvitations.id, id), inArray(eventInvitations.status, ["pending", "running"])));
}

/** The `events.invite` job. Idempotent: it resumes after the last contact it stored. */
export async function processInvitation(invitationId: string, db: Db = getDb()): Promise<void> {
  const [invitation] = await db.select().from(eventInvitations).where(eq(eventInvitations.id, invitationId));
  if (!invitation || (invitation.status !== "pending" && invitation.status !== "running")) return;
  const creator = await loadCreator(db, invitation);
  if (!creator.principal) return finish(db, invitationId, "failed", creator.reason);
  const ctx = backgroundContext(db, creator.principal);
  const event = await loadEventRow(db, invitation.eventId, { includeDeleted: true });
  if (event.deletedAt) return finish(db, invitationId, "failed", "The event was deleted");
  try {
    if (!invitation.segmentId) throw notFound();
    await requireAccess(ctx, "segment", invitation.segmentId, "read");
    await requireAccess(ctx, "event", event.id, "write");
  } catch (error) {
    if (error instanceof AppError) {
      return finish(
        db,
        invitationId,
        "failed",
        "The segment was deleted, or its creator can no longer use it or the event",
      );
    }
    throw error;
  }
  let eligible: SQL;
  try {
    eligible = and(
      await segmentMembers(ctx, invitation.segmentId),
      // Every contact of the segment the creator can read: an invitation shows
      // no contact data, so API keys don't need contacts:read here.
      visibleWhere(ctx, "contact", "read"),
      isNotNull(contacts.email),
    )!;
  } catch (error) {
    if (error instanceof AppError) return finish(db, invitationId, "failed", error.message);
    throw error;
  }
  if (invitation.status === "pending") {
    const [count] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(contacts)
      .where(eligible);
    await db
      .update(eventInvitations)
      .set({ status: "running", total: Number(count?.count ?? 0) })
      // Not when it was cancelled meanwhile.
      .where(and(eq(eventInvitations.id, invitationId), eq(eventInvitations.status, "pending")));
  }
  let cursor = invitation.lastContactId;
  const actor = actorOf(ctx.principal);
  for (;;) {
    const batch = await db
      .select({ id: contacts.id })
      .from(contacts)
      .where(and(eligible, cursor ? gt(contacts.id, cursor) : undefined))
      .orderBy(asc(contacts.id))
      .limit(BATCH);
    if (batch.length === 0) break;
    const ids = batch.map((row) => row.id);
    const stopped = await db.transaction(async (tx) => {
      const [current] = await tx
        .select()
        .from(eventInvitations)
        .where(eq(eventInvitations.id, invitationId))
        .for("update");
      if (!current || current.status !== "running") return true;
      const locked = await lockEvent(tx, event.id);
      const now = new Date();
      const existing = await tx
        .select({
          id: eventRegistrations.id,
          contactId: eventRegistrations.contactId,
          status: eventRegistrations.status,
          invitedAt: eventRegistrations.invitedAt,
        })
        .from(eventRegistrations)
        .where(and(eq(eventRegistrations.eventId, event.id), inArray(eventRegistrations.contactId, ids)));
      const known = new Set(existing.map((row) => row.contactId));
      const fresh = ids.filter((id) => !known.has(id));
      const takeOver = existing.filter((row) => row.status === "pending" && row.invitedAt === null);
      const invited: { id: string; contactId: string }[] = [];
      if (fresh.length > 0) {
        const inserted = await tx
          .insert(eventRegistrations)
          .values(
            fresh.map((contactId) => ({
              ...newRegistrationId(),
              eventId: event.id,
              contactId,
              status: "pending" as const,
              source: "invitation" as const,
              sourceSegmentId: invitation.segmentId,
              invitedAt: now,
              registeredAt: now,
              locale: locked.locale,
            })),
          )
          .onConflictDoNothing()
          .returning({ id: eventRegistrations.id, contactId: eventRegistrations.contactId });
        invited.push(...inserted);
      }
      if (takeOver.length > 0) {
        const updated = await tx
          .update(eventRegistrations)
          .set({ invitedAt: now, sourceSegmentId: invitation.segmentId, updatedAt: now })
          .where(
            inArray(
              eventRegistrations.id,
              takeOver.map((row) => row.id),
            ),
          )
          .returning({ id: eventRegistrations.id, contactId: eventRegistrations.contactId });
        invited.push(...updated);
      }
      if (invited.length > 0) {
        await tx.insert(activities).values(
          invited.map((row) => ({
            entityType: "contact",
            entityId: row.contactId,
            type: "registration" as const,
            title: `Invited: ${locked.title}`,
            metadata: { status: "pending", eventId: event.id, registrationId: row.id, invitationId },
            relatedType: "event",
            relatedId: event.id,
            actorKind: actor.kind,
            actorId: actor.id,
            actorLabel: actor.label,
            occurredAt: now,
          })),
        );
      }
      await tx
        .update(eventInvitations)
        .set({
          invitedCount: sql`${eventInvitations.invitedCount} + ${invited.length}`,
          skippedCount: sql`${eventInvitations.skippedCount} + ${ids.length - invited.length}`,
          lastContactId: ids[ids.length - 1]!,
        })
        .where(eq(eventInvitations.id, invitationId));
      return false;
    });
    if (stopped) return;
    cursor = ids[ids.length - 1]!;
    if (batch.length < BATCH) break;
  }
  await finish(db, invitationId, "done");
}
