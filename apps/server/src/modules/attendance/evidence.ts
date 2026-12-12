import { and, eq, isNull, ne, sql } from "drizzle-orm";
import { addressHash, encryptSecret } from "../../core/crypto";
import type { Tx } from "../../db/client";
import {
  attendanceEvidence as evidence,
  attendanceOccurrences as occurrences,
  contacts,
} from "../../db/schema";

export type Occurrence = typeof occurrences.$inferSelect;
export type Observation = {
  participantRef: string;
  revision: number;
  confirmed: boolean;
  email: string | null;
};

/** Shared by the timeline and the review queue. Never act on a partial report
 * or on Event evidence when there may be unprocessed withdrawals. */
export const currentOccurrence = sql`o.issue is null
  and o.occurred_at > now()-interval '730 days'
  and (s.provider='zoom' or (s.provider='event' and s.issue is null and s.checked_at>now()-interval '15 minutes'))`;

export const currentMatch = sql`${evidence.updatedAt}>now()-interval '30 days'
  and exists (select 1 from attendance_occurrences o join attendance_sources s on s.id=o.source_id
    where o.id=${evidence.occurrenceId} and ${currentOccurrence})`;

// Event participant IDs identify one registration. Only Zoom's authenticated
// participant UUID survives between meetings. A join ID never does.
async function previousLink(tx: Tx, o: Occurrence, ref: string, email: string | null) {
  if (!ref.startsWith("user:") || !email) return null;
  const rows = await tx
    .selectDistinct({ id: contacts.id })
    .from(evidence)
    .innerJoin(occurrences, eq(occurrences.id, evidence.occurrenceId))
    .innerJoin(contacts, eq(contacts.id, evidence.contactId))
    .where(
      and(
        eq(occurrences.sourceId, o.sourceId),
        ne(occurrences.id, o.id),
        isNull(occurrences.issue),
        sql`${occurrences.occurredAt}>now()-interval '730 days'`,
        eq(evidence.participantRef, ref),
        eq(evidence.state, "linked"),
        eq(evidence.emailHash, addressHash(email)),
        isNull(contacts.deletedAt),
        sql`(${contacts.email}=${email} or ${email}=any(${contacts.additionalEmails}))`,
      ),
    )
    .limit(2);
  return rows.length === 1 ? rows[0]!.id : null;
}

/** All writers hold the occurrence lock. Decisions lock the evidence row.
 * Keep tombstones so a repeated delivery cannot reopen a dismissed match. */
export async function observe(tx: Tx, o: Occurrence, change: Observation) {
  const { revision, participantRef, confirmed } = change;
  const [old] = await tx
    .select()
    .from(evidence)
    .where(and(eq(evidence.occurrenceId, o.id), eq(evidence.participantRef, participantRef)))
    .for("update");
  if (old && old.revision >= revision) return;
  const email = change.email?.trim().toLowerCase() || null;
  const hash = email ? addressHash(email) : null;
  const base = { revision, version: (old?.version ?? 0) + 1, updatedAt: new Date() };
  if (
    old &&
    (old.state === "dismissed" || (confirmed && old.state !== "withdrawn" && old.emailHash === hash))
  ) {
    // An unchanged refresh must not extend pending retention or invalidate a decision.
    await tx.update(evidence).set({ revision }).where(eq(evidence.id, old.id));
    return;
  }
  const contactId = confirmed && !old ? await previousLink(tx, o, participantRef, email) : null;
  const values: typeof evidence.$inferInsert = {
    ...base,
    occurrenceId: o.id,
    participantRef,
    contactId,
    state: !confirmed ? "withdrawn" : contactId ? "linked" : "pending",
    emailHash: confirmed ? hash : null,
    email: confirmed && !contactId && email ? encryptSecret(email) : null,
  };
  if (old) await tx.update(evidence).set(values).where(eq(evidence.id, old.id));
  else await tx.insert(evidence).values(values);
}
