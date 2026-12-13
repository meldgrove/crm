import { roleAtLeast } from "@crm/shared/roles";
import { and, asc, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import type { AppointmentDetail, AppointmentList } from "@crm/shared/api/appointments";
import { filterAccessible } from "../../access/records";
import { requireUser, type ServiceContext } from "../../core/context";
import { appointmentArchive as archive, appointmentRecords as records } from "../../db/schema";
import { forbidden, notFound } from "../../http/errors";

// These snapshots are not live shareable records. Never use a contact's current
// audience, the ability to manage staff or possession of an API key to read one.
function readable(ctx: ServiceContext) {
  const user = requireUser(ctx);
  if (user.via || !user.sessionId) throw forbidden();
  return and(
    isNull(archive.deletedAt),
    sql`${archive.readerIds} @> array[${user.id}::uuid]`,
    // Current rights come from the authenticated policy. In directory
    // mode a local administrator or a stored team membership is inactive.
    sql`(${roleAtLeast(user.role, "admin")}::boolean OR ${archive.organizationWide}
    OR ${user.id}::uuid = ANY(${archive.directIds})
    OR ${archive.teamIds} && ARRAY[${sql.join(
      user.teamIds.map((id) => sql`${id}::uuid`),
      sql`,`,
    )}]::uuid[])`,
  );
}
const summary = {
  id: archive.id,
  startAt: archive.startAt,
  endAt: archive.endAt,
  title: sql<string>`${archive.original}->>'title'`,
};
const dates = (row: { startAt: Date | null; endAt: Date | null }) => ({
  startAt: row.startAt?.toISOString() ?? null,
  endAt: row.endAt?.toISOString() ?? null,
});

export async function listArchive(ctx: ServiceContext, after?: string): Promise<AppointmentList> {
  const page = await ctx.db
    .select(summary)
    .from(archive)
    .where(and(readable(ctx), after ? gt(archive.id, after) : undefined))
    .orderBy(asc(archive.id))
    .limit(31);
  return {
    items: page.slice(0, 30).map((row) => ({ ...row, ...dates(row) })),
    next: page.length > 30 ? page[29]!.id : null,
  };
}

export async function readArchive(ctx: ServiceContext, id: string): Promise<AppointmentDetail> {
  const [row] = await ctx.db
    .select({ ...summary, original: archive.original })
    .from(archive)
    .where(and(eq(archive.id, id), readable(ctx)));
  if (!row) throw notFound();
  // Only activities that were directly on this appointment. A copied timeline
  // entry and an invitation email must never be treated as someone's note.
  const entries = await ctx.db
    .select({
      title: sql<string | null>`${records.original}->>'title'`,
      body: sql<string | null>`${records.original}->>'body'`,
      occurredAt: sql<string>`${records.original}->>'occurred_at'`,
    })
    .from(records)
    .where(
      and(
        eq(records.appointmentId, id),
        eq(records.kind, "activity"),
        sql`${records.original}->>'entity_type'='meeting' AND ${records.original}->>'entity_id'=${id}
    AND ${records.original}->>'type' in ('note','call') AND ${records.original}->>'deleted_at' IS NULL
    AND ${records.original}->>'related_type' IS NULL`,
      ),
    )
    .orderBy(sql`${records.original}->>'occurred_at' desc`);
  const related = await ctx.db
    .select({ kind: records.kind, original: records.original })
    .from(records)
    .where(and(eq(records.appointmentId, id), inArray(records.kind, ["participant", "organization"])));
  const { notes, description, location, status, deal_id } = row.original;
  const links: AppointmentDetail["links"] = [];
  for (const type of ["contact", "organization", "deal"] as const) {
    const ids =
      type === "deal"
        ? deal_id
          ? [deal_id]
          : []
        : related.flatMap((link) => {
            const value = link.original[type + "_id"];
            return typeof value === "string" && link.original.meeting_id === id ? [value] : [];
          });
    for (const allowed of await filterAccessible(ctx, type, ids)) links.push({ type, id: allowed });
  }
  return { id, title: row.title, ...dates(row), notes, description, location, status, entries, links };
}
