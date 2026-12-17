import { and, eq, isNull, or, sql } from "drizzle-orm";
import type { DNSResolver } from "mailauth";
import type { Actor } from "@crm/shared/attribution";
import { getDb, type DbOrTx } from "../../db/client";
import { contacts, emailAccounts, emails, inboundMessages, users } from "../../db/schema";
import { getSetting } from "../../core/settings";
import { htmlToText, sanitizeEmailHtml } from "../../core/sanitize";
import { intakeContact } from "../../modules/contacts/intake";
import { logger } from "../../logger";
import { recordEmail } from "../log";
import { authenticateSender } from "./authenticate";
import { classifyMessage, isPersonAddress, namesFrom, ownDomainsOf, type Participant } from "./classify";
import { domainOf, messageIdHash, parseMessage, type ParsedMessage } from "./mime";

/**
 * Processing of one received message (task `email.process-inbound`):
 * parse, de-duplicate by Message-ID, require sender authentication, decide
 * whose mail it is (classify.ts), match or create contacts, and record it in
 * the email log with thread, contact links and timeline entries.
 *
 * The outcome is kept on the inbound row: `processed`, `ignored` with a
 * reason (`duplicate`, `sender_not_authenticated`, `no_user`,
 * `internal_only`, `no_contact`, …) or `failed`. The raw message is dropped
 * once the outcome is final, except for failures.
 */
export type InboundOutcome =
  | { status: "processed"; emailId: string }
  | { status: "ignored"; reason: string }
  | { status: "failed"; reason: string };

/**
 * People of one message who are matched or created as contacts. Anyone can
 * send a mail that lists thousands of made-up addresses; each would become a
 * contact with its own lock, history and webhook, all in one transaction.
 */
export const MAX_PARTICIPANTS = 100;

const LOGGING_ACTOR: Actor = { kind: "system", id: null, label: "Email logging" };

async function finish(db: DbOrTx, inboundId: string, outcome: InboundOutcome) {
  await db
    .update(inboundMessages)
    .set({
      status: outcome.status,
      reason: outcome.status === "processed" ? null : outcome.reason,
      emailId: outcome.status === "processed" ? outcome.emailId : null,
      processedAt: new Date(),
      ...(outcome.status === "failed" ? {} : { raw: null }),
    })
    .where(eq(inboundMessages.id, inboundId));
}

async function findContact(db: DbOrTx, email: string): Promise<string | null> {
  const [row] = await db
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
  return row?.id ?? null;
}

/** The message date, unless it is implausible (then the time it was received). */
function occurredAt(parsed: ParsedMessage, receivedAt: Date): Date {
  const date = parsed.date;
  if (!date) return receivedAt;
  const earliest = receivedAt.getTime() - 5 * 365 * 86_400_000;
  const latest = receivedAt.getTime() + 86_400_000;
  return date.getTime() < earliest || date.getTime() > latest ? receivedAt : date;
}

export type ProcessOptions = {
  /** DNS lookups for DKIM keys (tests stub it). */
  resolver?: DNSResolver;
  /** The job's last attempt: a temporary failure becomes final. */
  lastAttempt?: boolean;
};

