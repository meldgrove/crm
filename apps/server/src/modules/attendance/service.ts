import { and, desc, eq, gt, isNull, notInArray, sql } from "drizzle-orm";
import type {
  AttendanceSetting,
  AttendanceSettings,
  ReviewDecision,
  ReviewPage,
} from "@crm/shared/api/attendance";
import { requireAccess } from "../../access/records";
import { audit } from "../../core/audit";
import {
  requireAdmin,
  requireAdminOrOperator,
  requireSuperadminOrOperator,
  type AdminContext,
  type ServiceContext,
} from "../../core/context";
import { encryptSecret, decryptSecret } from "../../core/crypto";
import type { Tx } from "../../db/client";
import {
  attendanceSources as sources,
  attendanceOccurrences as occurrences,
  attendanceEvidence as evidence,
  contacts,
  teams,
} from "../../db/schema";
import { conflict, fieldError, notFound } from "../../http/errors";
import { enqueue } from "../../jobs/queue";
import { assertEmailsFree, createContact } from "../contacts/service";
import { currentMatch } from "./evidence";
import { checkWebhookUrl } from "../webhooks/network";

export const policy = { allowHttp: false, allowPrivateNetworks: false };
export async function settings(ctx: AdminContext): Promise<AttendanceSettings> {
  const admin = requireAdminOrOperator(ctx);
  const installations =
    admin.id === null || admin.role === "superadmin" ? await ctx.db.select().from(sources) : [];
  const rows = await ctx.db
    .select({
      occurrence: occurrences,
      provider: sources.provider,
      pending:
        sql<number>`(select count(*) from attendance_evidence where occurrence_id = ${occurrences.id} and state = 'pending')`.mapWith(
          Number,
        ),
      linked:
        sql<number>`(select count(*) from attendance_evidence where occurrence_id = ${occurrences.id} and state = 'linked')`.mapWith(
          Number,
        ),
    })
    .from(occurrences)
    .innerJoin(sources, eq(occurrences.sourceId, sources.id))
    .orderBy(desc(occurrences.occurredAt));
  return {
    sources: installations.map(({ provider, account, clientId, meetingIds, checkedAt, issue }) => ({
      provider,
      account,
      clientId,
      meetingIds,
      checkedAt: checkedAt?.toISOString() ?? null,
      issue,
    })),
    occurrences: rows.map(({ occurrence: o, provider, pending, linked }) => ({
      id: o.id,
      provider,
      ref: o.ref,
      meetingId: o.meetingId,
      occurredAt: o.occurredAt.toISOString(),
      sourceUrl: o.sourceUrl,
      title: o.title,
      audience: o.audience,
      teamId: o.teamId,
      eventOccurrenceId: o.eventOccurrenceId,
      version: o.version,
      issue: o.issue,
      pending,
      linked,
    })),
  };
}

async function connect(tx: Tx, input: Extract<AttendanceSetting, { action: "event" | "zoom" }>) {
  const [old] = await tx.select().from(sources).where(eq(sources.provider, input.action)).for("update");
  const account = input.action === "event" ? new URL(input.origin).origin : input.accountId;
  if (
    input.action === "event" &&
    ("error" in checkWebhookUrl(input.origin, policy) || new URL(input.origin).href !== account + "/")
  )
    throw fieldError("origin", "Enter the public HTTPS origin of the Event app");
  if (old && old.account !== account) throw conflict("Disconnect the previous installation first");
  const credential = input.action === "event" ? input.token : input.clientSecret;
  const secret = credential ? encryptSecret(credential) : old?.secret;
  if (!secret) throw fieldError(input.action === "event" ? "token" : "clientSecret", "Enter the credential");
  const webhookSecret =
    input.action === "zoom" && input.webhookSecret ? encryptSecret(input.webhookSecret) : old?.webhookSecret;
  if (input.action === "zoom" && !webhookSecret)
    throw fieldError("webhookSecret", "Enter the Zoom secret token");
  const meetingIds = input.action === "zoom" ? [...new Set(input.meetingIds)] : [];
  const values = {
    provider: input.action,
    account,
    secret,
    webhookSecret,
    meetingIds,
    clientId: input.action === "zoom" ? input.clientId : null,
    version: (old?.version ?? 0) + 1,
    checkedAt: null,
    issue: null,
  };
  if (old) {
    await tx.update(sources).set(values).where(eq(sources.id, old.id));
    if (input.action === "zoom") {
      // Deselecting a meeting immediately removes its evidence, including pending matches.
      await tx
        .delete(occurrences)
        .where(and(eq(occurrences.sourceId, old.id), notInArray(occurrences.meetingId, meetingIds)));
    }
  } else await tx.insert(sources).values(values);
  if (input.action === "event") await enqueue(tx, "attendance.event", {}, { jobKey: "attendance.event" });
}

