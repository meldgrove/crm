import { z } from "zod";

/**
 * Notification types the web app knows how to describe. Modules may add
 * others; unknown types show their title and body as they are.
 */
export const NOTIFICATION_TYPES = [
  "owner_assigned",
  "follow_up_due",
  "form_submission",
  "mailing_sent",
  "mailing_failed",
  "operations_worker",
  "operations_backup",
  "operations_email",
  "operations_mailing",
  "operations_webhook",
] as const;
export type KnownNotificationType = (typeof NOTIFICATION_TYPES)[number];

/** Notifications per page. */
export const NOTIFICATION_PAGE_SIZE = 20;

export const notificationSchema = z
  .object({
    id: z.uuid(),
    /** e.g. `owner_assigned`. */
    type: z.string(),
    title: z.string(),
    body: z.string().nullable(),
    /** The record or object the notification is about. */
    entity: z.object({ type: z.string(), id: z.uuid() }).nullable(),
    readAt: z.iso.datetime().nullable(),
    createdAt: z.iso.datetime(),
  })
  .meta({ id: "Notification" });
export type Notification = z.infer<typeof notificationSchema>;

/** Query of `GET /notifications`. */
export const notificationListQuerySchema = z.object({
  /** `true`: unread only. */
  unread: z.enum(["true", "false"]).optional(),
  /** `nextCursor` of the previous page. */
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});
export type NotificationListQuery = z.infer<typeof notificationListQuerySchema>;

export const notificationListSchema = z
  .object({
    items: z.array(notificationSchema),
    nextCursor: z.string().nullable(),
    unreadCount: z.number().int(),
  })
  .meta({ id: "NotificationList" });
export type NotificationList = z.infer<typeof notificationListSchema>;

export const unreadCountSchema = z.object({ unreadCount: z.number().int() }).meta({ id: "UnreadCount" });
export type UnreadCount = z.infer<typeof unreadCountSchema>;

/** Body of `POST /notifications/read`: some of mine, or all of them. */
export const markReadSchema = z
  .union([z.object({ ids: z.array(z.uuid()).min(1).max(200) }), z.object({ all: z.literal(true) })])
  .meta({ id: "MarkNotificationsRead" });
export type MarkRead = z.infer<typeof markReadSchema>;

export const markReadResultSchema = z.object({ updated: z.number().int(), unreadCount: z.number().int() });
export type MarkReadResult = z.infer<typeof markReadResultSchema>;
