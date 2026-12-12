import { and, eq, sql } from "drizzle-orm";
import type { ChangeDue, FollowUpRecord, MyFollowUps, SaveFollowUp } from "@crm/shared/api/follow-ups";
import { RECORD_TYPES, type RecordType } from "@crm/shared/entities";
import { requireAccess, SHAREABLE_TABLES, visibleWhere } from "../../access/records";
import { audit } from "../../core/audit";
import { requireScope, requireUser, type ServiceContext } from "../../core/context";
import { deals, followUps, organizations } from "../../db/schema";
import { conflict, notFound } from "../../http/errors";
import { recordType } from "../../records/registry";
import { contactNameSql } from "../../records/types/contact";
import { getMe } from "../me/service";

const atRecord = ({ entityType, entityId }: FollowUpRecord) =>
  and(eq(followUps.entityType, entityType), eq(followUps.entityId, entityId));

export async function readFollowUp(ctx: ServiceContext, record: FollowUpRecord) {
  requireScope(ctx, recordType(record.entityType).scopes.read);
  await requireAccess(ctx, record.entityType, record.entityId, "read");
  const [followUp] = await ctx.db
    .select({
      revision: followUps.revision,
      action: followUps.action,
      dueDate: followUps.dueDate,
      remind: followUps.remind,
    })
    .from(followUps)
    .where(atRecord(record));
  return { followUp: followUp ?? null };
}

/** Serialize with ownership changes, deletes and other editors, including first creation. */
export async function saveFollowUp(
  ctx: ServiceContext,
  record: FollowUpRecord,
  input: SaveFollowUp | ChangeDue,
) {
  const { entityType, entityId } = record;
  const table = SHAREABLE_TABLES[entityType];
  requireScope(ctx, recordType(entityType).scopes.write);
  return ctx.db.transaction(async (tx) => {
    const [parent] = await tx
      .select({ owner: table.ownerId })
      .from(table)
      .where(and(eq(table.id, entityId), visibleWhere(ctx, entityType)))
      .for("update");
    if (!parent || ("dueDate" in input && parent.owner !== requireUser(ctx).id)) throw notFound();
    await requireAccess(ctx, entityType, entityId, "write", tx);
    const [current] = await tx.select().from(followUps).where(atRecord(record));
    if ((current?.revision ?? null) !== input.revision)
      throw conflict("The follow-up changed. Refresh and try again.");
    const value =
      "value" in input
        ? input.value
        : input.dueDate === null
          ? null
          : { action: current!.action, dueDate: input.dueDate, remind: current!.remind };
    if (value && !parent.owner) throw conflict("Choose a record owner first.");
    if (!value && !current) throw notFound();
    if (
      current &&
      value &&
      current.action === value.action &&
      current.dueDate === value.dueDate &&
      current.remind === value.remind
    )
      return;
    if (current) await tx.delete(followUps).where(eq(followUps.revision, current.revision));
    if (value) await tx.insert(followUps).values({ entityType, entityId, ...value });
    await audit(tx, ctx, {
      entityType,
      entityId,
      action: value ? "follow_up.set" : "follow_up.completed",
      changes: { dueDate: [current?.dueDate ?? null, value?.dueDate ?? null] },
    });
  });
}

const labels = {
  contact: sql<string>`coalesce(${contactNameSql}, '')`,
  organization: sql<string>`${organizations.name}`,
  deal: sql<string>`${deals.title}`,
};

export function linked(type: RecordType) {
  return and(eq(followUps.entityType, type), eq(followUps.entityId, SHAREABLE_TABLES[type].id));
}

export async function myFollowUps(ctx: ServiceContext): Promise<MyFollowUps> {
  const user = requireUser(ctx);
  const { preferences } = await getMe(ctx);
  const rows = await Promise.all(
    RECORD_TYPES.map((type) => {
      const table = SHAREABLE_TABLES[type];
      return ctx.db
        .select({
          entityType: followUps.entityType,
          entityId: followUps.entityId,
          revision: followUps.revision,
          action: followUps.action,
          dueDate: followUps.dueDate,
          label: labels[type],
        })
        .from(followUps)
        .innerJoin(table, linked(type))
        .where(and(eq(table.ownerId, user.id), visibleWhere(ctx, type)));
    }),
  );
  return {
    today: new Intl.DateTimeFormat("sv-SE", { timeZone: preferences.timeZone }).format(new Date()),
    canWrite: user.role !== "viewer",
    items: rows
      .flat()
      .sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.revision.localeCompare(b.revision)),
  };
}
