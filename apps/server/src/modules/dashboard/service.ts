import { and, asc, desc, eq, gte, inArray, isNull, ne, or, sql, type SQL } from "drizzle-orm";
import type {
  Dashboard,
  DashboardActivity,
  DashboardDeal,
  DashboardEvent,
  DashboardMeeting,
  DashboardRecord,
  DashboardStage,
} from "@crm/shared/api/dashboard";
import { ACTOR_KINDS, type ActorKind } from "@crm/shared/attribution";
import { RECORD_TYPES, type RecordType } from "@crm/shared/entities";
import {
  activities,
  contacts,
  deals,
  eventRegistrations,
  events,
  meetingParticipants,
  meetings,
  organizations,
  pipelineStages,
  pipelines,
} from "../../db/schema";
import type { UserPrincipal } from "../../auth/principal";
import { requireUser, type ServiceContext } from "../../core/context";
import { relatedActivityVisible } from "../../core/activities";
import { SHAREABLE_TABLES, visibleWhere } from "../../access/records";
import { readableBy } from "../../records/sql";
import { contactNameSql } from "../../records/types/contact";

/**
 * `GET /dashboard`: counts, the person's open deals, the first active
 * pipeline, upcoming meetings and events, recent activity and the records
 * they own. Every query is limited to what the person can read and stays
 * small (counts, aggregates and short, indexed top-N lists).
 */

const NEXT_DEALS = 5;
const UPCOMING = 5;
const ACTIVITY = 15;
const MY_RECORDS = 8;

const toNumber = (value: unknown): number => (value === null || value === undefined ? 0 : Number(value));

async function counts(ctx: ServiceContext): Promise<Dashboard["counts"]> {
  const count = (table: SQL, where: SQL | undefined) =>
    sql<number>`(select count(*)::int from ${table} where ${where ?? sql`true`})`;
  const [row] = await ctx.db
    .execute<{ contacts: number; organizations: number; open_deals: number }>(
      sql`
    select
      ${count(sql`${contacts}`, visibleWhere(ctx, "contact"))} as contacts,
      ${count(sql`${organizations}`, visibleWhere(ctx, "organization"))} as organizations,
      (select count(*)::int from ${deals} join ${pipelineStages} on ${pipelineStages.id} = ${deals.stageId}
        where ${pipelineStages.kind} = 'open' and ${visibleWhere(ctx, "deal")}) as open_deals`,
    )
    .then((result) => result.rows);
  return {
    contacts: toNumber(row?.contacts),
    organizations: toNumber(row?.organizations),
    openDeals: toNumber(row?.open_deals),
  };
}

async function myDeals(ctx: ServiceContext, user: UserPrincipal): Promise<Dashboard["myDeals"]> {
  const mine = and(
    isNull(deals.deletedAt),
    eq(deals.ownerId, user.id),
    eq(pipelineStages.kind, "open"),
    visibleWhere(ctx, "deal"),
  );
  const totals = await ctx.db
    .select({
      currency: deals.currency,
      count: sql<number>`count(*)::int`,
      total: sql<string>`coalesce(sum(${deals.amount}), 0)::text`,
      weighted: sql<string>`coalesce(sum(${deals.amount} * coalesce(${deals.probability}, 0) / 100.0), 0)::text`,
    })
    .from(deals)
    .innerJoin(pipelineStages, eq(pipelineStages.id, deals.stageId))
    .where(mine)
    .groupBy(deals.currency)
    .orderBy(asc(deals.currency));
  const next = await ctx.db
    .select({
      id: deals.id,
      title: deals.title,
      amount: deals.amount,
      currency: deals.currency,
      probability: deals.probability,
      expectedCloseDate: deals.expectedCloseDate,
      stageId: pipelineStages.id,
      stageName: pipelineStages.name,
      organizationId: organizations.id,
      organizationName: organizations.name,
    })
    .from(deals)
    .innerJoin(pipelineStages, eq(pipelineStages.id, deals.stageId))
    .leftJoin(
      organizations,
      and(
        eq(organizations.id, deals.organizationId),
        isNull(organizations.deletedAt),
        readableBy({ principal: ctx.principal }, "organization", "organizations"),
      ),
    )
    .where(mine)
    .orderBy(sql`${deals.expectedCloseDate} asc nulls last`, asc(deals.createdAt), asc(deals.id))
    .limit(NEXT_DEALS);
  return {
    count: totals.reduce((sum, row) => sum + toNumber(row.count), 0),
    totals: totals.map((row) => ({
      currency: row.currency,
      total: Math.round(toNumber(row.total) * 100) / 100,
      weighted: Math.round(toNumber(row.weighted) * 100) / 100,
    })),
    next: next.map((row): DashboardDeal => ({
      id: row.id,
      title: row.title,
      amount: row.amount === null ? null : Number(row.amount),
      currency: row.currency,
      probability: row.probability,
      expectedCloseDate: row.expectedCloseDate,
      stage: { id: row.stageId, name: row.stageName },
      organization:
        row.organizationId && row.organizationName !== null
          ? { id: row.organizationId, label: row.organizationName }
          : null,
    })),
  };
}