async function approve(tx: Tx, input: Extract<AttendanceSetting, { action: "approve" }>) {
  const [o] = await tx.select().from(occurrences).where(eq(occurrences.id, input.id)).for("update");
  if (!o) throw notFound();
  if (o.version !== input.version) throw conflict("Reload this occurrence before changing it");
  if (input.audience && !input.title) throw fieldError("title", "Approve a display title");
  if (input.audience === "team") {
    if (
      !input.teamId ||
      !(
        await tx
          .select({ id: teams.id })
          .from(teams)
          .where(and(eq(teams.id, input.teamId), isNull(teams.archivedAt)))
      )[0]
    )
      throw fieldError("teamId", "Choose an active team");
  }
  if (input.eventOccurrenceId) {
    const [target] = await tx
      .select()
      .from(occurrences)
      .where(eq(occurrences.id, input.eventOccurrenceId))
      .for("update");
    if (!o.meetingId || !target || target.meetingId)
      throw fieldError("eventOccurrenceId", "Pair one Zoom instance with one Event occurrence");
    const [paired] = await tx.select().from(occurrences).where(eq(occurrences.eventOccurrenceId, target.id));
    if (paired && paired.id !== o.id) throw conflict("This occurrence is already paired");
  }
  await tx
    .update(occurrences)
    .set({
      title: input.audience ? input.title : null,
      audience: input.audience,
      teamId: input.audience === "team" ? input.teamId : null,
      eventOccurrenceId: input.eventOccurrenceId,
      version: o.version + 1,
    })
    .where(eq(occurrences.id, o.id));
}

export async function apply(ctx: AdminContext, input: AttendanceSetting) {
  if (input.action === "approve") requireAdminOrOperator(ctx);
  else requireSuperadminOrOperator(ctx);
  await ctx.db.transaction(async (tx) => {
    switch (input.action) {
      case "event":
      case "zoom":
        await connect(tx, input);
        break;
      case "disconnect":
        await tx.delete(sources).where(eq(sources.provider, input.provider));
        break;
      case "approve":
        await approve(tx, input);
        break;
      case "retry": {
        const [o] = await tx.select().from(occurrences).where(eq(occurrences.id, input.id));
        if (!o || !o.meetingId) throw notFound();
        await tx
          .update(occurrences)
          .set({ retryAt: new Date(), attempts: 0 })
          .where(eq(occurrences.id, o.id));
        break;
      }
      case "discover": {
        const [source] = await tx.select().from(sources).where(eq(sources.provider, "zoom"));
        if (!source?.meetingIds.includes(input.meetingId)) throw notFound();
        await enqueue(
          tx,
          "attendance.discover",
          { sourceId: source.id, meetingId: input.meetingId },
          { jobKey: "attendance.discover." + input.meetingId },
        );
        break;
      }
    }
    await audit(tx, ctx, {
      category: "security",
      action: "attendance." + input.action,
      entityType: "attendance",
      entityId: "id" in input ? input.id : null,
    });
  });
  return settings(ctx);
}

export async function reviewPage(
  ctx: ServiceContext,
  query: { occurrenceId: string; after?: string },
): Promise<ReviewPage> {
  requireAdmin(ctx);
  const rows = await ctx.db
    .select()
    .from(evidence)
    .where(
      and(
        eq(evidence.occurrenceId, query.occurrenceId),
        eq(evidence.state, "pending"),
        currentMatch,
        query.after ? gt(evidence.id, query.after) : undefined,
      ),
    )
    .orderBy(evidence.id)
    .limit(26);
  return {
    items: rows.slice(0, 25).map(({ id, version, participantRef, email }) => ({
      id,
      version,
      participantRef,
      email: email ? decryptSecret(email) : null,
    })),
    next: rows.length > 25 ? rows[24]!.id : null,
  };
}

export async function decide(ctx: ServiceContext, id: string, input: ReviewDecision) {
  requireAdmin(ctx);
  await ctx.db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(evidence)
      .where(and(eq(evidence.id, id), currentMatch))
      .for("update");
    if (!row || row.state !== "pending" || row.version !== input.version)
      throw conflict("This match has changed. Reload the review queue.");
    const email = row.email ? decryptSecret(row.email) : null;
    let contactId: string | null = null;
    if (input.action === "link") {
      const [contact] = await tx
        .select({ id: contacts.id })
        .from(contacts)
        .where(and(eq(contacts.id, input.contactId), isNull(contacts.deletedAt)))
        .for("share");
      if (!contact) throw notFound();
      await requireAccess(ctx, "contact", contact.id, "write", tx);
      // Reviewers must explicitly resolve an address already claimed elsewhere.
      await assertEmailsFree(tx, email, [], [contact.id]);
      contactId = contact.id;
    } else if (input.action === "create") {
      const contact = await createContact(
        ctx,
        { firstName: input.firstName, lastName: input.lastName, email },
        tx,
      );
      contactId = contact.id;
    }
    await tx
      .update(evidence)
      .set({
        state: contactId ? "linked" : "dismissed",
        contactId,
        email: null,
        emailHash: contactId ? row.emailHash : null,
        version: row.version + 1,
        updatedAt: new Date(),
      })
      .where(eq(evidence.id, id));
    await audit(tx, ctx, {
      action: "attendance." + input.action,
      category: "security",
      entityType: "attendance",
      entityId: id,
    });
  });
  return { ok: true as const };
}

/** Correct an explicit link without exposing an occurrence's roster. */
export async function reopen(ctx: ServiceContext, occurrenceId: string, contactId: string) {
  requireAdmin(ctx);
  await ctx.db.transaction(async (tx) => {
    await requireAccess(ctx, "contact", contactId, "write", tx);
    const changed = await tx
      .update(evidence)
      .set({ state: "pending", contactId: null, updatedAt: new Date(), version: sql`${evidence.version}+1` })
      .where(
        and(
          eq(evidence.occurrenceId, occurrenceId),
          eq(evidence.contactId, contactId),
          eq(evidence.state, "linked"),
        ),
      )
      .returning({ id: evidence.id });
    if (!changed.length) throw notFound();
    await audit(tx, ctx, {
      action: "attendance.reopen",
      category: "security",
      entityType: "attendance",
      entityId: occurrenceId,
    });
  });
  return { ok: true as const };
}
