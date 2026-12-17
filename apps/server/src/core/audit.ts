import type { DbOrTx } from "../db/client";
import { auditLog } from "../db/schema";
import { actorOf, isOperator } from "../auth/principal";
import { auditIp } from "../http/client-ip";
import type { Actor } from "@crm/shared/attribution";
import type { AdminContext, RequestInfo } from "./context";

/**
 * Who an audit entry names. Besides the actors of records: the operator
 * command (the label is the command). Entries of 0.2.3 can also name
 * `environment`, for settings it copied from there (the label is the variables).
 */
export type AuditActor = Actor | { kind: "operator"; id: null; label: string };

export type AuditEntry = {
  action: string;
  entityType: string;
  entityId?: string | null;
  /** For updates: `{ field: [before, after] }`; for creates/deletes: a snapshot. */
  changes?: Record<string, unknown>;
  category?: "record" | "security";
  subjectUserId?: string | null;
};

/** Writes one audit entry in the caller's transaction. */
export async function audit(db: DbOrTx, ctx: AdminContext, entry: AuditEntry) {
  const { principal } = ctx;
  const actor: AuditActor = isOperator(principal)
    ? { kind: "operator", id: null, label: principal.command }
    : actorOf(principal);
  await auditBy(db, actor, entry, ctx.request);
}

/** `audit` for work without a principal (public pages, email logging), by the record's actor. */
export async function auditBy(db: DbOrTx, actor: AuditActor, entry: AuditEntry, request?: RequestInfo) {
  await db.insert(auditLog).values({
    category: entry.category ?? "record",
    action: entry.action,
    entityType: entry.entityType,
    entityId: entry.entityId ?? null,
    changes: entry.changes ?? {},
    actorKind: actor.kind,
    actorId: actor.id,
    actorLabel: actor.label,
    subjectUserId: entry.subjectUserId ?? null,
    ipAddress: auditIp(request?.ip),
    userAgent: request?.userAgent?.slice(0, 500) ?? null,
  });
}

function same(a: unknown, b: unknown): boolean {
  if (a instanceof Date || b instanceof Date) {
    return a instanceof Date && b instanceof Date ? a.getTime() === b.getTime() : false;
  }
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

/**
 * `{ field: [before, after] }` for every key of `after` whose value changed.
 * Custom fields are compared per key and reported as `custom.<key>`.
 */
export function diff(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): Record<string, [unknown, unknown]> {
  const changes: Record<string, [unknown, unknown]> = {};
  for (const [key, value] of Object.entries(after)) {
    if (key === "customFields" && value && typeof value === "object") {
      const previous = (before.customFields ?? {}) as Record<string, unknown>;
      for (const [field, fieldValue] of Object.entries(value as Record<string, unknown>)) {
        if (!same(previous[field], fieldValue))
          changes[`custom.${field}`] = [previous[field] ?? null, fieldValue ?? null];
      }
      continue;
    }
    if (!same(before[key], value)) changes[key] = [before[key] ?? null, value ?? null];
  }
  return changes;
}
