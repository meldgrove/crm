import { z } from "zod";
import { RECORD_TYPES } from "../entities";

export const AUDIT_CATEGORIES = ["record", "security"] as const;
export type AuditCategory = (typeof AUDIT_CATEGORIES)[number];

/** An ISO date (`2026-05-01`, start of that UTC day) or an ISO date-time with offset. */
const instant = z
  .string()
  .max(40)
  .refine((value) => !Number.isNaN(new Date(value).getTime()), "Use an ISO date or date-time");

export const auditQuerySchema = z.object({
  category: z.enum(AUDIT_CATEGORIES).optional(),
  action: z.string().trim().max(100).optional(),
  entityType: z.string().trim().max(50).optional(),
  entityId: z.uuid().optional(),
  /** The acting user or API key id. */
  actorId: z.string().trim().max(100).optional(),
  /** The user a security event is about. */
  subjectUserId: z.uuid().optional(),
  /** Inclusive lower bound of the time. */
  from: instant.optional(),
  /** Exclusive upper bound of the time. */
  to: instant.optional(),
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
});
export type AuditQuery = z.infer<typeof auditQuerySchema>;

export const auditActorSchema = z.object({
  kind: z.string(),
  id: z.string().nullable(),
  /** Current name for people and API keys that still exist, else the name at the time. */
  label: z.string().nullable(),
});

export const auditEntrySchema = z
  .object({
    id: z.uuid(),
    category: z.string(),
    action: z.string(),
    entityType: z.string(),
    entityId: z.string().nullable(),
    changes: z.record(z.string(), z.unknown()),
    actor: auditActorSchema,
    subjectUser: z.object({ id: z.uuid(), name: z.string().nullable() }).nullable(),
    ipAddress: z.string().nullable(),
    userAgent: z.string().nullable(),
    createdAt: z.string(),
  })
  .meta({ id: "AuditEntry" });
export type AuditEntry = z.infer<typeof auditEntrySchema>;

export const auditListSchema = z.object({
  items: z.array(auditEntrySchema),
  total: z.number().int(),
  page: z.number().int(),
  pageSize: z.number().int(),
});
export type AuditList = z.infer<typeof auditListSchema>;

/* ------------------------------------------------------------------ */
/* Record history                                                      */
/* ------------------------------------------------------------------ */

export const historyParamSchema = z.object({
  entityType: z.enum(RECORD_TYPES),
  id: z.uuid(),
});

export const historyQuerySchema = z.object({
  /** `nextCursor` of the previous page. */
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});

/**
 * A value in the history, typed so the web app formats dates and numbers
 * with the person's preferences. Long text is shortened (`truncated`).
 */
export const historyValueSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("empty") }),
  z.object({ kind: z.literal("text"), text: z.string(), truncated: z.boolean() }),
  z.object({ kind: z.literal("number"), value: z.number() }),
  z.object({ kind: z.literal("currency"), value: z.number(), currency: z.string() }),
  z.object({ kind: z.literal("boolean"), value: z.boolean() }),
  z.object({ kind: z.literal("date"), value: z.string() }),
  z.object({ kind: z.literal("datetime"), value: z.string() }),
  z.object({ kind: z.literal("list"), items: z.array(z.string()), more: z.number().int() }),
  /** A referenced record or person; `label` is null when it no longer exists or is not readable. */
  z.object({
    kind: z.literal("ref"),
    entityType: z.string(),
    id: z.string(),
    label: z.string().nullable(),
  }),
  /** The value is withheld (e.g. a field whose definition was removed). */
  z.object({ kind: z.literal("hidden") }),
]);
export type HistoryValue = z.infer<typeof historyValueSchema>;

export const historyChangeSchema = z.object({
  /** `firstName`, `custom.<key>`, … */
  field: z.string(),
  label: z.string(),
  /** A custom field that is archived or whose definition was removed. */
  fieldState: z.enum(["active", "archived", "removed"]),
  before: historyValueSchema,
  after: historyValueSchema,
});
export type HistoryChange = z.infer<typeof historyChangeSchema>;

export const historyEntrySchema = z.object({
  id: z.uuid(),
  /** `create`, `update`, `delete`, `restore`, … */
  action: z.string(),
  createdAt: z.string(),
  actor: auditActorSchema,
  changes: z.array(historyChangeSchema),
});
export type HistoryEntry = z.infer<typeof historyEntrySchema>;

export const historyPageSchema = z
  .object({ entries: z.array(historyEntrySchema), nextCursor: z.string().nullable() })
  .meta({ id: "RecordHistory" });
export type HistoryPage = z.infer<typeof historyPageSchema>;
