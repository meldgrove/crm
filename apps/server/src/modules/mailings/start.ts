import { asc, and, eq } from "drizzle-orm";
import { contactName } from "@crm/shared/format";
import type { DbOrTx } from "../../db/client";
import {
  emailAccounts,
  mailingRecipients,
  mailings,
  objectGrants,
  users,
  type MailingAudience,
} from "../../db/schema";
import { requireScope, type ServiceContext } from "../../core/context";
import { audit } from "../../core/audit";
import { sanitizeRichText } from "../../core/sanitize";
import { actorOf } from "../../auth/principal";
import { config } from "../../config";
import { fieldError } from "../../http/errors";
import { senderMergeData, validateMergeFields } from "../../email/merge";
import { resolveSender, type Sender } from "../../email/transport";
import { resolveRecipients, suppressionsOf } from "./audience";
import { completeIfDone, enqueueDelivery } from "./delivery";
import type { MailingRow } from "./dto";

export type StartMailingInput = {
  name: string;
  subject: string;
  /** Sanitized HTML with merge fields. */
  bodyHtml: string;
  templateId?: string | null;
  /** The sending account; default: the team's, else the organization's default. */
  accountId?: string | null;
  ownerId?: string | null;
  teamId?: string | null;
  audience: MailingAudience;
  /** Set when an event schedule creates the mailing. */
  eventId?: string | null;
  /**
   * Extra merge data per recipient (e.g. `event.*`, `registration.*`),
   * computed once when the mailing starts and stored with each recipient.
   */
  recipientMergeData?: (db: DbOrTx, contactIds: string[]) => Promise<Map<string, Record<string, string>>>;
  /** Count opens with an invisible image (default off). */
  trackOpens?: boolean;
  /** Count clicks through redirect links (default off). */
  trackClicks?: boolean;
};

export type StartMailingResult = {
  mailingId: string;
  /** Recipients recorded (one per address), suppressed ones included. */
  recipientCount: number;
  /** Recipients skipped because their address is suppressed. */
  suppressedCount: number;
};

/**
 * Creates a mailing and starts sending it now, inside the caller's
 * transaction. Recipients are the audience's contacts the principal can read,
 * with a usable address; suppressed addresses are recorded as suppressed.
 * Used by the mailings module and by event email schedules.
 *
 * An empty audience is not an error here: the mailing is recorded and
 * completes at once (status `sent`, no recipients). Unknown merge fields,
 * an unusable audience (filter, unreadable segment or event) or a missing
 * email account throw readable errors (422/404) and the caller's transaction
 * should roll back.
 */
export async function startMailing(
  db: DbOrTx,
  ctx: ServiceContext,
  input: StartMailingInput,
): Promise<StartMailingResult> {
  requireScope(ctx, "mailings:write");
  const [row] = await db
    .insert(mailings)
    .values({
      name: input.name.trim().slice(0, 200) || input.subject.slice(0, 200),
      subject: input.subject,
      bodyHtml: sanitizeRichText(input.bodyHtml),
      templateId: input.templateId ?? null,
      accountId: input.accountId ?? null,
      audience: input.audience,
      eventId: input.eventId ?? null,
      ownerId:
        input.ownerId !== undefined ? input.ownerId : ctx.principal.kind === "user" ? ctx.principal.id : null,
      teamId: input.teamId ?? null,
      trackOpens: input.trackOpens ?? false,
      trackClicks: input.trackClicks ?? false,
    })
    .returning();
  if (ctx.principal.kind === "api_key") {
    await db.insert(objectGrants).values({
      entityType: "mailing",
      entityId: row!.id,
      principalType: "api_key",
      principalId: ctx.principal.id,
      level: "manage",
    });
  }
  await audit(db, ctx, {
    action: "create",
    entityType: "mailing",
    entityId: row!.id,
    changes: { name: row!.name, subject: row!.subject, eventId: row!.eventId, teamId: row!.teamId },
  });
  const result = await launchMailing(db, ctx, row!, { recipientMergeData: input.recipientMergeData });
  return { mailingId: row!.id, ...result };
}

export type LaunchOptions = {
  recipientMergeData?: StartMailingInput["recipientMergeData"];
  /** Refuse an audience without deliverable recipients (people sending; scheduled starts). */
  requireRecipients?: boolean;
};

/** The account a mailing goes out through: its own (must be active), else the team's or the organization's default. */
async function senderFor(db: DbOrTx, mailing: MailingRow): Promise<Sender> {
  if (mailing.accountId) {
    const [account] = await db.select().from(emailAccounts).where(eq(emailAccounts.id, mailing.accountId));
    if (!account?.isActive)
      throw fieldError("accountId", "This email account is not active. Choose another one.");
    return { account, fromEmail: account.fromEmail, fromName: account.fromName };
  }
  const sender = await resolveSender(db, mailing.teamId, null);
  if (!sender.account && !config().SMTP_URL) throw fieldError("accountId", "No email account is set up yet");
  return sender;
}

