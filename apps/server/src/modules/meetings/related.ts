import { and, sql, type SQL } from "drizzle-orm";
import type {
  MeetingStatus,
  MeetingSummary,
  RelatedMeetings,
  RelatedMeetingsQuery,
} from "@crm/shared/api/meetings";
import { meetings } from "../../db/schema";
import { requireScope, type ServiceContext } from "../../core/context";
import { requireAccess, visibleWhere } from "../../access/records";
import { validationError } from "../../http/errors";
import { readableBy } from "../../records/sql";

/**
 * `GET /meetings/related`: the meetings of a contact (participant), an
 * organization or a deal that the principal can read, split into upcoming
 * (soonest first, including meetings in progress) and past (latest first).
 * The record itself needs read access (404 otherwise); API keys need
 * `contacts:read` for a contact.
 */
export async function relatedMeetings(
  ctx: ServiceContext,
  query: RelatedMeetingsQuery,
): Promise<RelatedMeetings> {
  requireScope(ctx, "meetings:read");
  const anchors = [
    query.contactId ? (["contact", query.contactId] as const) : null,
    query.organizationId ? (["organization", query.organizationId] as const) : null,
    query.dealId ? (["deal", query.dealId] as const) : null,
  ].filter((anchor) => anchor !== null);
  if (anchors.length !== 1) {
    throw validationError(
      { contactId: ["Pass exactly one of contactId, organizationId or dealId"] },
      "Pass exactly one of contactId, organizationId or dealId",
    );
  }
  const [type, id] = anchors[0]!;
  if (type === "contact") requireScope(ctx, "contacts:read");
  await requireAccess(ctx, type, id, "read");

  // Qualified by hand: drizzle leaves columns unqualified in single-table selections.
  const meetingId = sql.raw('"meetings"."id"');
  const linked: SQL =
    type === "contact"
      ? sql`exists (select 1 from meeting_participants l where l.meeting_id = ${meetingId} and l.contact_id = ${id}::uuid)`
      : type === "organization"
        ? sql`exists (select 1 from meeting_organizations l where l.meeting_id = ${meetingId} and l.organization_id = ${id}::uuid)`
        : sql`${meetings.dealId} = ${id}::uuid`;
  const base = and(visibleWhere(ctx, "meeting", "read"), linked)!;
  const upcoming = sql`coalesce(${meetings.endAt}, ${meetings.startAt}) >= now()`;
  const past = sql`(${meetings.startAt} is null or coalesce(${meetings.endAt}, ${meetings.startAt}) < now())`;
  const participantCount = sql<number>`(select count(*)::int from meeting_participants l join contacts r on r.id = l.contact_id
    where l.meeting_id = ${meetingId} and r.deleted_at is null and ${readableBy(ctx, "contact")})`;

  const select = (condition: SQL, order: SQL) =>
    ctx.db
      .select({
        id: meetings.id,
        title: meetings.title,
        status: meetings.status,
        startAt: meetings.startAt,
        endAt: meetings.endAt,
        location: meetings.location,
        meetingUrl: meetings.meetingUrl,
        participantCount,
      })
      .from(meetings)
      .where(and(base, condition))
      .orderBy(order, meetings.id)
      .limit(query.limit);
  const count = async (condition: SQL) => {
    const [row] = await ctx.db
      .select({ total: sql<number>`count(*)::int` })
      .from(meetings)
      .where(and(base, condition));
    return Number(row?.total ?? 0);
  };

  const [upcomingRows, pastRows, upcomingTotal, pastTotal] = await Promise.all([
    select(upcoming, sql`${meetings.startAt} asc`),
    select(past, sql`${meetings.startAt} desc nulls last`),
    count(upcoming),
    count(past),
  ]);
  const summary = (row: (typeof upcomingRows)[number]): MeetingSummary => ({
    id: row.id,
    title: row.title,
    status: row.status as MeetingStatus,
    startAt: row.startAt ? row.startAt.toISOString() : null,
    endAt: row.endAt ? row.endAt.toISOString() : null,
    location: row.location,
    meetingUrl: row.meetingUrl,
    participantCount: Number(row.participantCount),
  });
  return {
    upcoming: upcomingRows.map(summary),
    past: pastRows.map(summary),
    upcomingTotal,
    pastTotal,
  };
}
