import { moduleVisible } from "./modules";
import { roleAtLeast } from "@crm/shared/roles";
import { sql, type SQL } from "drizzle-orm";
import type { DbOrTx } from "../db/client";
import { activities, type ACTIVITY_TYPES } from "../db/schema";
import type { Actor } from "@crm/shared/attribution";
import { SHAREABLE_TYPES } from "@crm/shared/entities";
import { SHAREABLE_TABLES, visibleWhere } from "../access/records";
import type { ServiceContext } from "./context";

/**
 * Timeline entries. People add notes and calls (modules/activities); other
 * modules add the rest with `addActivity` inside their own transaction:
 *
 *   await addActivity(tx, {
 *     entityType: "contact", entityId: contactId, type: "call",
 *     title: "Follow-up",
 *     actor: actorOf(ctx.principal),
 *   });
 *
 * How the timeline shows an entry: an icon for its type, `title` (emails: the
 * subject), `body` as plain text, a link to `related` when the web app has a
 * page for it (contact, organization, deal, form, mailing,
 * segment, email), and string, number and boolean `metadata` values as small
 * "key: value" details (keys ending in `Id` and nested values are not shown;
 * `metadata.formId`, `mailingId`, `dealId` also serve
 * as links when `related` points elsewhere).
 *
 * Visibility: an entry shows to whoever can read its record. When `related`
 * names a shareable record (form, mailing, segment, …), the
 * entry additionally requires read access to that record, so copying a
 * form's content onto a contact does not widen who can see it.
 */
export type NewActivity = {
  entityType: string;
  entityId: string;
  type: (typeof ACTIVITY_TYPES)[number];
  title?: string | null;
  body?: string | null;
  occurredAt?: Date;
  metadata?: Record<string, unknown>;
  related?: { type: string; id: string };
  actor: Actor;
};

/** Adds a timeline entry in the caller's transaction. Returns its id. */
export async function addActivity(db: DbOrTx, activity: NewActivity): Promise<string> {
  const [row] = await db
    .insert(activities)
    .values({
      entityType: activity.entityType,
      entityId: activity.entityId,
      type: activity.type,
      title: activity.title ?? null,
      body: activity.body ?? null,
      occurredAt: activity.occurredAt ?? new Date(),
      metadata: activity.metadata ?? {},
      relatedType: activity.related?.type ?? null,
      relatedId: activity.related?.id ?? null,
      actorKind: activity.actor.kind,
      actorId: activity.actor.id,
      actorLabel: activity.actor.label,
    })
    .returning({ id: activities.id });
  return row!.id;
}

/**
 * SQL condition on `activities`: the principal may see the entry's related
 * record (always true without one, or when it is not a shareable type).
 * Combine it with access to the entry's own record.
 */
export function relatedActivityVisible(ctx: ServiceContext): SQL | undefined {
  if (ctx.principal.kind === "system" || roleAtLeast(ctx.principal.role, "admin")) {
    return sql`(${activities.relatedType} is distinct from 'deal' or ${moduleVisible("deals")})
    and (${activities.relatedType} is distinct from 'mailing' or ${moduleVisible("mailings")})`;
  }
  const types = sql.join(
    SHAREABLE_TYPES.map((type) => sql`${type}`),
    sql`, `,
  );
  const visible = SHAREABLE_TYPES.map((type) => {
    const table = SHAREABLE_TABLES[type];
    return sql`(${activities.relatedType} = ${type} and exists (select 1 from ${table} where ${table.id} = ${activities.relatedId} and ${visibleWhere(ctx, type, "read")}))`;
  });
  return sql`(${activities.relatedType} is null or ${activities.relatedId} is null or ${activities.relatedType} not in (${types}) or ${sql.join(visible, sql` or `)})`;
}