export async function processInbound(
  inboundId: string,
  options: ProcessOptions = {},
): Promise<InboundOutcome | null> {
  const db = getDb();
  const [row] = await db.select().from(inboundMessages).where(eq(inboundMessages.id, inboundId));
  if (!row || row.status !== "pending") return null;
  const log = (outcome: InboundOutcome, extra: Record<string, unknown> = {}) => {
    logger.info(
      {
        inboundId,
        accountId: row.accountId,
        status: outcome.status,
        reason: "reason" in outcome ? outcome.reason : undefined,
        ...extra,
      },
      "inbound email processed",
    );
    return outcome;
  };
  const end = async (outcome: InboundOutcome, extra?: Record<string, unknown>) => {
    await finish(db, inboundId, outcome);
    return log(outcome, extra);
  };
  if (!row.raw) return end({ status: "failed", reason: "no_content" });

  const [account] = row.accountId
    ? await db.select().from(emailAccounts).where(eq(emailAccounts.id, row.accountId))
    : [];
  let parsed: ParsedMessage;
  try {
    parsed = await parseMessage(row.raw);
  } catch {
    return end({ status: "ignored", reason: "unparseable" });
  }
  if (!parsed.from || parsed.multipleFrom) return end({ status: "ignored", reason: "no_sender" });
  if (parsed.messageId && (await emailExists(db, parsed.messageId))) {
    return end({ status: "ignored", reason: "duplicate" });
  }

  const verdict = await authenticateSender(row.raw, {
    from: parsed.from.email,
    trustedAuthservId: account?.trustedAuthservId,
    resolver: options.resolver,
    now: row.receivedAt,
  });
  if (verdict.result === "temperror") {
    if (options.lastAttempt) return end({ status: "failed", reason: "authentication_unavailable" });
    throw new Error("A DKIM key lookup failed; sender authentication is retried later");
  }
  if (verdict.result !== "pass") {
    return end(
      { status: "ignored", reason: "sender_not_authenticated" },
      { fromDomain: verdict.fromDomain, dkim: verdict.dkim },
    );
  }

  const people = await db.select({ id: users.id, email: users.email, isActive: users.isActive }).from(users);
  const activeUsers = new Map(
    people.filter((user) => user.isActive).map((user) => [user.email.toLowerCase(), user.id]),
  );
  const ignoredAddresses = new Set(
    [account?.fromEmail, account?.replyTo, account?.imapUser]
      .filter((value): value is string => Boolean(value && value.includes("@")))
      .map((value) => value.toLowerCase()),
  );
  const ownDomains = ownDomainsOf(people.map((user) => user.email));
  const classification = classifyMessage({
    from: parsed.from,
    to: parsed.to,
    cc: parsed.cc,
    users: activeUsers,
    ownDomains,
    ignoredAddresses,
  });
  if (classification.kind === "ignored") return end({ status: "ignored", reason: classification.reason });

  const outcome = await db.transaction(async (tx): Promise<InboundOutcome> => {
    const hash = messageIdHash(parsed.messageId);
    if (hash) {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`inbound-message:${hash}`}))`);
      if (await emailExists(tx, parsed.messageId!)) return { status: "ignored", reason: "duplicate" };
    }
    const [user] = await tx
      .select({ id: users.id, name: users.name, email: users.email })
      .from(users)
      .where(eq(users.id, classification.userId));
    if (!user) return { status: "ignored", reason: "no_user" };
    const createContacts = await getSetting(tx, "createContactsFromEmail");
    const links: { contactId: string; role: Participant["role"] }[] = [];
    for (const participant of classification.externals.slice(0, MAX_PARTICIPANTS)) {
      const domain = domainOf(participant.email) ?? "";
      const mayCreate = createContacts && !ownDomains.has(domain) && isPersonAddress(participant.email);
      const contactId = mayCreate
        ? (
            await intakeContact(
              tx,
              {
                email: participant.email,
                ...namesFrom(participant.name),
                ownerId: user.id,
                source: "email",
                autoCreated: true,
              },
              LOGGING_ACTOR,
            )
          ).contactId
        : await findContact(tx, participant.email);
      if (contactId) links.push({ contactId, role: participant.role });
    }
    if (links.length === 0) return { status: "ignored", reason: "no_contact" };

    const html = parsed.html ? sanitizeEmailHtml(parsed.html, { remoteImages: true }) : null;
    const text = parsed.text ?? (parsed.html ? htmlToText(parsed.html) : null);
    const outbound = classification.kind === "outbound";
    const emailId = await recordEmail(tx, {
      direction: outbound ? "outbound" : "inbound",
      origin: "logged",
      status: outbound ? "sent" : "received",
      messageId: parsed.messageId,
      inReplyTo: parsed.inReplyTo,
      references: parsed.references,
      from: parsed.from!,
      to: parsed.to,
      cc: parsed.cc,
      subject: parsed.subject,
      bodyText: text,
      bodyHtml: html || null,
      occurredAt: occurredAt(parsed, row.receivedAt),
      userId: user.id,
      accountId: account?.id ?? null,
      teamId: account?.teamId ?? null,
      contacts: links,
      actor: { kind: "user", id: user.id, label: user.name },
    });
    const result: InboundOutcome = { status: "processed", emailId };
    await finish(tx, inboundId, result);
    return result;
  });
  if (outcome.status !== "processed") return end(outcome);
  return log(outcome, { method: verdict.method });
}

async function emailExists(db: DbOrTx, messageId: string): Promise<boolean> {
  const [existing] = await db
    .select({ id: emails.id })
    .from(emails)
    .where(eq(emails.messageId, messageId))
    .limit(1);
  return Boolean(existing);
}

/** Marks a message failed after its last attempt threw. */
export async function failInbound(inboundId: string, error: unknown) {
  const db = getDb();
  const [row] = await db
    .update(inboundMessages)
    .set({ status: "failed", reason: "processing_error", processedAt: new Date() })
    .where(and(eq(inboundMessages.id, inboundId), eq(inboundMessages.status, "pending")))
    .returning({ accountId: inboundMessages.accountId });
  if (row?.accountId) {
    await db
      .update(emailAccounts)
      .set({ lastInboundError: "A received message could not be processed" })
      .where(eq(emailAccounts.id, row.accountId));
  }
  logger.error({ inboundId, err: error }, "inbound email failed");
}