async function pipelineSummary(ctx: ServiceContext): Promise<Dashboard["pipeline"]> {
  const [pipeline] = await ctx.db
    .select({ id: pipelines.id, name: pipelines.name })
    .from(pipelines)
    .where(eq(pipelines.isActive, true))
    .orderBy(asc(pipelines.displayOrder), asc(pipelines.name), asc(pipelines.id))
    .limit(1);
  if (!pipeline) return null;
  const stages = await ctx.db
    .select({
      id: pipelineStages.id,
      name: pipelineStages.name,
      kind: pipelineStages.kind,
      color: pipelineStages.color,
    })
    .from(pipelineStages)
    .where(eq(pipelineStages.pipelineId, pipeline.id))
    .orderBy(asc(pipelineStages.displayOrder), asc(pipelineStages.createdAt), asc(pipelineStages.id));
  const sums = await ctx.db
    .select({
      stageId: deals.stageId,
      currency: deals.currency,
      count: sql<number>`count(*)::int`,
      total: sql<string>`coalesce(sum(${deals.amount}), 0)::text`,
    })
    .from(deals)
    .where(and(eq(deals.pipelineId, pipeline.id), visibleWhere(ctx, "deal")))
    .groupBy(deals.stageId, deals.currency)
    .orderBy(asc(deals.currency));
  return {
    ...pipeline,
    stages: stages.map((stage): DashboardStage => {
      const rows = sums.filter((row) => row.stageId === stage.id);
      return {
        ...stage,
        count: rows.reduce((sum, row) => sum + toNumber(row.count), 0),
        totals: rows.map((row) => ({
          currency: row.currency,
          total: Math.round(toNumber(row.total) * 100) / 100,
        })),
      };
    }),
  };
}

/** Active contacts with the person's email address: how they take part in meetings. */
async function ownContactIds(ctx: ServiceContext, user: UserPrincipal): Promise<string[]> {
  const email = user.email.trim().toLowerCase();
  const rows = await ctx.db
    .select({ id: contacts.id })
    .from(contacts)
    .where(
      and(
        isNull(contacts.deletedAt),
        or(eq(contacts.email, email), sql`${contacts.additionalEmails} @> array[${email}]::text[]`),
      ),
    )
    .limit(20);
  return rows.map((row) => row.id);
}

async function upcomingMeetings(
  ctx: ServiceContext,
  user: UserPrincipal,
  now: Date,
): Promise<DashboardMeeting[]> {
  const contactIds = await ownContactIds(ctx, user);
  const attends =
    contactIds.length > 0
      ? sql`exists (select 1 from ${meetingParticipants} where ${meetingParticipants.meetingId} = ${meetings.id} and ${inArray(meetingParticipants.contactId, contactIds)})`
      : sql`false`;
  const rows = await ctx.db
    .select({
      id: meetings.id,
      title: meetings.title,
      startAt: meetings.startAt,
      endAt: meetings.endAt,
      location: meetings.location,
      ownerId: meetings.ownerId,
    })
    .from(meetings)
    .where(
      and(
        visibleWhere(ctx, "meeting"),
        ne(meetings.status, "cancelled"),
        gte(meetings.startAt, now),
        or(eq(meetings.ownerId, user.id), attends),
      ),
    )
    .orderBy(asc(meetings.startAt), asc(meetings.id))
    .limit(UPCOMING);
  return rows.map((row) => ({
    id: row.id,
    title: row.title,
    startAt: row.startAt!.toISOString(),
    endAt: row.endAt ? row.endAt.toISOString() : null,
    location: row.location,
    isOwner: row.ownerId === user.id,
  }));
}

