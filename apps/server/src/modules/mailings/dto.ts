import { and, eq, inArray, sql } from "drizzle-orm";
import type { Mailing, MailingCounts, MailingSummary } from "@crm/shared/api/mailings";
import type { DbOrTx } from "../../db/client";
import {
  emailAccounts,
  emailTemplates,
  events,
  mailingRecipients,
  type mailings,
  objectGrants,
  segments,
  teams,
  users,
} from "../../db/schema";
import type { ServiceContext } from "../../core/context";
import { visibleWhere } from "../../access/records";
import { levelFor, type Grant } from "../../access/rule";

/** The public representation of mailings (REST responses and the `mailing.sent` webhook). */
export type MailingRow = typeof mailings.$inferSelect;

type StatusCounts = Omit<MailingCounts, "recipients" | "opened" | "clicked">;

const ZERO: StatusCounts = {
  pending: 0,
  sending: 0,
  sent: 0,
  failed: 0,
  suppressed: 0,
  bounced: 0,
  unknown: 0,
  cancelled: 0,
};

/** Recipients by status, per mailing. */
export async function statusCounts(db: DbOrTx, ids: string[]): Promise<Map<string, StatusCounts>> {
  const result = new Map<string, StatusCounts>();
  if (ids.length === 0) return result;
  const rows = await db
    .select({
      mailingId: mailingRecipients.mailingId,
      status: mailingRecipients.status,
      count: sql<number>`count(*)::int`,
    })
    .from(mailingRecipients)
    .where(inArray(mailingRecipients.mailingId, ids))
    .groupBy(mailingRecipients.mailingId, mailingRecipients.status);
  for (const row of rows) {
    const counts = result.get(row.mailingId) ?? { ...ZERO };
    counts[row.status] = Number(row.count);
    result.set(row.mailingId, counts);
  }
  return result;
}

async function grantsFor(db: DbOrTx, ids: string[]): Promise<Map<string, Grant[]>> {
  const result = new Map<string, Grant[]>();
  if (ids.length === 0) return result;
  const rows = await db
    .select({
      entityId: objectGrants.entityId,
      principalType: objectGrants.principalType,
      principalId: objectGrants.principalId,
      level: objectGrants.level,
    })
    .from(objectGrants)
    .where(and(eq(objectGrants.entityType, "mailing"), inArray(objectGrants.entityId, ids)));
  for (const row of rows) result.set(row.entityId, [...(result.get(row.entityId) ?? []), row]);
  return result;
}

const ids = (values: (string | null | undefined)[]) => [
  ...new Set(values.filter((value): value is string => typeof value === "string")),
];

async function names<T extends { id: string; label: string }>(
  rows: () => Promise<T[]>,
  wanted: string[],
): Promise<Map<string, string>> {
  if (wanted.length === 0) return new Map();
  return new Map((await rows()).map((row) => [row.id, row.label]));
}

