import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Actor } from "@crm/shared/attribution";
import type { DbOrTx } from "../../db/client";
import { activities, meetingOrganizations, meetingParticipants, type meetings } from "../../db/schema";
import { addActivity } from "../../core/activities";

/**
 * A meeting appears on the timeline of every participating contact, every
 * linked organization and its deal: one `meeting` activity per linked
 * record, related to the meeting. The activities follow the meeting: title,
 * time and status are kept current, newly linked records get one, unlinked
 * records lose theirs, and deleting the meeting removes them all.
 *
 * Visibility: an entry related to a meeting shows only to people who can
 * read the meeting too (see core/activities.ts).
 */

type MeetingRow = typeof meetings.$inferSelect;
type Target = { entityType: "contact" | "organization" | "deal"; entityId: string };

const keyOf = (target: Target) => `${target.entityType}:${target.entityId}`;

/** The records whose timelines should show the meeting (none for a deleted meeting). */
async function linkedRecords(db: DbOrTx, meeting: MeetingRow): Promise<Target[]> {
  if (meeting.deletedAt) return [];
  const contacts = await db
    .select({ id: meetingParticipants.contactId })
    .from(meetingParticipants)
    .where(eq(meetingParticipants.meetingId, meeting.id));
  const organizations = await db
    .select({ id: meetingOrganizations.organizationId })
    .from(meetingOrganizations)
    .where(eq(meetingOrganizations.meetingId, meeting.id));
  return [
    ...contacts.map((row) => ({ entityType: "contact" as const, entityId: row.id })),
    ...organizations.map((row) => ({ entityType: "organization" as const, entityId: row.id })),
    ...(meeting.dealId ? [{ entityType: "deal" as const, entityId: meeting.dealId }] : []),
  ];
}

/** What every activity of the meeting shows. */
function content(meeting: MeetingRow) {
  const metadata: Record<string, unknown> = { meetingId: meeting.id, status: meeting.status };
  if (meeting.location) metadata.location = meeting.location;
  return {
    title: meeting.title,
    occurredAt: meeting.startAt ?? meeting.createdAt,
    metadata,
  };
}

const sameMetadata = (a: Record<string, unknown>, b: Record<string, unknown>) =>
  JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());

/**
 * Brings the meeting activities of linked records in line with the meeting,
 * in the caller's transaction. Idempotent; duplicates (e.g. after merging
 * two participating contacts) are removed.
 */
export async function syncMeetingActivities(db: DbOrTx, meeting: MeetingRow, actor: Actor): Promise<void> {
  const wanted = new Map((await linkedRecords(db, meeting)).map((target) => [keyOf(target), target]));
  const existing = await db
    .select({
      id: activities.id,
      entityType: activities.entityType,
      entityId: activities.entityId,
      title: activities.title,
      occurredAt: activities.occurredAt,
      metadata: activities.metadata,
    })
    .from(activities)
    .where(
      and(
        eq(activities.relatedType, "meeting"),
        eq(activities.relatedId, meeting.id),
        eq(activities.type, "meeting"),
        isNull(activities.deletedAt),
      ),
    )
    .orderBy(activities.createdAt, activities.id);

  const next = content(meeting);
  const kept = new Set<string>();
  const remove: string[] = [];
  const refresh: string[] = [];
  for (const row of existing) {
    const key = `${row.entityType}:${row.entityId}`;
    if (!wanted.has(key) || kept.has(key)) {
      remove.push(row.id);
      continue;
    }
    kept.add(key);
    if (
      row.title !== next.title ||
      row.occurredAt.getTime() !== next.occurredAt.getTime() ||
      !sameMetadata(row.metadata ?? {}, next.metadata)
    ) {
      refresh.push(row.id);
    }
  }

  if (remove.length > 0) {
    await db
      .update(activities)
      .set({ deletedAt: sql`now()`, updatedAt: sql`now()` })
      .where(inArray(activities.id, remove));
  }
  if (refresh.length > 0) {
    await db
      .update(activities)
      .set({ ...next, updatedAt: sql`now()` })
      .where(inArray(activities.id, refresh));
  }
  for (const [key, target] of wanted) {
    if (kept.has(key)) continue;
    await addActivity(db, {
      ...target,
      type: "meeting",
      ...next,
      related: { type: "meeting", id: meeting.id },
      actor,
    });
  }
}