async function upcomingEvents(ctx: ServiceContext, now: Date): Promise<DashboardEvent[]> {
  const rows = await ctx.db
    .select({
      id: events.id,
      title: events.title,
      startAt: events.startAt,
      timeZone: events.timeZone,
      capacity: events.capacity,
    })
    .from(events)
    .where(
      and(
        visibleWhere(ctx, "event"),
        eq(events.status, "published"),
        or(gte(events.startAt, now), gte(events.endAt, now)),
      ),
    )
    .orderBy(asc(events.startAt), asc(events.id))
    .limit(UPCOMING);
  if (rows.length === 0) return [];
  const registrations = await ctx.db
    .select({
      eventId: eventRegistrations.eventId,
      registered: sql<number>`count(*) filter (where ${eventRegistrations.status} in ('registered', 'attended'))::int`,
      waitlisted: sql<number>`count(*) filter (where ${eventRegistrations.status} = 'waitlisted')::int`,
    })
    .from(eventRegistrations)
    .where(
      inArray(
        eventRegistrations.eventId,
        rows.map((row) => row.id),
      ),
    )
    .groupBy(eventRegistrations.eventId);
  const byEvent = new Map(registrations.map((row) => [row.eventId, row]));
  return rows.map((row) => ({
    id: row.id,
    title: row.title,
    startAt: row.startAt.toISOString(),
    timeZone: row.timeZone,
    capacity: row.capacity,
    registered: toNumber(byEvent.get(row.id)?.registered),
    waitlisted: toNumber(byEvent.get(row.id)?.waitlisted),
  }));
}

/** The name or title of each record type, for labels. */
const LABELS: Record<RecordType, SQL> = {
  contact: sql`${contactNameSql}`,
  organization: sql`${organizations.name}`,
  deal: sql`${deals.title}`,
  event: sql`${events.title}`,
  meeting: sql`${meetings.title}`,
};

function actorKind(kind: string): ActorKind {
  return (ACTOR_KINDS as readonly string[]).includes(kind) ? (kind as ActorKind) : "unknown";
}

async function recentActivity(ctx: ServiceContext): Promise<DashboardActivity[]> {
  const readable = RECORD_TYPES.map((type) => {
    const table = SHAREABLE_TABLES[type];
    return sql`(${activities.entityType} = ${type} and exists (select 1 from ${table} where ${table.id} = ${activities.entityId} and ${visibleWhere(ctx, type)}))`;
  });
  const label = sql.join(
    RECORD_TYPES.map((type) => {
      const table = SHAREABLE_TABLES[type];
      return sql`when ${type} then (select ${LABELS[type]} from ${table} where ${table.id} = ${activities.entityId})`;
    }),
    sql` `,
  );
  const rows = await ctx.db
    .select({
      id: activities.id,
      type: activities.type,
      title: activities.title,
      occurredAt: activities.occurredAt,
      entityType: activities.entityType,
      entityId: activities.entityId,
      actorKind: activities.actorKind,
      actorId: activities.actorId,
      actorLabel: activities.actorLabel,
      label: sql<string | null>`case ${activities.entityType} ${label} end`,
    })
    .from(activities)
    .where(and(isNull(activities.deletedAt), or(...readable), relatedActivityVisible(ctx)))
    .orderBy(desc(activities.occurredAt), desc(activities.id))
    .limit(ACTIVITY);
  return rows.map((row) => ({
    id: row.id,
    type: row.type,
    title: row.title,
    occurredAt: row.occurredAt.toISOString(),
    actor: { kind: actorKind(row.actorKind), id: row.actorId, label: row.actorLabel },
    record: { type: row.entityType as RecordType, id: row.entityId, label: row.label ?? "" },
  }));
}

async function myRecords(ctx: ServiceContext, user: UserPrincipal): Promise<DashboardRecord[]> {
  const parts = RECORD_TYPES.map((type) => {
    const table = SHAREABLE_TABLES[type];
    return sql`(select ${type}::text as type, ${table.id} as id, ${LABELS[type]} as label, ${table.updatedAt} as updated_at
      from ${table} where ${table.ownerId} = ${user.id} and ${table.deletedAt} is null
      order by ${table.updatedAt} desc limit ${MY_RECORDS})`;
  });
  const result = await ctx.db.execute<{
    type: RecordType;
    id: string;
    label: string | null;
    updated_at: Date | string;
  }>(sql`${sql.join(parts, sql` union all `)} order by updated_at desc, id limit ${MY_RECORDS}`);
  return result.rows.map((row) => ({
    type: row.type,
    id: row.id,
    label: row.label ?? "",
    updatedAt: new Date(row.updated_at).toISOString(),
  }));
}

/** `GET /dashboard`. */
export async function dashboard(ctx: ServiceContext, now = new Date()): Promise<Dashboard> {
  const user = requireUser(ctx);
  const [countsResult, deals_, pipeline, meetings_, events_, activity, records] = await Promise.all([
    counts(ctx),
    myDeals(ctx, user),
    pipelineSummary(ctx),
    upcomingMeetings(ctx, user, now),
    upcomingEvents(ctx, now),
    recentActivity(ctx),
    myRecords(ctx, user),
  ]);
  return {
    counts: countsResult,
    myDeals: deals_,
    pipeline,
    upcomingMeetings: meetings_,
    upcomingEvents: events_,
    recentActivity: activity,
    myRecords: records,
  };
}
