import { and, count, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import {
  NOTIFICATION_PAGE_SIZE,
  type MarkRead,
  type MarkReadResult,
  type Notification,
  type NotificationList,
  type NotificationListQuery,
} from "@crm/shared/api/notifications";
import type { DbOrTx } from "../../db/client";
import { notifications } from "../../db/schema";
import { requireUser, type ServiceContext } from "../../core/context";
import { fieldError } from "../../http/errors";

type NotificationRow = typeof notifications.$inferSelect;

const POSITION_AT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function encodeCursor(at: string, id: string): string {
  return Buffer.from(`${at}|${id}`, "utf8").toString("base64url");
}

function decodeCursor(cursor: string): { at: string; id: string } {
  const [at = "", id = ""] = Buffer.from(cursor, "base64url").toString("utf8").split("|");
  if (!POSITION_AT.test(at) || !UUID.test(id)) throw fieldError("cursor", "Invalid cursor");
  return { at, id };
}

function toNotification(row: NotificationRow): Notification {
  return {
    id: row.id,
    type: row.type,
    title: row.title,
    body: row.body,
    entity: row.entityType && row.entityId ? { type: row.entityType, id: row.entityId } : null,
    readAt: row.readAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

async function countUnread(db: DbOrTx, userId: string): Promise<number> {
  const [row] = await db
    .select({ value: count() })
    .from(notifications)
    .where(and(eq(notifications.userId, userId), isNull(notifications.readAt)));
  return row?.value ?? 0;
}

/** The signed-in person's notifications, newest first, with the unread count. */
export async function listNotifications(
  ctx: ServiceContext,
  query: NotificationListQuery,
): Promise<NotificationList> {
  const user = requireUser(ctx);
  const limit = query.limit ?? NOTIFICATION_PAGE_SIZE;
  const position = query.cursor ? decodeCursor(query.cursor) : null;
  const rows = await ctx.db
    .select({
      row: notifications,
      position: sql<string>`to_char(${notifications.createdAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
    })
    .from(notifications)
    .where(
      and(
        eq(notifications.userId, user.id),
        query.unread === "true" ? isNull(notifications.readAt) : undefined,
        position
          ? sql`(${notifications.createdAt}, ${notifications.id}) < (${position.at}::timestamptz, ${position.id}::uuid)`
          : undefined,
      ),
    )
    .orderBy(desc(notifications.createdAt), desc(notifications.id))
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return {
    items: page.map(({ row }) => toNotification(row)),
    nextCursor: rows.length > limit && last ? encodeCursor(last.position, last.row.id) : null,
    unreadCount: await countUnread(ctx.db, user.id),
  };
}

export async function unreadCount(ctx: ServiceContext): Promise<{ unreadCount: number }> {
  const user = requireUser(ctx);
  return { unreadCount: await countUnread(ctx.db, user.id) };
}

/** Marks some or all of the signed-in person's notifications as read. Others' ids are ignored. */
export async function markRead(ctx: ServiceContext, input: MarkRead): Promise<MarkReadResult> {
  const user = requireUser(ctx);
  const updated = await ctx.db
    .update(notifications)
    .set({ readAt: new Date() })
    .where(
      and(
        eq(notifications.userId, user.id),
        isNull(notifications.readAt),
        "ids" in input ? inArray(notifications.id, input.ids) : undefined,
      ),
    )
    .returning({ id: notifications.id });
  return { updated: updated.length, unreadCount: await countUnread(ctx.db, user.id) };
}
