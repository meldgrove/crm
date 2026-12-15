import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import type { SuppressionReason } from "@crm/shared/api/email";
import { getDb, type DbOrTx } from "../db/client";
import { contacts, emailSuppressions } from "../db/schema";
import { addressHash } from "../core/crypto";
import { addActivity } from "../core/activities";
import { audit } from "../core/audit";
import type { ServiceContext } from "../core/context";
import { actorOf, systemPrincipal, updatedByColumns } from "../auth/principal";

/**
 * Email suppression: addresses that mailings must skip. Rows are keyed by a
 * hash of the lowercase address (`addressHash`), so an opt-out outlives
 * the contact; `email` is kept for administrators while known.
 *
 * Suppressing also marks every active contact with that address (primary or
 * additional): `emailStatus`, `emailStatusChangedAt` and a timeline entry.
 * One-to-one mail is not blocked; the app warns instead.
 *
 * A stronger reason replaces a weaker one (manual < unsubscribed < bounced <
 * complained), never the other way round.
 */
const STRENGTH: Record<SuppressionReason, number> = { manual: 1, unsubscribed: 2, bounced: 3, complained: 4 };
const CONTACT_STATUS = {
  manual: "unsubscribed",
  unsubscribed: "unsubscribed",
  bounced: "bounced",
  complained: "complained",
} as const satisfies Record<SuppressionReason, string>;
const REASON_ORDER = sql.raw(`array['manual','unsubscribed','bounced','complained']`);

export function normalizeAddress(email: string): string {
  return email.trim().toLowerCase();
}

/** The suppression reason of an address, or null. */
export async function suppressionReason(db: DbOrTx, email: string): Promise<SuppressionReason | null> {
  const [row] = await db
    .select({ reason: emailSuppressions.reason })
    .from(emailSuppressions)
    .where(eq(emailSuppressions.addressHash, addressHash(email)))
    .limit(1);
  return row?.reason ?? null;
}

export async function isSuppressed(db: DbOrTx, email: string): Promise<boolean> {
  return (await suppressionReason(db, email)) !== null;
}

/** Suppression reasons of many addresses, keyed by the lowercase address (suppressed ones only). */
export async function suppressionsFor(
  db: DbOrTx,
  emails: readonly string[],
): Promise<Map<string, SuppressionReason>> {
  const byHash = new Map<string, string>();
  for (const email of emails) byHash.set(addressHash(email), normalizeAddress(email));
  if (byHash.size === 0) return new Map();
  const rows = await db
    .select({ addressHash: emailSuppressions.addressHash, reason: emailSuppressions.reason })
    .from(emailSuppressions)
    .where(inArray(emailSuppressions.addressHash, [...byHash.keys()]));
  return new Map(rows.map((row) => [byHash.get(row.addressHash)!, row.reason]));
}

export type SuppressInput = {
  email: string;
  reason: SuppressionReason;
  /** Where it came from, e.g. `unsubscribe_link`, `delivery_event`, `admin`. */
  source: string;
  at?: Date;
};

function contextFor(ctx: ServiceContext | undefined): ServiceContext {
  return ctx ?? { db: getDb(), principal: systemPrincipal("Email suppression") };
}

async function upsertSuppression(
  db: DbOrTx,
  values: { addressHash: string; email: string | null; reason: SuppressionReason; source: string; at: Date },
): Promise<{ created: boolean; reason: SuppressionReason }> {
  const result = await db.execute<{ reason: SuppressionReason; created: boolean }>(sql`
    insert into ${emailSuppressions} (address_hash, email, reason, source, created_at)
    values (${values.addressHash}, ${values.email}, ${values.reason}, ${values.source}, ${values.at})
    on conflict (address_hash) do update set
      email = coalesce(${emailSuppressions.email}, excluded.email),
      reason = case when array_position(${REASON_ORDER}, excluded.reason) > array_position(${REASON_ORDER}, ${emailSuppressions.reason})
        then excluded.reason else ${emailSuppressions.reason} end,
      source = case when array_position(${REASON_ORDER}, excluded.reason) > array_position(${REASON_ORDER}, ${emailSuppressions.reason})
        then excluded.source else ${emailSuppressions.source} end
    returning reason, (xmax = 0) as created`);
  const row = result.rows[0]!;
  return { created: row.created, reason: row.reason };
}

/** Contact writes and intake take this lock before claiming an address. */
export async function lockEmailAddress(db: DbOrTx, hash: string) {
  await db.execute(sql`select pg_advisory_xact_lock(hashtext(${`contact-intake:${hash}`}))`);
}

