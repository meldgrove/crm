import { and, eq, inArray, isNull, ne, or, sql } from "drizzle-orm";
import type { SuppressionReason } from "@crm/shared/api/email";
import type { Actor } from "@crm/shared/attribution";
import { getDb, type DbOrTx } from "../db/client";
import { contacts, emailSuppressions } from "../db/schema";
import { addressHash } from "../core/crypto";
import { addActivity } from "../core/activities";
import { audit } from "../core/audit";
import type { ServiceContext } from "../core/context";
import { actorOf, systemPrincipal, updatedByColumns } from "../auth/principal";

/**
 * Email suppression: addresses that mailings must skip. Rows are keyed by a
 * keyed hash of the lowercase address (`addressHash`), so an opt-out outlives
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
const CONTACT_STATUS_STRENGTH: Record<string, number> = {
  active: 0,
  unsubscribed: 1,
  bounced: 2,
  complained: 3,
};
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

/**
 * Suppresses an address and marks its contacts. Runs in its own transaction
 * (a savepoint inside the caller's). Returns the contacts that changed.
 */
export async function suppress(
  db: DbOrTx,
  input: SuppressInput,
  ctx?: ServiceContext,
): Promise<{ created: boolean; reason: SuppressionReason; contactIds: string[] }> {
  const email = normalizeAddress(input.email);
  const at = input.at ?? new Date();
  const context = contextFor(ctx);
  const actor: Actor = actorOf(context.principal);
  return db.transaction(async (tx) => {
    const stored = await upsertSuppression(tx, {
      addressHash: addressHash(email),
      email,
      reason: input.reason,
      source: input.source.slice(0, 200),
      at,
    });
    const status = CONTACT_STATUS[stored.reason];
    const matching = await tx
      .select({ id: contacts.id, emailStatus: contacts.emailStatus })
      .from(contacts)
      .where(
        and(
          isNull(contacts.deletedAt),
          or(eq(contacts.email, email), sql`${email} = any(${contacts.additionalEmails})`),
        ),
      )
      .orderBy(contacts.id)
      .for("update");
    const changed: string[] = [];
    for (const contact of matching) {
      if (CONTACT_STATUS_STRENGTH[contact.emailStatus]! >= CONTACT_STATUS_STRENGTH[status]!) continue;
      await tx
        .update(contacts)
        .set({
          emailStatus: status,
          emailStatusChangedAt: at,
          version: sql`${contacts.version} + 1`,
          ...updatedByColumns(actor),
        })
        .where(eq(contacts.id, contact.id));
      await addActivity(tx, {
        entityType: "contact",
        entityId: contact.id,
        type: "system",
        title: "Email address suppressed",
        metadata: { reason: stored.reason, source: input.source, email },
        occurredAt: at,
        actor,
      });
      await audit(tx, context, {
        action: "update",
        entityType: "contact",
        entityId: contact.id,
        changes: { emailStatus: [contact.emailStatus, status] },
      });
      changed.push(contact.id);
    }
    return { created: stored.created, reason: stored.reason, contactIds: changed };
  });
}

/** Suppresses an address known only by its hash (an unsubscribe link of a deleted contact). */
export async function suppressAddressHash(
  db: DbOrTx,
  input: { addressHash: string; reason: SuppressionReason; source: string; at?: Date },
) {
  return upsertSuppression(db, {
    addressHash: input.addressHash,
    email: null,
    reason: input.reason,
    source: input.source,
    at: input.at ?? new Date(),
  });
}

/**
 * Removes a suppression (by address or hash). Contacts with the address that
 * were marked become `active` again. Returns false when nothing was suppressed.
 */
export async function unsuppress(
  db: DbOrTx,
  target: { email: string } | { addressHash: string },
  ctx?: ServiceContext,
): Promise<boolean> {
  const hash = "email" in target ? addressHash(target.email) : target.addressHash;
  const context = contextFor(ctx);
  const actor = actorOf(context.principal);
  return db.transaction(async (tx) => {
    const [removed] = await tx
      .delete(emailSuppressions)
      .where(eq(emailSuppressions.addressHash, hash))
      .returning({ email: emailSuppressions.email });
    if (!removed) return false;
    const email = "email" in target ? normalizeAddress(target.email) : removed.email;
    if (!email) return true;
    const matching = await tx
      .select({ id: contacts.id, emailStatus: contacts.emailStatus })
      .from(contacts)
      .where(
        and(
          isNull(contacts.deletedAt),
          ne(contacts.emailStatus, "active"),
          or(eq(contacts.email, email), sql`${email} = any(${contacts.additionalEmails})`),
        ),
      )
      .for("update");
    const now = new Date();
    for (const contact of matching) {
      await tx
        .update(contacts)
        .set({
          emailStatus: "active",
          emailStatusChangedAt: now,
          version: sql`${contacts.version} + 1`,
          ...updatedByColumns(actor),
        })
        .where(eq(contacts.id, contact.id));
      await addActivity(tx, {
        entityType: "contact",
        entityId: contact.id,
        type: "system",
        title: "Email address can receive mailings again",
        metadata: { email },
        actor,
      });
      await audit(tx, context, {
        action: "update",
        entityType: "contact",
        entityId: contact.id,
        changes: { emailStatus: [contact.emailStatus, "active"] },
      });
    }
    return true;
  });
}

/** Reason strength, for callers that combine several signals. */
export function strongerReason(a: SuppressionReason, b: SuppressionReason): SuppressionReason {
  return STRENGTH[a] >= STRENGTH[b] ? a : b;
}

/**
 * The email status a contact with this primary address should have: a new
 * contact with an unsubscribed address starts unsubscribed, and changing the
 * address takes the new address's status.
 */
export async function emailStatusFor(
  db: DbOrTx,
  email: string | null | undefined,
): Promise<"active" | "unsubscribed" | "bounced" | "complained"> {
  const reason = email ? await suppressionReason(db, email) : null;
  return reason ? CONTACT_STATUS[reason] : "active";
}
