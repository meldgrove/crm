import { and, eq, gt, isNull, sql } from "drizzle-orm";
import type { DbOrTx } from "../../db/client";
import { notifications, users } from "../../db/schema";
import type { ServiceContext } from "../../core/context";

export type NotifyInput = {
  userId: string;
  /** e.g. `owner_assigned`; the web app describes known types in the person's language. */
  type: string;
  /** Usually the name of the record. */
  title: string;
  body?: string | null;
  /** The record or object the notification links to. */
  entity?: { type: string; id: string } | null;
};

/**
 * Adds an in-app notification for one person, in the caller's transaction.
 * Skips deactivated (or unknown) people and duplicates: the same person, type
 * and entity within a minute. Returns the new id, or null when skipped.
 */
export async function notify(db: DbOrTx, input: NotifyInput): Promise<string | null> {
  const entityType = input.entity?.type ?? null;
  const entityId = input.entity?.id ?? null;
  // Serializes concurrent notifications of the same kind, so the duplicate check holds.
  await db.execute(
    sql`select pg_advisory_xact_lock(hashtext(${`notify:${input.userId}:${input.type}:${entityType ?? ""}:${entityId ?? ""}`}))`,
  );
  const [user] = await db
    .select({ isActive: users.isActive })
    .from(users)
    .where(eq(users.id, input.userId))
    .limit(1);
  if (!user?.isActive) return null;
  const [recent] = await db
    .select({ id: notifications.id })
    .from(notifications)
    .where(
      and(
        eq(notifications.userId, input.userId),
        eq(notifications.type, input.type),
        entityType === null ? isNull(notifications.entityType) : eq(notifications.entityType, entityType),
        entityId === null ? isNull(notifications.entityId) : eq(notifications.entityId, entityId),
        gt(notifications.createdAt, sql`now() - interval '1 minute'`),
      ),
    )
    .limit(1);
  if (recent) return null;
  const [row] = await db
    .insert(notifications)
    .values({
      userId: input.userId,
      type: input.type.slice(0, 100),
      title: input.title.slice(0, 500),
      body: input.body ? input.body.slice(0, 2000) : null,
      entityType,
      entityId,
    })
    .returning({ id: notifications.id });
  return row!.id;
}

/**
 * Tells the new owner of a record that it was assigned to them. Call it from
 * a record service after changing `owner_id`, in the same transaction. Does
 * nothing when the owner did not change, was removed, or the person acting
 * assigned the record to themselves.
 */
export async function notifyOwnerChange(
  db: DbOrTx,
  ctx: ServiceContext,
  change: {
    entityType: string;
    entityId: string;
    /** The record's name, e.g. the contact's name or the deal's title. */
    title: string;
    previousOwnerId: string | null | undefined;
    newOwnerId: string | null | undefined;
  },
): Promise<string | null> {
  const { newOwnerId } = change;
  if (!newOwnerId || newOwnerId === change.previousOwnerId) return null;
  if (ctx.principal.kind === "user" && ctx.principal.id === newOwnerId) return null;
  return notify(db, {
    userId: newOwnerId,
    type: "owner_assigned",
    title: change.title,
    entity: { type: change.entityType, id: change.entityId },
  });
}
