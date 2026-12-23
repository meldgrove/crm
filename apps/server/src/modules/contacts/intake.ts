import { and, eq, isNull, or, sql } from "drizzle-orm";
import type { Actor } from "@crm/shared/attribution";
import type { DbOrTx } from "../../db/client";
import { contacts } from "../../db/schema";
import { createdByColumns } from "../../auth/principal";
import { refreshSearchText } from "../../core/search-text";
import { addActivity } from "../../core/activities";
import { auditBy } from "../../core/audit";
import { emitEvent } from "../../core/events";
import { addressHash } from "../../core/crypto";
import { emailStatusFor, lockEmailAddress } from "../../email/suppression";
import { ownerAndTeamProblems } from "../../records/lifecycle";
import { ensureTags } from "../../records/tags";
import { eventRepresentation, snapshot } from "./service";

export type IntakeInput = {
  email: string;
  firstName?: string | null;
  lastName?: string | null;
  phone?: string | null;
  jobTitle?: string | null;
  /** Owner and team of a newly created contact. An inactive owner or an archived team is left out. */
  ownerId?: string | null;
  teamId?: string | null;
  source: string;
  tags?: string[];
  /** Mark new contacts as created automatically (to review later). */
  autoCreated?: boolean;
  /** Custom field values of a newly created contact, already validated. */
  customFields?: Record<string, unknown>;
};

export type IntakeResult = { contactId: string; outcome: "created" | "matched" };

/**
 * Finds the active contact with this email address (primary or additional),
 * or creates one. A matched contact is never changed: whoever submitted the
 * address has not proven they own it ("unverified match"). A created
 * contact gets its timeline entry, audit entry and `contact.created`
 * webhook. Used by public forms and email logging,
 * inside their transaction.
 */
export async function intakeContact(db: DbOrTx, input: IntakeInput, actor: Actor): Promise<IntakeResult> {
  const email = input.email.trim().toLowerCase();
  // Serialize concurrent intakes of the same address.
  await lockEmailAddress(db, addressHash(email));
  const [existing] = await db
    .select({ id: contacts.id })
    .from(contacts)
    .where(
      and(
        isNull(contacts.deletedAt),
        or(eq(contacts.email, email), sql`${email} = any(${contacts.additionalEmails})`),
      ),
    )
    .orderBy(sql`${contacts.email} = ${email} desc`, contacts.createdAt)
    .limit(1);
  if (existing) return { contactId: existing.id, outcome: "matched" };

  const firstName = input.firstName?.trim() || null;
  const lastName = input.lastName?.trim() || null;
  const unavailable = await ownerAndTeamProblems(db, input.ownerId, input.teamId);
  const [created] = await db
    .insert(contacts)
    .values({
      firstName,
      // A contact needs a name; fall back to the address's local part.
      lastName: lastName ?? (firstName ? null : email.split("@")[0]!),
      email,
      phone: input.phone?.trim() || null,
      jobTitle: input.jobTitle?.trim() || null,
      ownerId: unavailable.ownerId ? null : (input.ownerId ?? null),
      teamId: unavailable.teamId ? null : (input.teamId ?? null),
      source: input.source,
      tags: await ensureTags(db, input.tags ?? []),
      autoCreated: input.autoCreated ?? false,
      emailStatus: await emailStatusFor(db, email),
      customFields: input.customFields ?? {},
      ...createdByColumns(actor),
    })
    .returning();
  await refreshSearchText(db, "contact", [created!.id]);
  await addActivity(db, {
    entityType: "contact",
    entityId: created!.id,
    type: "system",
    title: "Contact created",
    metadata: { source: input.source },
    actor,
  });
  await auditBy(db, actor, {
    action: "create",
    entityType: "contact",
    entityId: created!.id,
    changes: snapshot(created!),
  });
  await emitEvent(db, "contact.created", await eventRepresentation(db, created!));
  return { contactId: created!.id, outcome: "created" };
}
