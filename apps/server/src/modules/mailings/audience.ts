import { and, eq, sql, type SQL } from "drizzle-orm";
import type { MailingAudiencePreview } from "@crm/shared/api/mailings";
import type { SuppressionReason } from "@crm/shared/api/email";
import { contactName } from "@crm/shared/format";
import type { DbOrTx } from "../../db/client";
import {
  contactOrganizations,
  contacts,
  eventRegistrations,
  events,
  organizations,
  REGISTRATION_STATUSES,
  segments,
  type MailingAudience,
} from "../../db/schema";
import { requireScope, type ServiceContext } from "../../core/context";
import { requireAccess, visibleWhere } from "../../access/records";
import { AppError, fieldError, notFound } from "../../http/errors";
import { suppressionsFor } from "../../email/suppression";
import { contactFilterCondition, evaluating, loadSegmentRow, segmentCondition } from "../segments/evaluate";

/**
 * Audiences: which contacts a mailing goes to. Every kind becomes a SQL
 * condition on the (unaliased) `contacts` table; recipients are the contacts
 * of that condition the principal can read, with a primary email address,
 * one per address (lowercase). Suppressed addresses are kept as recipients
 * with the status `suppressed`, so the report shows them.
 */

const audienceError = (message: string) => fieldError("audience", message);

/**
 * The condition selecting the audience's contacts (ignoring access), plus a
 * label (segment name, event title). Checks access to the segment or event:
 * a segment or event the principal can't read answers 404.
 */
export async function audienceCondition(
  db: DbOrTx,
  ctx: ServiceContext,
  audience: MailingAudience,
): Promise<{ condition: SQL; label: string | null }> {
  try {
    return await conditionOf(db, ctx, audience);
  } catch (error) {
    if (error instanceof AppError && error.status === 404) {
      throw audienceError(
        audience.kind === "event"
          ? "The event of the audience doesn't exist, or you can't see it"
          : "The segment of the audience doesn't exist, or you can't see it",
      );
    }
    throw error;
  }
}

async function conditionOf(
  db: DbOrTx,
  ctx: ServiceContext,
  audience: MailingAudience,
): Promise<{ condition: SQL; label: string | null }> {
  switch (audience.kind) {
    case "contacts": {
      if (audience.contactIds.length === 0) return { condition: sql`false`, label: null };
      return {
        condition: sql`${contacts.id} = any(${`{${[...new Set(audience.contactIds)].join(",")}}`}::uuid[])`,
        label: null,
      };
    }
    case "segment": {
      requireScope(ctx, "segments:read");
      await requireAccess(ctx, "segment", audience.segmentId, "read", db);
      const segment = await loadSegmentRow(db, audience.segmentId);
      return { condition: await segmentCondition(ctx, segment), label: segment.name };
    }
    case "filter":
      return {
        condition: await contactFilterCondition(ctx, audience.filters, (reason) =>
          audienceError(`The audience filter can't be used: ${reason}`),
        ),
        label: null,
      };
    case "event": {
      requireScope(ctx, "events:read");
      const statuses = [...new Set(audience.statuses)];
      const unknown = statuses.filter(
        (status) => !(REGISTRATION_STATUSES as readonly string[]).includes(status),
      );
      if (statuses.length === 0 || unknown.length > 0) {
        throw audienceError("Choose registration statuses of the event");
      }
      await requireAccess(ctx, "event", audience.eventId, "read", db);
      const [event] = await db
        .select({ title: events.title })
        .from(events)
        .where(eq(events.id, audience.eventId));
      if (!event) throw notFound();
      return {
        condition: sql`exists (select 1 from ${eventRegistrations} where ${eventRegistrations.eventId} = ${audience.eventId} and ${eventRegistrations.contactId} = ${contacts.id} and ${eventRegistrations.status} = any(${`{${statuses.join(",")}}`}::text[]))`,
        label: event.title,
      };
    }
  }
}

/** Checks a saved audience (a draft): the segment or event is readable, the filter fits. */
export async function checkAudience(ctx: ServiceContext, audience: MailingAudience): Promise<void> {
  await audienceCondition(ctx.db, ctx, audience);
}

/** The audience's label (segment name or event title) when the principal can read it; no errors. */
export async function audienceLabel(
  ctx: ServiceContext,
  audience: MailingAudience | null,
): Promise<string | null> {
  if (!audience) return null;
  if (audience.kind === "segment") {
    const [row] = await ctx.db
      .select({ name: segments.name })
      .from(segments)
      .where(and(eq(segments.id, audience.segmentId), visibleWhere(ctx, "segment", "read")));
    return row?.name ?? null;
  }
  if (audience.kind === "event") {
    const [row] = await ctx.db
      .select({ title: events.title })
      .from(events)
      .where(and(eq(events.id, audience.eventId), visibleWhere(ctx, "event", "read")));
    return row?.title ?? null;
  }
  return null;
}

const hasEmail = sql`nullif(trim(${contacts.email}), '') is not null`;

