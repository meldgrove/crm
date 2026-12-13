import { roleAtLeast } from "@crm/shared/roles";
import { and, count, desc, eq, exists, inArray, isNotNull, isNull, or, sql, type SQL } from "drizzle-orm";
import type {
  EmailDetail,
  EmailListQuery,
  EmailRecipient,
  EmailSummary,
  RecipientSuggestions,
  SendEmail,
  SendEmailResult,
} from "@crm/shared/api/email";
import type { ListResponse } from "@crm/shared/api/common";
import { contactName } from "@crm/shared/format";
import type { DbOrTx } from "../../db/client";
import { contacts, emailAccounts, emailContacts, emails, users } from "../../db/schema";
import { requireRole, requireScope, type ServiceContext } from "../../core/context";
import { readableContact } from "../../access/contacts";
import { requireAccess, visibleWhere } from "../../access/records";
import { getSetting } from "../../core/settings";
import { hasRemoteImages, sanitizeEmailHtml } from "../../core/sanitize";
import { searchCondition } from "../../core/search-text";
import { fieldError, notFound, validationError } from "../../http/errors";
import { queueMessage } from "../../email/outbox";
import { canSend, resolveSender } from "../../email/transport";
import { snippetOf } from "../../email/log";
import {
  mergeDataForAddress,
  mergeDataForContact,
  recipientFieldsUsed,
  renderEmail,
  senderMergeData,
  validateMergeFields,
  type MergeData,
} from "../../email/merge";
import { suppressionsFor } from "../../email/suppression";
import { usableSenderAccount } from "../email-accounts/service";

/**
 * One-to-one email and the email log. The log lists messages linked to
 * contacts the principal can read, plus the principal's own messages; a
 * message is invisible (404) otherwise.
 */

// ---------------------------------------------------------------- access

function isEverything(ctx: ServiceContext) {
  return ctx.principal.kind === "system" || roleAtLeast(ctx.principal.role, "admin");
}

/** SQL condition on `emails`: the principal may see the message. */
export function emailVisibleWhere(ctx: ServiceContext): SQL {
  if (isEverything(ctx)) return sql`true`;
  const linked = exists(
    ctx.db
      .select({ one: sql`1` })
      .from(emailContacts)
      .innerJoin(contacts, eq(contacts.id, emailContacts.contactId))
      .where(and(eq(emailContacts.emailId, emails.id), visibleWhere(ctx, "contact", "read"))),
  );
  return ctx.principal.kind === "user" ? or(linked, eq(emails.userId, ctx.principal.id))! : linked;
}

// ---------------------------------------------------------------- sending

type Resolved = {
  email: string;
  name: string | null;
  contactId: string | null;
  role: "to" | "cc";
};

async function resolveRecipient(
  ctx: ServiceContext,
  recipient: EmailRecipient,
  role: "to" | "cc",
  field: string,
): Promise<Resolved> {
  if ("contactId" in recipient) {
    requireScope(ctx, "contacts:read");
    await requireAccess(ctx, "contact", recipient.contactId, "read");
    const [contact] = await ctx.db
      .select({
        id: contacts.id,
        email: contacts.email,
        firstName: contacts.firstName,
        lastName: contacts.lastName,
      })
      .from(contacts)
      .where(eq(contacts.id, recipient.contactId));
    if (!contact?.email) throw fieldError(field, "This contact has no email address");
    return { email: contact.email, name: contactName(contact) || null, contactId: contact.id, role };
  }
  const email = recipient.email.trim().toLowerCase();
  // Link the address to a contact only when the principal can read it (API keys: with contacts:read).
  const [contact] = await ctx.db
    .select({ id: contacts.id, firstName: contacts.firstName, lastName: contacts.lastName })
    .from(contacts)
    .where(
      and(
        readableContact(ctx.principal),
        or(eq(contacts.email, email), sql`${email} = any(${contacts.additionalEmails})`),
      ),
    )
    .orderBy(sql`${contacts.email} = ${email} desc`, contacts.createdAt)
    .limit(1);
  return {
    email,
    name: recipient.name?.trim() || (contact ? contactName(contact) : null) || null,
    contactId: contact?.id ?? null,
    role,
  };
}