/** Lock existing rows first, in the same order as edits and merges. */
async function affectedContacts(db: DbOrTx, hash: string, email: string | null) {
  // For a link whose original contact is gone, match the fingerprint without
  // storing the address again. Keep the normal path on the email indexes.
  const matches = email
    ? or(eq(contacts.email, email), sql`${contacts.additionalEmails} @> array[${email}]::text[]`)
    : sql`exists (select 1 from unnest(array_append(${contacts.additionalEmails}, ${contacts.email})) a
        where encode(sha256(convert_to('address:' || lower(btrim(a)), 'UTF8')), 'hex') = ${hash})`;
  const load = () =>
    db
      .select({
        id: contacts.id,
        emailStatus: contacts.emailStatus,
        email: contacts.email,
        additionalEmails: contacts.additionalEmails,
      })
      .from(contacts)
      .where(and(isNull(contacts.deletedAt), matches))
      .orderBy(contacts.id)
      .for("update");
  const rows = await load();
  if (rows.length) return rows;
  // A concurrent create/restore may still be invisible. Wait for the claim,
  // then read again with a fresh snapshot before modifying the suppression.
  await lockEmailAddress(db, hash);
  return load();
}

async function refreshContacts(
  db: DbOrTx,
  ctx: ServiceContext,
  rows: Awaited<ReturnType<typeof affectedContacts>>,
  at: Date,
  email: string | null,
  added?: { reason: SuppressionReason; source: string },
) {
  const actor = actorOf(ctx.principal);
  const changed: string[] = [];
  for (const contact of rows) {
    const status = await emailStatusFor(db, contact.email, contact.additionalEmails);
    if (contact.emailStatus === status) continue;
    await db
      .update(contacts)
      .set({
        emailStatus: status,
        emailStatusChangedAt: at,
        version: sql`${contacts.version} + 1`,
        ...updatedByColumns(actor),
      })
      .where(eq(contacts.id, contact.id));
    await addActivity(db, {
      entityType: "contact",
      entityId: contact.id,
      type: "system",
      title: added ? "Email address suppressed" : "Email suppression removed",
      metadata: { ...added, ...(email ? { email } : {}) },
      occurredAt: at,
      actor,
    });
    await audit(db, ctx, {
      action: "update",
      entityType: "contact",
      entityId: contact.id,
      changes: { emailStatus: [contact.emailStatus, status] },
    });
    changed.push(contact.id);
  }
  return changed;
}

async function addSuppression(
  db: DbOrTx,
  input: Omit<SuppressInput, "email"> & { addressHash: string; email: string | null },
  ctx?: ServiceContext,
) {
  const at = input.at ?? new Date();
  return db.transaction(async (tx) => {
    const rows = await affectedContacts(tx, input.addressHash, input.email);
    const stored = await upsertSuppression(tx, { ...input, source: input.source.slice(0, 200), at });
    const contactIds = await refreshContacts(tx, contextFor(ctx), rows, at, input.email, {
      reason: stored.reason,
      source: input.source,
    });
    return { ...stored, contactIds };
  });
}

export function suppress(db: DbOrTx, input: SuppressInput, ctx?: ServiceContext) {
  const email = normalizeAddress(input.email);
  return addSuppression(db, { ...input, email, addressHash: addressHash(email) }, ctx);
}

/** An unsubscribe link whose original contact no longer has the address. */
export function suppressAddressHash(
  db: DbOrTx,
  input: { addressHash: string; reason: SuppressionReason; source: string; at?: Date },
) {
  return addSuppression(db, { ...input, email: null });
}

export async function unsuppress(
  db: DbOrTx,
  target: { email: string } | { addressHash: string },
  ctx?: ServiceContext,
): Promise<boolean> {
  const hash = "email" in target ? addressHash(target.email) : target.addressHash;
  return db.transaction(async (tx) => {
    const where = eq(emailSuppressions.addressHash, hash);
    const [existing] = await tx
      .select({ email: emailSuppressions.email })
      .from(emailSuppressions)
      .where(where);
    if (!existing) return false;
    const email = "email" in target ? normalizeAddress(target.email) : existing.email;
    const rows = await affectedContacts(tx, hash, email);
    if (!(await tx.delete(emailSuppressions).where(where)).rowCount) return false;
    await refreshContacts(tx, contextFor(ctx), rows, new Date(), email);
    return true;
  });
}

/** Reason strength, for callers that combine several signals. */
export function strongerReason(a: SuppressionReason, b: SuppressionReason): SuppressionReason {
  return STRENGTH[a] >= STRENGTH[b] ? a : b;
}

/** The contact summarizes all addresses. Delivery checks each address separately. */
export async function emailStatusFor(
  db: DbOrTx,
  email: string | null | undefined,
  additional: string[] = [],
): Promise<"active" | "unsubscribed" | "bounced" | "complained"> {
  const reasons = await suppressionsFor(db, email ? [email, ...additional] : additional);
  let strongest: SuppressionReason | undefined;
  for (const reason of reasons.values()) {
    strongest = strongest ? strongerReason(strongest, reason) : reason;
  }
  return strongest ? CONTACT_STATUS[strongest] : "active";
}