/** The person `sender.*` merge fields name: the person sending, else the mailing's owner. */
async function senderPerson(db: DbOrTx, ctx: ServiceContext, mailing: MailingRow) {
  if (ctx.principal.kind === "user") return { name: ctx.principal.name, email: ctx.principal.email };
  if (mailing.ownerId) {
    const [owner] = await db
      .select({ name: users.name, email: users.email })
      .from(users)
      .where(eq(users.id, mailing.ownerId));
    if (owner) return owner;
  }
  return { name: null, email: null };
}

/** Checks a mailing's content before it is sent or scheduled. */
export function checkContent(
  mailing: Pick<MailingRow, "subject" | "bodyHtml">,
  extraKeys: Iterable<string> = [],
) {
  if (!mailing.subject.trim()) throw fieldError("subject", "Enter a subject");
  if (!mailing.bodyHtml.trim()) throw fieldError("bodyHtml", "Write the message");
  const unknown = validateMergeFields([mailing.subject, mailing.bodyHtml], extraKeys);
  if (unknown.length > 0) {
    const inBody = validateMergeFields([mailing.bodyHtml], extraKeys).length > 0;
    throw fieldError(
      inBody ? "bodyHtml" : "subject",
      `Unknown merge fields: ${unknown.map((key) => `{{${key}}}`).join(", ")}`,
    );
  }
}

/**
 * Starts an existing mailing (a draft, or a scheduled one that is due) in the
 * caller's transaction: snapshots recipients with their merge data, marks
 * suppressed addresses, sets the mailing `sending` and queues delivery.
 */
export async function launchMailing(
  db: DbOrTx,
  ctx: ServiceContext,
  mailing: MailingRow,
  options: LaunchOptions = {},
): Promise<{ recipientCount: number; suppressedCount: number }> {
  requireScope(ctx, "mailings:write");
  if (!mailing.audience) throw fieldError("audience", "Choose who receives the mailing");
  const recipients = await resolveRecipients(db, ctx, mailing.audience);
  const extra = options.recipientMergeData
    ? await options.recipientMergeData(
        db,
        recipients.map((recipient) => recipient.contactId),
      )
    : new Map<string, Record<string, string>>();
  const extraKeys = new Set<string>();
  for (const values of extra.values()) for (const key of Object.keys(values)) extraKeys.add(key);
  checkContent(mailing, extraKeys);
  const sender = await senderFor(db, mailing);
  const person = await senderPerson(db, ctx, mailing);
  const senderData = await senderMergeData(db, person);
  const suppressed = await suppressionsOf(
    db,
    recipients.map((recipient) => recipient.email),
  );
  if (options.requireRecipients && recipients.length - suppressed.size === 0) {
    throw fieldError(
      "audience",
      recipients.length === 0
        ? "The audience has no recipients: no contact you can read has an email address"
        : "Every address in the audience has opted out of mailings",
    );
  }

  const rows = recipients.map((recipient) => {
    const data: Record<string, string> = {
      "contact.firstName": recipient.firstName ?? "",
      "contact.lastName": recipient.lastName ?? "",
      "contact.name": contactName(recipient),
      "contact.email": recipient.email,
      "contact.salutation": recipient.salutation ?? "",
      "organization.name": recipient.organizationName ?? "",
    };
    for (const [key, value] of Object.entries(senderData)) data[key] = value ?? "";
    Object.assign(data, extra.get(recipient.contactId) ?? {});
    const reason = suppressed.get(recipient.email);
    return {
      mailingId: mailing.id,
      contactId: recipient.contactId,
      email: recipient.email,
      mergeData: data,
      status: reason ? ("suppressed" as const) : ("pending" as const),
      lastError: reason ?? null,
    };
  });
  for (let start = 0; start < rows.length; start += 500) {
    await db
      .insert(mailingRecipients)
      .values(rows.slice(start, start + 500))
      .onConflictDoNothing();
  }

  const actor = actorOf(ctx.principal);
  const accountId = sender.account?.id ?? null;
  await db
    .update(mailings)
    .set({
      status: "sending",
      startedAt: new Date(),
      completedAt: null,
      accountId,
      recipientCount: rows.length,
      suppressedCount: suppressed.size,
      sentCount: 0,
      failedCount: 0,
      bouncedCount: 0,
      openedCount: 0,
      clickedCount: 0,
      lastError: null,
      sentByKind: actor.kind === "user" || actor.kind === "api_key" ? actor.kind : "system",
      sentById: actor.id,
      sentByLabel: actor.label,
      updatedAt: new Date(),
    })
    .where(eq(mailings.id, mailing.id));
  await audit(db, ctx, {
    action: "send",
    entityType: "mailing",
    entityId: mailing.id,
    changes: { recipients: rows.length, suppressed: suppressed.size, accountId },
  });

  const pending = await db
    .select({ id: mailingRecipients.id })
    .from(mailingRecipients)
    .where(and(eq(mailingRecipients.mailingId, mailing.id), eq(mailingRecipients.status, "pending")))
    .orderBy(asc(mailingRecipients.email));
  if (pending.length === 0) {
    await completeIfDone(mailing.id, db);
  } else {
    await enqueueDelivery(
      db,
      { id: mailing.id, accountId },
      pending.map((row) => row.id),
      "",
    );
  }
  return { recipientCount: rows.length, suppressedCount: suppressed.size };
}