/** The account a message goes out through: the chosen one, else the default of one of the sender's teams. */
async function chooseAccount(ctx: ServiceContext, accountId: string | null | undefined) {
  if (accountId) return { accountId, teamId: (await usableSenderAccount(ctx, accountId)).teamId };
  const teamIds = ctx.principal.kind === "user" ? ctx.principal.teamIds : [];
  if (teamIds.length > 0) {
    const [teamDefault] = await ctx.db
      .select({ id: emailAccounts.id, teamId: emailAccounts.teamId })
      .from(emailAccounts)
      .where(
        and(
          eq(emailAccounts.isActive, true),
          eq(emailAccounts.isDefault, true),
          inArray(emailAccounts.teamId, teamIds),
        ),
      )
      .limit(1);
    if (teamDefault) return { accountId: teamDefault.id, teamId: teamDefault.teamId };
  }
  return { accountId: null, teamId: null };
}

/**
 * Queues an email to contacts or addresses (member or higher; read access to
 * every contact). Merge fields are filled in for a single recipient; the
 * organization's signature is appended. Once sent, the message is stored in
 * the email log and on each linked contact's timeline. An address is linked
 * to a contact the principal can read; API keys without `contacts:read` link
 * none. Suppressed addresses still receive one-to-one mail; the result names
 * them.
 */
export async function sendEmail(ctx: ServiceContext, input: SendEmail): Promise<SendEmailResult> {
  requireRole(ctx, "member");
  requireScope(ctx, "mailings:write");
  const seen = new Set<string>();
  const recipients: Resolved[] = [];
  const all = [
    ...input.to.map((recipient, index) => ({ recipient, role: "to" as const, field: `to.${index}` })),
    ...(input.cc ?? []).map((recipient, index) => ({ recipient, role: "cc" as const, field: `cc.${index}` })),
  ];
  for (const { recipient, role, field } of all) {
    const resolved = await resolveRecipient(ctx, recipient, role, field);
    if (seen.has(resolved.email)) continue;
    seen.add(resolved.email);
    recipients.push(resolved);
  }
  if (!recipients.some((recipient) => recipient.role === "to")) throw fieldError("to", "Add a recipient");
  if (input.templateId) await requireAccess(ctx, "email_template", input.templateId, "read");

  const signature = await getSetting(ctx.db, "emailSignatureHtml");
  const bodyHtml = signature ? `${input.bodyHtml}${signature}` : input.bodyHtml;
  const unknown = validateMergeFields([input.subject, bodyHtml]);
  if (unknown.length > 0) {
    throw fieldError("bodyHtml", `Unknown merge fields: ${unknown.map((key) => `{{${key}}}`).join(", ")}`);
  }
  if (recipientFieldsUsed([input.subject, bodyHtml]).length > 0 && recipients.length > 1) {
    throw fieldError("bodyHtml", "Personal merge fields work only with a single recipient");
  }

  let inReplyTo: string | null = null;
  if (input.inReplyToEmailId) {
    const [original] = await ctx.db
      .select({ messageId: emails.messageId })
      .from(emails)
      .where(and(eq(emails.id, input.inReplyToEmailId), emailVisibleWhere(ctx)));
    if (!original) throw fieldError("inReplyToEmailId", "This email doesn't exist");
    inReplyTo = original.messageId;
  }

  const { accountId, teamId } = await chooseAccount(ctx, input.accountId);
  const sender = await resolveSender(ctx.db, teamId, accountId);
  if (!canSend(sender)) {
    throw validationError(
      { accountId: ["No email account is set up yet"] },
      "No email account is set up yet",
    );
  }
  const user = ctx.principal.kind === "user" ? ctx.principal : null;
  const single = recipients.length === 1 ? recipients[0]! : null;
  let data: MergeData = await senderMergeData(ctx.db, {
    name: user?.name ?? null,
    email: user?.email ?? null,
  });
  if (single) {
    const recipientData = single.contactId
      ? await mergeDataForContact(ctx, single.contactId)
      : mergeDataForAddress(single.email, single.name);
    data = { ...data, ...recipientData };
  }
  const rendered = renderEmail({ subject: input.subject, bodyHtml }, data);
  if (!rendered.subject) throw fieldError("subject", "Enter a subject");
  const suppressed = await suppressionsFor(
    ctx.db,
    recipients.map((recipient) => recipient.email),
  );

  const [first, ...rest] = recipients.filter((recipient) => recipient.role === "to");
  const id = await ctx.db.transaction(async (tx) => {
    // The outbox holds JSON contact links without a foreign key.
    for (const recipient of recipients) {
      if (recipient.contactId) await requireAccess(ctx, "contact", recipient.contactId, "read", tx, true);
    }
    return queueMessage(tx, {
      kind: "one_to_one",
      to: { email: first!.email, name: first!.name },
      toMore: rest.map(({ email, name }) => ({ email, name })),
      cc: recipients
        .filter((recipient) => recipient.role === "cc")
        .map(({ email, name }) => ({ email, name })),
      subject: rendered.subject,
      html: rendered.html,
      text: rendered.text,
      accountId: sender.account?.id ?? null,
      teamId,
      logToTimeline: true,
      contactLinks: recipients
        .filter((recipient) => recipient.contactId)
        .map((recipient) => ({ contactId: recipient.contactId!, role: recipient.role })),
      userId: user?.id ?? null,
      fromName: user?.name ?? null,
      replyTo: sender.account?.replyTo ? null : (user?.email ?? null),
      inReplyTo,
      templateId: input.templateId ?? null,
    });
  });
  return {
    id,
    status: "queued",
    recipients: recipients.map((recipient) => ({
      ...recipient,
      suppressed: suppressed.get(recipient.email) ?? null,
    })),
  };
}