export async function toMailingDtos(
  ctx: ServiceContext,
  rows: MailingRow[],
  options: { body: true },
  db?: DbOrTx,
): Promise<Mailing[]>;
export async function toMailingDtos(
  ctx: ServiceContext,
  rows: MailingRow[],
  options?: { body?: false },
  db?: DbOrTx,
): Promise<MailingSummary[]>;
/** Builds the API representation; names of segments, events and templates only when readable. */
export async function toMailingDtos(
  ctx: ServiceContext,
  rows: MailingRow[],
  options: { body?: boolean } = {},
  db: DbOrTx = ctx.db,
): Promise<(MailingSummary | Mailing)[]> {
  const mailingIds = rows.map((row) => row.id);
  const ownerIds = ids(rows.map((row) => row.ownerId));
  const teamIds = ids(rows.map((row) => row.teamId));
  const templateIds = ids(rows.map((row) => row.templateId));
  const accountIds = ids(rows.map((row) => row.accountId));
  const segmentIds = ids(
    rows.map((row) => (row.audience?.kind === "segment" ? row.audience.segmentId : null)),
  );
  const eventIds = ids(
    rows.flatMap((row) => [row.eventId, row.audience?.kind === "event" ? row.audience.eventId : null]),
  );
  // One after another: `db` may be a transaction, which runs one query at a time.
  const counts = await statusCounts(db, mailingIds);
  const grants = await grantsFor(db, mailingIds);
  const owners = await names(
    () => db.select({ id: users.id, label: users.name }).from(users).where(inArray(users.id, ownerIds)),
    ownerIds,
  );
  const teamNames = await names(
    () => db.select({ id: teams.id, label: teams.name }).from(teams).where(inArray(teams.id, teamIds)),
    teamIds,
  );
  const templateNames = await names(
    () =>
      db
        .select({ id: emailTemplates.id, label: emailTemplates.name })
        .from(emailTemplates)
        .where(and(inArray(emailTemplates.id, templateIds), visibleWhere(ctx, "email_template", "read"))),
    templateIds,
  );
  const accountNames = await names(
    () =>
      db
        .select({
          id: emailAccounts.id,
          label: sql<string>`${emailAccounts.name} || ' <' || ${emailAccounts.fromEmail} || '>'`,
        })
        .from(emailAccounts)
        .where(inArray(emailAccounts.id, accountIds)),
    accountIds,
  );
  const segmentNames = await names(
    () =>
      db
        .select({ id: segments.id, label: segments.name })
        .from(segments)
        .where(and(inArray(segments.id, segmentIds), visibleWhere(ctx, "segment", "read"))),
    segmentIds,
  );
  const eventNames = await names(
    () =>
      db
        .select({ id: events.id, label: events.title })
        .from(events)
        .where(and(inArray(events.id, eventIds), visibleWhere(ctx, "event", "read"))),
    eventIds,
  );
  return rows.map((row) => {
    const byStatus = counts.get(row.id) ?? ZERO;
    const audience = row.audience ?? null;
    const summary: MailingSummary = {
      id: row.id,
      name: row.name,
      subject: row.subject,
      status: row.status,
      audience: audience as MailingSummary["audience"],
      audienceLabel:
        audience?.kind === "segment"
          ? (segmentNames.get(audience.segmentId) ?? null)
          : audience?.kind === "event"
            ? (eventNames.get(audience.eventId) ?? null)
            : null,
      template:
        row.templateId && templateNames.has(row.templateId)
          ? { id: row.templateId, label: templateNames.get(row.templateId)! }
          : null,
      account:
        row.accountId && accountNames.has(row.accountId)
          ? { id: row.accountId, label: accountNames.get(row.accountId)! }
          : null,
      trackOpens: row.trackOpens,
      trackClicks: row.trackClicks,
      scheduledAt: row.scheduledAt?.toISOString() ?? null,
      startedAt: row.startedAt?.toISOString() ?? null,
      completedAt: row.completedAt?.toISOString() ?? null,
      counts: {
        recipients: Object.values(byStatus).reduce((sum, value) => sum + value, 0),
        ...byStatus,
        opened: row.openedCount,
        clicked: row.clickedCount,
      },
      lastError: row.lastError,
      event:
        row.eventId && eventNames.has(row.eventId)
          ? { id: row.eventId, label: eventNames.get(row.eventId)! }
          : null,
      owner: row.ownerId ? { id: row.ownerId, label: owners.get(row.ownerId) ?? "" } : null,
      team: row.teamId ? { id: row.teamId, label: teamNames.get(row.teamId) ?? "" } : null,
      sentBy: row.sentByKind ? { id: row.sentById ?? "", label: row.sentByLabel ?? "" } : null,
      access:
        levelFor(ctx.principal, {
          ownerId: row.ownerId,
          teamId: row.teamId,
          grants: grants.get(row.id) ?? [],
        }) ?? "read",
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
    return options.body ? { ...summary, bodyHtml: row.bodyHtml } : summary;
  });
}
