import { roleAtLeast } from "@crm/shared/roles";
import { sql } from "drizzle-orm";
import { TIMELINE_PAGE_SIZE } from "@crm/shared/api/activities";
import type { ServiceContext } from "../../core/context";
import { visibleWhere } from "../../access/records";
import { param } from "../../records/sql";
import type { activities } from "../../db/schema";
import { currentOccurrence } from "./evidence";

type Row = typeof activities.$inferSelect & { position: string };
/**
 * Attendance is a projection for signed-in people on the contact itself.
 * Never copy source data into generic activities, exports, webhooks or search.
 * Filter each source before grouping so neither its title, date nor its link
 * can be revealed by pairing it with a less restricted occurrence.
 */
export async function attendanceRows(
  ctx: ServiceContext,
  contactId: string,
  cursor: { at: string; id: string } | null,
): Promise<Row[]> {
  const user = ctx.principal;
  if (user.kind !== "user") return [];
  const result = await ctx.db.execute<{
    id: string;
    title: string;
    occurred_at: string;
    position: string;
    links: unknown;
  }>(sql`
    with permitted as (
      select distinct on (o.id) o.id, coalesce(o.event_occurrence_id,o.id) as occurrence,
        o.title, o.occurred_at, o.source_url, s.provider, e.id as evidence_id
      from attendance_evidence e
      join attendance_occurrences o on e.occurrence_id=o.id
      join attendance_sources s on s.id=o.source_id
      join contacts on contacts.id=e.contact_id
      where e.contact_id=${contactId} and ${visibleWhere(ctx, "contact")}
        and e.state='linked' and o.title is not null and ${currentOccurrence}
        and ((o.audience='admins' and ${roleAtLeast(user.role, "admin")}) or
          (o.audience='team' and o.team_id=any(${param.uuidArray(user.teamIds)}) and exists(
            select 1 from teams t where t.id=o.team_id and t.archived_at is null)))
      order by o.id,e.id
    ), grouped as (
      select (array_agg(evidence_id order by provider))[1] as id,
        (array_agg(title order by provider))[1] as title,
        (array_agg(occurred_at order by provider))[1] as occurred_at,
        json_agg(json_build_object('provider',provider,'url',source_url) order by provider) as links
      from permitted group by occurrence
    )
    select *,to_char(occurred_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as position
    from grouped ${cursor ? sql`where (occurred_at,id)<(${cursor.at}::timestamptz,${cursor.id}::uuid)` : sql``}
    order by occurred_at desc,id desc limit ${TIMELINE_PAGE_SIZE + 1}`);
  return result.rows.map((row) => ({
    id: row.id,
    position: row.position,
    entityType: "contact",
    entityId: contactId,
    type: "attendance",
    title: row.title,
    body: null,
    occurredAt: new Date(row.occurred_at),
    metadata: { sources: row.links },
    relatedType: null,
    relatedId: null,
    actorKind: "system",
    actorId: null,
    actorLabel: null,
    createdAt: new Date(row.occurred_at),
    updatedAt: new Date(row.occurred_at),
    deletedAt: null,
  }));
}