// ---------------------------------------------------------------- the log

const summaryColumns = {
  id: emails.id,
  direction: emails.direction,
  origin: emails.origin,
  status: emails.status,
  subject: emails.subject,
  text: sql<string | null>`left(${emails.bodyText}, 400)`,
  fromEmail: emails.fromEmail,
  fromName: emails.fromName,
  to: emails.to,
  cc: emails.cc,
  occurredAt: emails.occurredAt,
  userId: emails.userId,
  threadId: emails.threadId,
};
type SummaryRow = {
  id: string;
  direction: EmailSummary["direction"];
  origin: EmailSummary["origin"];
  status: EmailSummary["status"];
  subject: string | null;
  text: string | null;
  fromEmail: string;
  fromName: string | null;
  to: EmailSummary["to"];
  cc: EmailSummary["cc"];
  occurredAt: Date;
  userId: string | null;
  threadId: string | null;
};

async function summaries(ctx: ServiceContext, rows: SummaryRow[]): Promise<EmailSummary[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((row) => row.id);
  const linked = await ctx.db
    .select({
      emailId: emailContacts.emailId,
      id: contacts.id,
      firstName: contacts.firstName,
      lastName: contacts.lastName,
    })
    .from(emailContacts)
    .innerJoin(contacts, eq(contacts.id, emailContacts.contactId))
    .where(and(inArray(emailContacts.emailId, ids), visibleWhere(ctx, "contact", "read")));
  const byEmail = new Map<string, { id: string; label: string }[]>();
  for (const row of linked) {
    byEmail.set(row.emailId, [...(byEmail.get(row.emailId) ?? []), { id: row.id, label: contactName(row) }]);
  }
  const userIds = [...new Set(rows.map((row) => row.userId).filter((id): id is string => id !== null))];
  const people = userIds.length
    ? await ctx.db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, userIds))
    : [];
  const names = new Map(people.map((person) => [person.id, person.name]));
  return rows.map((row) => ({
    id: row.id,
    direction: row.direction,
    origin: row.origin,
    status: row.status,
    subject: row.subject,
    snippet: snippetOf(row.text),
    from: { email: row.fromEmail, name: row.fromName },
    to: row.to,
    cc: row.cc,
    occurredAt: row.occurredAt.toISOString(),
    user: row.userId ? { id: row.userId, label: names.get(row.userId) ?? "" } : null,
    contacts: byEmail.get(row.id) ?? [],
    threadId: row.threadId,
  }));
}

export async function listEmails(
  ctx: ServiceContext,
  query: EmailListQuery,
): Promise<ListResponse<EmailSummary>> {
  requireScope(ctx, "contacts:read");
  const conditions: (SQL | undefined)[] = [emailVisibleWhere(ctx)];
  if (query.direction) conditions.push(eq(emails.direction, query.direction));
  if (query.contactId) {
    await requireAccess(ctx, "contact", query.contactId, "read");
    conditions.push(
      exists(
        ctx.db
          .select({ one: sql`1` })
          .from(emailContacts)
          .where(and(eq(emailContacts.emailId, emails.id), eq(emailContacts.contactId, query.contactId))),
      ),
    );
  }
  if (query.q) {
    conditions.push(
      searchCondition(
        sql`crm_fold(concat_ws(' ', ${emails.subject}, ${emails.fromEmail}, ${emails.fromName}, ${emails.to}::text, ${emails.cc}::text))`,
        query.q,
      ),
    );
  }
  const where = and(...conditions);
  const [total] = await ctx.db.select({ count: count() }).from(emails).where(where);
  const rows = await ctx.db
    .select(summaryColumns)
    .from(emails)
    .where(where)
    .orderBy(desc(emails.occurredAt), desc(emails.id))
    .limit(query.pageSize)
    .offset((query.page - 1) * query.pageSize);
  return {
    items: await summaries(ctx, rows),
    total: total?.count ?? 0,
    page: query.page,
    pageSize: query.pageSize,
  };
}