export type ResolvedRecipient = {
  contactId: string;
  email: string;
  firstName: string | null;
  lastName: string | null;
  salutation: string | null;
  organizationName: string | null;
};

/**
 * The recipients of an audience for the principal: readable contacts with a
 * primary address, one per lowercase address (the oldest contact wins), in
 * address order.
 */
export async function resolveRecipients(
  db: DbOrTx,
  ctx: ServiceContext,
  audience: MailingAudience,
): Promise<ResolvedRecipient[]> {
  requireScope(ctx, "contacts:read");
  const { condition } = await audienceCondition(db, ctx, audience);
  const result = await evaluating(
    () =>
      db.execute<{
        id: string;
        email: string;
        first_name: string | null;
        last_name: string | null;
        salutation: string | null;
        organization_name: string | null;
      }>(sql`
        select distinct on (lower(trim(${contacts.email})))
          ${contacts.id} as id, lower(trim(${contacts.email})) as email,
          ${contacts.firstName} as first_name, ${contacts.lastName} as last_name,
          ${contacts.salutation} as salutation,
          (select ${organizations.name} from ${contactOrganizations}
             join ${organizations} on ${organizations.id} = ${contactOrganizations.organizationId}
             where ${contactOrganizations.contactId} = ${contacts.id} and ${organizations.deletedAt} is null
             order by ${contactOrganizations.isPrimary} desc, ${contactOrganizations.createdAt} asc
             limit 1) as organization_name
        from ${contacts}
        where ${visibleWhere(ctx, "contact", "read")!} and ${hasEmail} and ${condition}
        order by lower(trim(${contacts.email})), ${contacts.createdAt}, ${contacts.id}`),
    (reason) => audienceError(`The audience can't be evaluated: ${reason}`),
  );
  return result.rows.map((row) => ({
    contactId: row.id,
    email: row.email,
    firstName: row.first_name,
    lastName: row.last_name,
    salutation: row.salutation,
    organizationName: row.organization_name,
  }));
}

/** Suppression reasons of many addresses, in chunks (keyed by lowercase address). */
export async function suppressionsOf(
  db: DbOrTx,
  emails: readonly string[],
): Promise<Map<string, SuppressionReason>> {
  const result = new Map<string, SuppressionReason>();
  for (let start = 0; start < emails.length; start += 5000) {
    const chunk = await suppressionsFor(db, emails.slice(start, start + 5000));
    for (const [email, reason] of chunk) result.set(email, reason);
  }
  return result;
}

const EMPTY_PREVIEW: MailingAudiencePreview = {
  recipients: 0,
  suppressed: 0,
  withoutEmail: 0,
  unreadable: 0,
  duplicates: 0,
  sample: [],
};

/** Counts and the first recipients of an audience, for the principal. */
export async function previewAudience(
  db: DbOrTx,
  ctx: ServiceContext,
  audience: MailingAudience | null,
): Promise<MailingAudiencePreview> {
  requireScope(ctx, "contacts:read");
  if (!audience) return EMPTY_PREVIEW;
  const { condition } = await audienceCondition(db, ctx, audience);
  const visible = visibleWhere(ctx, "contact", "read")!;
  const describe = (reason: string) => audienceError(`The audience can't be evaluated: ${reason}`);
  const [totals] = await evaluating(
    () =>
      db
        .select({
          readable: sql<number>`count(*) filter (where ${visible})::int`,
          unreadable: sql<number>`count(*) filter (where not (${visible}))::int`,
          withoutEmail: sql<number>`count(*) filter (where (${visible}) and not (${hasEmail}))::int`,
        })
        .from(contacts)
        .where(and(sql`${contacts.deletedAt} is null`, condition)),
    describe,
  );
  const addresses = await evaluating(
    () =>
      db
        .selectDistinct({ email: sql<string>`lower(trim(${contacts.email}))` })
        .from(contacts)
        .where(and(visible, hasEmail, condition)),
    describe,
  );
  const emails = addresses.map((row) => row.email);
  const suppressed = await suppressionsOf(db, emails);
  const withEmail = (totals?.readable ?? 0) - (totals?.withoutEmail ?? 0);
  const sampleRows = await evaluating(
    () =>
      db
        .select({
          id: contacts.id,
          email: sql<string>`lower(trim(${contacts.email}))`,
          firstName: contacts.firstName,
          lastName: contacts.lastName,
        })
        .from(contacts)
        .where(and(visible, hasEmail, condition))
        .orderBy(
          sql`lower(coalesce(${contacts.lastName}, ''))`,
          sql`lower(coalesce(${contacts.firstName}, ''))`,
          contacts.id,
        )
        .limit(10),
    describe,
  );
  return {
    recipients: emails.length - suppressed.size,
    suppressed: suppressed.size,
    withoutEmail: totals?.withoutEmail ?? 0,
    unreadable: totals?.unreadable ?? 0,
    duplicates: Math.max(0, withEmail - emails.length),
    sample: sampleRows.map((row) => ({
      contactId: row.id,
      name: contactName(row) || row.email,
      email: row.email,
      suppressed: suppressed.get(row.email) ?? null,
    })),
  };
}