export async function getEmail(
  ctx: ServiceContext,
  id: string,
  options: { remoteImages?: boolean } = {},
): Promise<EmailDetail> {
  requireScope(ctx, "contacts:read");
  const [row] = await ctx.db
    .select()
    .from(emails)
    .where(and(eq(emails.id, id), emailVisibleWhere(ctx)));
  if (!row) throw notFound();
  const [summary] = await summaries(ctx, [{ ...row, text: row.bodyText }]);
  const threadRows = row.threadId
    ? await ctx.db
        .select(summaryColumns)
        .from(emails)
        .where(and(eq(emails.threadId, row.threadId), emailVisibleWhere(ctx)))
        .orderBy(emails.occurredAt, emails.id)
        .limit(200)
    : [];
  const remote = row.bodyHtml ? hasRemoteImages(row.bodyHtml) : false;
  return {
    ...summary!,
    bodyHtml: row.bodyHtml ? sanitizeEmailHtml(row.bodyHtml, { remoteImages: options.remoteImages }) : null,
    bodyText: row.bodyText,
    hasRemoteImages: remote,
    remoteImagesBlocked: remote && !options.remoteImages,
    messageId: row.messageId,
    error: row.error,
    deliveredAt: row.deliveredAt?.toISOString() ?? null,
    openedAt: row.openedAt?.toISOString() ?? null,
    clickedAt: row.clickedAt?.toISOString() ?? null,
    bouncedAt: row.bouncedAt?.toISOString() ?? null,
    thread: threadRows.length > 0 ? await summaries(ctx, threadRows) : [summary!],
  };
}

// ---------------------------------------------------------------- recipients

const EMAIL_ADDRESS = /^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[^\s@<>()",;:]+$/;

/** Contacts with an address the principal can read, by search text or ids, with their suppression. */
export async function recipientSuggestions(
  ctx: ServiceContext,
  query: { q?: string; ids?: string },
): Promise<RecipientSuggestions> {
  requireScope(ctx, "contacts:read");
  const ids = (query.ids ?? "")
    .split(",")
    .map((id) => id.trim())
    .filter((id) => /^[0-9a-f-]{36}$/i.test(id))
    .slice(0, 50);
  const q = query.q?.trim() ?? "";
  if (ids.length === 0 && !q) return { items: [], address: null };
  const search = q ? searchCondition(contacts.searchText, q) : undefined;
  const rows = await ctx.db
    .select({
      id: contacts.id,
      firstName: contacts.firstName,
      lastName: contacts.lastName,
      email: contacts.email,
      emailStatus: contacts.emailStatus,
    })
    .from(contacts)
    .where(
      and(
        visibleWhere(ctx, "contact", "read"),
        isNotNull(contacts.email),
        ids.length > 0 ? inArray(contacts.id, ids) : search,
      ),
    )
    .orderBy(contacts.lastName, contacts.firstName)
    .limit(ids.length > 0 ? 50 : 10);
  const address = EMAIL_ADDRESS.test(q) ? q.toLowerCase() : null;
  const suppressed = await suppressionsFor(ctx.db, [
    ...rows.map((row) => row.email!),
    ...(address ? [address] : []),
  ]);
  return {
    items: rows.map((row) => ({
      contactId: row.id,
      name: contactName(row),
      email: row.email!,
      emailStatus: row.emailStatus,
      suppressed: suppressed.get(row.email!) ?? null,
    })),
    address: address ? { email: address, suppressed: suppressed.get(address) ?? null } : null,
  };
}

/** The contact ids an email is linked to (for other modules' checks). */
export async function linkedContactIds(db: DbOrTx, emailId: string): Promise<string[]> {
  const rows = await db
    .select({ contactId: emailContacts.contactId })
    .from(emailContacts)
    .innerJoin(contacts, eq(contacts.id, emailContacts.contactId))
    .where(and(eq(emailContacts.emailId, emailId), isNull(contacts.deletedAt)));
  return rows.map((row) => row.contactId);
}
