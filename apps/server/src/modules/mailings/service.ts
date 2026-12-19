import { requireMailingsForSend } from "../../core/modules";
import { roleAtLeast } from "@crm/shared/roles";
import { and, asc, count, desc, eq, isNull, lte, or, sql, type SQL } from "drizzle-orm";
import type {
  Mailing,
  MailingAudiencePreview,
  MailingAudiencePreviewInput,
  MailingCreate,
  MailingListQuery,
  MailingPatch,
  MailingPreview,
  MailingPreviewInput,
  MailingRecipient,
  MailingRecipientsQuery,
  MailingRetryResult,
  MailingSendInput,
  MailingSummary,
  MailingTestInput,
  MailingTestResult,
} from "@crm/shared/api/mailings";
import type { ListResponse } from "@crm/shared/api/common";
import { API_SCOPES, type ApiScope } from "@crm/shared/roles";
import { getDb, type Db, type DbOrTx } from "../../db/client";
import { apiKeys, contacts, emailAccounts, mailingRecipients, mailings, teams } from "../../db/schema";
import { requireRole, requireScope, requireUser, type ServiceContext } from "../../core/context";
import { grantCreatorAccess, requireAccess, visibleWhere } from "../../access/records";
import { audit, diff } from "../../core/audit";
import { sanitizeRichText } from "../../core/sanitize";
import { getSettings } from "../../core/settings";
import { searchCondition } from "../../core/search-text";
import { actorOf, type Principal } from "../../auth/principal";
import type { AccessRefusal } from "../../auth/native";
import { checkUserPrincipal } from "../../auth/resolve";
import { apiKeyStatus } from "../../auth/api-keys";
import { AppError, conflict, fieldError, notFound } from "../../http/errors";
import { logger } from "../../logger";
import { queueMessage } from "../../email/outbox";
import { canSend, resolveSender } from "../../email/transport";
import {
  exampleMergeData,
  mergeDataForContact,
  senderMergeData,
  validateMergeFields,
} from "../../email/merge";
import { usableSenderAccount } from "../email-accounts/service";
import { checkAudience, previewAudience } from "./audience";
import { enqueueDelivery, failMailing } from "./delivery";
import { toMailingDtos, type MailingRow } from "./dto";
import { buildMessage } from "./render";
import { accountForRetry, checkContent, launchMailing, senderFor } from "./start";
import { maySendMailings, requireMailingSender } from "./permissions";

/**
 * Mailings: drafts (members), sending and scheduling (managers), progress and
 * recipients. Access follows the sharing rule for `mailing`. Content changes
 * only while a mailing is a draft; a scheduled mailing goes back to draft
 * when its schedule is cancelled.
 */

async function loadRow(db: DbOrTx, id: string, lock = false): Promise<MailingRow> {
  const query = db.select().from(mailings).where(eq(mailings.id, id));
  const [row] = lock ? await query.for("update") : await query;
  if (!row || row.deletedAt) throw notFound();
  return row;
}

/** Refuses when the locked mailing is not the version the person saw (optional, see `expectedUpdatedAt`). */
function checkVersion(row: MailingRow, expectedUpdatedAt: string | undefined) {
  if (expectedUpdatedAt === undefined) return;
  if (new Date(expectedUpdatedAt).getTime() !== row.updatedAt.getTime()) {
    throw conflict("This mailing was changed by someone else. Reload it and try again.");
  }
}

async function checkTeam(ctx: ServiceContext, teamId: string | null | undefined) {
  if (!teamId) return;
  const [team] = await ctx.db.select({ id: teams.id }).from(teams).where(eq(teams.id, teamId));
  const principal = ctx.principal;
  const allowed =
    team &&
    (principal.kind === "system" ||
      roleAtLeast(principal.role, "admin") ||
      principal.role === "manager" ||
      (principal.kind === "user" && principal.teamIds.includes(teamId)));
  if (!allowed) throw fieldError("teamId", "Choose one of your teams");
}

/** Checks the references of a draft's fields (template, account, audience, team). */
async function checkDraftInput(ctx: ServiceContext, input: MailingPatch) {
  if (input.templateId) {
    try {
      await requireAccess(ctx, "email_template", input.templateId, "read");
    } catch {
      throw fieldError("templateId", "This template doesn't exist");
    }
  }
  if (input.accountId) await usableSenderAccount(ctx, input.accountId);
  if (input.audience) await checkAudience(ctx, input.audience);
  if (input.teamId !== undefined) await checkTeam(ctx, input.teamId);
}

async function dto(ctx: ServiceContext, id: string): Promise<Mailing> {
  return (await toMailingDtos(ctx, [await loadRow(ctx.db, id)], { body: true }))[0]!;
}

// ---------------------------------------------------------------- reads

export async function listMailings(
  ctx: ServiceContext,
  query: MailingListQuery,
): Promise<ListResponse<MailingSummary>> {
  requireScope(ctx, "mailings:read");
  const conditions: (SQL | undefined)[] = [visibleWhere(ctx, "mailing", "read")];
  if (query.status) conditions.push(eq(mailings.status, query.status));
  if (query.q) {
    conditions.push(
      searchCondition(
        sql`coalesce(crm_fold(concat_ws(' ', ${mailings.name}, ${mailings.subject})), '')`,
        query.q,
      ),
    );
  }
  const where = and(...conditions);
  const [total] = await ctx.db.select({ count: count() }).from(mailings).where(where);
  const rows = await ctx.db
    .select()
    .from(mailings)
    .where(where)
    .orderBy(desc(mailings.createdAt), asc(mailings.id))
    .limit(query.pageSize)
    .offset((query.page - 1) * query.pageSize);
  return {
    items: await toMailingDtos(ctx, rows),
    total: total?.count ?? 0,
    page: query.page,
    pageSize: query.pageSize,
  };
}

export async function getMailing(ctx: ServiceContext, id: string): Promise<Mailing> {
  requireScope(ctx, "mailings:read");
  await requireAccess(ctx, "mailing", id, "read");
  return dto(ctx, id);
}

/** Recipients whose contact the principal can read (everyone for administrators), paged. */
export async function listRecipients(
  ctx: ServiceContext,
  id: string,
  query: MailingRecipientsQuery,
): Promise<ListResponse<MailingRecipient>> {
  requireScope(ctx, "mailings:read");
  requireScope(ctx, "contacts:read");
  await requireAccess(ctx, "mailing", id, "read");
  const everything = ctx.principal.kind === "system" || roleAtLeast(ctx.principal.role, "admin");
  const conditions: (SQL | undefined)[] = [eq(mailingRecipients.mailingId, id)];
  if (!everything) {
    conditions.push(
      sql`exists (select 1 from ${contacts} where ${contacts.id} = ${mailingRecipients.contactId} and ${visibleWhere(ctx, "contact", "read")!})`,
    );
  }
  if (query.status) conditions.push(eq(mailingRecipients.status, query.status));
  if (query.q) {
    conditions.push(
      searchCondition(
        sql`crm_fold(${mailingRecipients.email} || ' ' || coalesce(${mailingRecipients.mergeData} ->> 'contact.name', ''))`,
        query.q,
      ),
    );
  }
  const where = and(...conditions);
  const [total] = await ctx.db.select({ count: count() }).from(mailingRecipients).where(where);
  const rows = await ctx.db
    .select()
    .from(mailingRecipients)
    .where(where)
    .orderBy(
      sql`lower(coalesce(nullif(${mailingRecipients.mergeData} ->> 'contact.name', ''), ${mailingRecipients.email}))`,
      asc(mailingRecipients.id),
    )
    .limit(query.pageSize)
    .offset((query.page - 1) * query.pageSize);
  return {
    items: rows.map((row) => ({
      id: row.id,
      contactId: row.contactId,
      name: row.mergeData["contact.name"] || row.email,
      email: row.email,
      status: row.status,
      attempts: row.attempts,
      lastError: row.lastError,
      emailId: row.emailId,
      sentAt: row.sentAt?.toISOString() ?? null,
      openedAt: row.openedAt?.toISOString() ?? null,
      clickedAt: row.clickedAt?.toISOString() ?? null,
      bouncedAt: row.bouncedAt?.toISOString() ?? null,
    })),
    total: total?.count ?? 0,
    page: query.page,
    pageSize: query.pageSize,
  };
}

export async function audiencePreview(
  ctx: ServiceContext,
  id: string,
  input: MailingAudiencePreviewInput,
): Promise<MailingAudiencePreview> {
  requireScope(ctx, "mailings:read");
  await requireAccess(ctx, "mailing", id, "read");
  const row = await loadRow(ctx.db, id);
  const audience = input.audience !== undefined ? input.audience : row.audience;
  return previewAudience(ctx.db, ctx, audience);
}

/** Renders a subject and body like a mailing message: for a contact, or with example values. */
export async function previewMailing(
  ctx: ServiceContext,
  input: MailingPreviewInput,
): Promise<MailingPreview> {
  requireScope(ctx, "mailings:read");
  let data = exampleMergeData();
  let sample = true;
  if (input.contactId) {
    requireScope(ctx, "contacts:read");
    await requireAccess(ctx, "contact", input.contactId, "read");
    const contactData = await mergeDataForContact(ctx, input.contactId);
    if (!contactData) throw notFound();
    data = { ...data, ...contactData };
    sample = false;
  }
  const principal = ctx.principal;
  data = {
    ...data,
    ...(await senderMergeData(ctx.db, {
      name: principal.kind === "user" ? principal.name : null,
      email: principal.kind === "user" ? principal.email : null,
    })),
  };
  const settings = await getSettings(ctx.db);
  const message = buildMessage(
    {
      subject: input.subject,
      bodyHtml: sanitizeRichText(input.bodyHtml),
      trackOpens: false,
      trackClicks: false,
    },
    data,
    {
      organizationName: settings.organizationName,
      locale: settings.defaultLocale,
    },
  );
  return {
    subject: message.subject,
    html: message.html,
    text: message.text,
    unknownFields: validateMergeFields([input.subject, input.bodyHtml]),
    sample,
  };
}

// ---------------------------------------------------------------- drafts

export async function createMailing(ctx: ServiceContext, input: MailingCreate): Promise<Mailing> {
  requireRole(ctx, "member");
  requireScope(ctx, "mailings:write");
  await checkDraftInput(ctx, input);
  const id = await ctx.db.transaction(async (tx) => {
    const [row] = await tx
      .insert(mailings)
      .values({
        name: input.name,
        subject: input.subject ?? "",
        bodyHtml: sanitizeRichText(input.bodyHtml ?? ""),
        templateId: input.templateId ?? null,
        accountId: input.accountId ?? null,
        audience: input.audience ?? null,
        trackOpens: input.trackOpens ?? false,
        trackClicks: input.trackClicks ?? false,
        ownerId: ctx.principal.kind === "user" ? ctx.principal.id : null,
        teamId: input.teamId ?? null,
      })
      .returning();
    await grantCreatorAccess(tx, ctx, "mailing", row!.id);
    await audit(tx, ctx, {
      action: "create",
      entityType: "mailing",
      entityId: row!.id,
      changes: { name: row!.name, subject: row!.subject, teamId: row!.teamId },
    });
    return row!.id;
  });
  return dto(ctx, id);
}

const CONTENT_FIELDS = [
  "subject",
  "bodyHtml",
  "templateId",
  "accountId",
  "audience",
  "trackOpens",
  "trackClicks",
] as const satisfies readonly (keyof MailingPatch)[];

export async function updateMailing(ctx: ServiceContext, id: string, input: MailingPatch): Promise<Mailing> {
  requireScope(ctx, "mailings:write");
  await requireAccess(ctx, "mailing", id, input.teamId !== undefined ? "manage" : "write");
  await checkDraftInput(ctx, input);
  await ctx.db.transaction(async (tx) => {
    const before = await loadRow(tx, id, true);
    const changesContent = CONTENT_FIELDS.some((field) => input[field] !== undefined);
    if (changesContent && before.status !== "draft") {
      throw conflict(
        before.status === "scheduled"
          ? "Cancel the schedule before changing the mailing"
          : "Only drafts can be changed",
      );
    }
    checkVersion(before, input.expectedUpdatedAt);
    const changes = {
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.subject !== undefined ? { subject: input.subject } : {}),
      ...(input.bodyHtml !== undefined ? { bodyHtml: sanitizeRichText(input.bodyHtml) } : {}),
      ...(input.templateId !== undefined ? { templateId: input.templateId } : {}),
      ...(input.accountId !== undefined ? { accountId: input.accountId } : {}),
      ...(input.audience !== undefined ? { audience: input.audience } : {}),
      ...(input.trackOpens !== undefined ? { trackOpens: input.trackOpens } : {}),
      ...(input.trackClicks !== undefined ? { trackClicks: input.trackClicks } : {}),
      ...(input.teamId !== undefined ? { teamId: input.teamId } : {}),
    };
    await tx
      .update(mailings)
      .set({ ...changes, updatedAt: new Date() })
      .where(eq(mailings.id, id));
    const { bodyHtml: _body, ...comparable } = changes;
    const changed = diff(before, comparable);
    if (changes.bodyHtml !== undefined && changes.bodyHtml !== before.bodyHtml) changed.bodyHtml = ["…", "…"];
    if (Object.keys(changed).length > 0) {
      await audit(tx, ctx, { action: "update", entityType: "mailing", entityId: id, changes: changed });
    }
  });
  return dto(ctx, id);
}

export async function deleteMailing(ctx: ServiceContext, id: string): Promise<void> {
  requireScope(ctx, "mailings:write");
  await requireAccess(ctx, "mailing", id, "manage");
  await ctx.db.transaction(async (tx) => {
    const row = await loadRow(tx, id, true);
    if (row.status === "scheduled" || row.status === "sending") {
      throw conflict("Cancel the mailing before deleting it");
    }
    await tx
      .update(mailings)
      .set({ deletedAt: new Date(), updatedAt: new Date() })
      .where(eq(mailings.id, id));
    await audit(tx, ctx, { action: "delete", entityType: "mailing", entityId: id });
  });
}

// ---------------------------------------------------------------- test copy

/** The account for a test copy: the mailing's own when usable, else the default one. */
async function testSender(ctx: ServiceContext, row: MailingRow) {
  if (row.accountId) {
    const [account] = await ctx.db
      .select({ id: emailAccounts.id, isActive: emailAccounts.isActive })
      .from(emailAccounts)
      .where(eq(emailAccounts.id, row.accountId));
    if (account?.isActive) return { accountId: account.id, teamId: row.teamId };
  }
  const sender = await resolveSender(ctx.db, row.teamId, null);
  if (!canSend(sender)) throw fieldError("accountId", "No email account is set up yet");
  return { accountId: sender.account?.id ?? null, teamId: row.teamId };
}

/**
 * Sends one copy of a mailing to the signed-in person: subject marked
 * `[Test]`, merge fields for a chosen contact or with example values, an
 * unsubscribe link that does nothing, no tracking.
 */
export async function sendTest(
  ctx: ServiceContext,
  id: string,
  input: MailingTestInput,
): Promise<MailingTestResult> {
  const user = requireUser(ctx);
  requireRole(ctx, "member");
  requireScope(ctx, "mailings:write");
  await requireAccess(ctx, "mailing", id, "read");
  const row = await loadRow(ctx.db, id);
  checkContent(row);
  const preview = await previewMailing(ctx, {
    subject: row.subject,
    bodyHtml: row.bodyHtml,
    contactId: input.contactId,
  });
  const { accountId, teamId } = await testSender(ctx, row);
  await ctx.db.transaction(async (tx) => {
    await queueMessage(tx, {
      kind: "mailing_test",
      to: { email: user.email, name: user.name },
      subject: `[Test] ${preview.subject}`,
      html: preview.html,
      text: preview.text,
      accountId,
      teamId,
      userId: user.id,
      headers: { "X-Mailing-Test": "true" },
    });
    await audit(tx, ctx, {
      action: "test",
      entityType: "mailing",
      entityId: id,
      changes: { to: user.email },
    });
  });
  return { ok: true, to: user.email };
}

// ---------------------------------------------------------------- sending

const MAX_SCHEDULE_AHEAD_MS = 366 * 86_400_000;

/**
 * Sends a draft now, or schedules it (managers; write access). Content, merge
 * fields and the audience are checked first; an audience without deliverable
 * recipients is refused.
 */
export async function sendMailing(
  ctx: ServiceContext,
  id: string,
  input: MailingSendInput,
): Promise<Mailing> {
  requireMailingSender(ctx);
  await requireAccess(ctx, "mailing", id, "write");
  const scheduledAt = input.scheduledAt ? new Date(input.scheduledAt) : null;
  if (scheduledAt) {
    if (scheduledAt.getTime() <= Date.now()) throw fieldError("scheduledAt", "Choose a time in the future");
    if (scheduledAt.getTime() > Date.now() + MAX_SCHEDULE_AHEAD_MS) {
      throw fieldError("scheduledAt", "Choose a time within the next year");
    }
  }
  await ctx.db.transaction(async (tx) => {
    await requireMailingsForSend(tx);
    const row = await loadRow(tx, id, true);
    if (row.status !== "draft") throw conflict("Only drafts can be sent");
    checkVersion(row, input.expectedUpdatedAt);
    if (!scheduledAt) {
      await launchMailing(tx, ctx, row, { requireRecipients: true });
      return;
    }
    checkContent(row);
    if (!row.audience) throw fieldError("audience", "Choose who receives the mailing");
    // Checked again at the start; better refused now than when it is due.
    await senderFor(tx, ctx, row);
    const preview = await previewAudience(tx, ctx, row.audience);
    if (preview.recipients === 0) throw fieldError("audience", "The audience has no recipients");
    const actor = actorOf(ctx.principal);
    await tx
      .update(mailings)
      .set({
        status: "scheduled",
        scheduledAt,
        nextAttemptAt: null,
        lastError: null,
        sentByKind: actor.kind === "user" || actor.kind === "api_key" ? actor.kind : "system",
        sentById: actor.id,
        sentByLabel: actor.label,
        updatedAt: new Date(),
      })
      .where(eq(mailings.id, id));
    await audit(tx, ctx, {
      action: "schedule",
      entityType: "mailing",
      entityId: id,
      changes: { scheduledAt: scheduledAt.toISOString() },
    });
  });
  return dto(ctx, id);
}

/**
 * Cancels a mailing (managers): a scheduled mailing goes back to draft; a
 * sending one stops: its pending recipients become `cancelled` (messages
 * already handed to the mail server stay sent) and the mailing `cancelled`.
 */
export async function cancelMailing(ctx: ServiceContext, id: string): Promise<Mailing> {
  requireRole(ctx, "manager");
  requireScope(ctx, "mailings:write");
  await requireAccess(ctx, "mailing", id, "write");
  await ctx.db.transaction(async (tx) => {
    const row = await loadRow(tx, id, true);
    if (row.status === "scheduled") {
      await tx
        .update(mailings)
        .set({
          status: "draft",
          scheduledAt: null,
          lastError: null,
          sentByKind: null,
          sentById: null,
          sentByLabel: null,
          updatedAt: new Date(),
        })
        .where(eq(mailings.id, id));
      await audit(tx, ctx, { action: "unschedule", entityType: "mailing", entityId: id });
      return;
    }
    if (row.status !== "sending") throw conflict("Only scheduled or sending mailings can be cancelled");
    const cancelled = await tx
      .update(mailingRecipients)
      .set({ status: "cancelled", updatedAt: new Date() })
      .where(and(eq(mailingRecipients.mailingId, id), eq(mailingRecipients.status, "pending")))
      .returning({ id: mailingRecipients.id });
    await tx
      .update(mailings)
      .set({ status: "cancelled", completedAt: new Date(), updatedAt: new Date() })
      .where(eq(mailings.id, id));
    await audit(tx, ctx, {
      action: "cancel",
      entityType: "mailing",
      entityId: id,
      changes: { cancelled: cancelled.length },
    });
  });
  return dto(ctx, id);
}

/**
 * Makes a mailing that failed before it started a draft again (managers), so
 * it can be corrected and sent. One that started keeps its report: there,
 * `retryFailed` sends to the failed recipients again.
 */
export async function backToDraft(ctx: ServiceContext, id: string): Promise<Mailing> {
  requireRole(ctx, "manager");
  requireScope(ctx, "mailings:write");
  await requireAccess(ctx, "mailing", id, "write");
  await ctx.db.transaction(async (tx) => {
    const row = await loadRow(tx, id, true);
    if (row.status !== "failed" || row.startedAt) {
      throw conflict("Only a mailing that failed before it started can go back to draft");
    }
    await tx
      .update(mailings)
      .set({
        status: "draft",
        scheduledAt: null,
        completedAt: null,
        lastError: null,
        sentByKind: null,
        sentById: null,
        sentByLabel: null,
        updatedAt: new Date(),
      })
      .where(eq(mailings.id, id));
    await audit(tx, ctx, { action: "unschedule", entityType: "mailing", entityId: id });
  });
  return dto(ctx, id);
}

/** Queues the `failed` recipients again (managers). `unknown` ones are never retried. */
export async function retryFailed(ctx: ServiceContext, id: string): Promise<MailingRetryResult> {
  requireRole(ctx, "manager");
  requireScope(ctx, "mailings:write");
  await requireAccess(ctx, "mailing", id, "write");
  return ctx.db.transaction(async (tx) => {
    await requireMailingsForSend(tx);
    const row = await loadRow(tx, id, true);
    if (!["sending", "sent", "failed"].includes(row.status)) {
      throw conflict("Only sent or failed mailings can be retried");
    }
    if (!row.startedAt) throw conflict("This mailing never started");
    const requeued = await tx
      .update(mailingRecipients)
      .set({ status: "pending", lastError: null, attempts: 0, updatedAt: new Date() })
      .where(and(eq(mailingRecipients.mailingId, id), eq(mailingRecipients.status, "failed")))
      .returning({ id: mailingRecipients.id, email: mailingRecipients.email });
    if (requeued.length === 0) return { requeued: 0 };
    const accountId = await accountForRetry(tx, ctx, row);
    await tx
      .update(mailings)
      .set({
        status: "sending",
        accountId,
        completedAt: null,
        lastError: null,
        failedCount: sql`greatest(${mailings.failedCount} - ${requeued.length}, 0)`,
        updatedAt: new Date(),
      })
      .where(eq(mailings.id, id));
    const ordered = [...requeued]
      .sort((a, b) => a.email.localeCompare(b.email))
      .map((recipient) => recipient.id);
    await enqueueDelivery(tx, { id, accountId }, ordered, `retry-${Date.now()}-`);
    await audit(tx, ctx, {
      action: "retry",
      entityType: "mailing",
      entityId: id,
      changes: { requeued: requeued.length },
    });
    return { requeued: requeued.length };
  });
}

// ---------------------------------------------------------------- scheduled starts

/** A due mailing that has to wait is tried again after this time, … */
const RETRY_START_MS = 5 * 60_000;
/** … until this long after it was due. */
const START_WITHIN_MS = 24 * 3_600_000;

const WAITING = {
  expired:
    "Not started yet: the access of the person who scheduled this mailing has to be confirmed. It starts after they sign in to the CRM again.",
  unknown:
    "Not started yet: the access of the person who scheduled this mailing could not be checked. The CRM tries again every few minutes.",
};
const GAVE_UP = {
  expired:
    "Not started: the person who scheduled this mailing did not sign in to the CRM again within 24 hours.",
  unknown:
    "Not started: the access of the person who scheduled this mailing could not be checked for 24 hours.",
};

/**
 * The principal who scheduled a mailing, if it still may send: active, manager
 * or higher. Otherwise the reason why not.
 */
async function schedulerOf(row: MailingRow): Promise<Principal | { refused: AccessRefusal }> {
  const db = getDb();
  let principal: Principal | null = null;
  if (row.sentByKind === "user" && row.sentById) {
    const person = await checkUserPrincipal(db, row.sentById);
    if ("refused" in person) return person;
    principal = person;
  } else if (row.sentByKind === "api_key" && row.sentById) {
    const [key] = await db.select().from(apiKeys).where(eq(apiKeys.id, row.sentById));
    if (key && apiKeyStatus(key) === "active") {
      const known = new Set<string>(API_SCOPES);
      principal = {
        kind: "api_key",
        id: key.id,
        role: key.role,
        name: key.name,
        scopes: key.scopes.filter((scope): scope is ApiScope => known.has(scope)),
      };
    }
  }
  return principal && maySendMailings(principal) ? principal : { refused: "denied" };
}

/** Scheduled mailings to start now: due, and not waiting for their next attempt. */
function startable() {
  const now = new Date();
  return and(
    eq(mailings.status, "scheduled"),
    lte(mailings.scheduledAt, now),
    or(isNull(mailings.nextAttemptAt), lte(mailings.nextAttemptAt, now)),
    isNull(mailings.deletedAt),
  );
}

/**
 * Starts one due scheduled mailing as the person who scheduled it; failures
 * are recorded on the mailing. While that person's access can't be confirmed
 * the mailing stays scheduled and is tried again for 24 hours; nothing is sent
 * on rights that have expired.
 */
export async function startScheduled(id: string): Promise<void> {
  const [due] = await getDb()
    .select()
    .from(mailings)
    .where(and(eq(mailings.id, id), startable()));
  if (!due) return;
  // Before the transaction: IAM can take seconds to answer.
  const principal = await schedulerOf(due);
  await getDb().transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(mailings)
      .where(and(eq(mailings.id, id), startable()))
      .for("update", { skipLocked: true });
    // Somebody else scheduled it meanwhile: the next run checks them.
    if (!row || row.sentById !== due.sentById || row.sentByKind !== due.sentByKind) return;
    if ("refused" in principal) {
      const { refused } = principal;
      if (refused === "denied") {
        await failMailing(tx, row, "The person who scheduled this mailing can no longer send it.");
      } else if (row.nextAttemptAt && row.scheduledAt!.getTime() + START_WITHIN_MS <= Date.now()) {
        await failMailing(tx, row, GAVE_UP[refused]);
      } else {
        logger.warn({ mailingId: id, access: refused }, "scheduled mailing waits");
        await tx
          .update(mailings)
          .set({ nextAttemptAt: new Date(Date.now() + RETRY_START_MS), lastError: WAITING[refused] })
          .where(eq(mailings.id, id));
      }
      return;
    }
    const ctx: ServiceContext = { db: tx as unknown as Db, principal };
    try {
      await tx.transaction((inner) => launchMailing(inner, ctx, row, { requireRecipients: true }));
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
      logger.warn({ mailingId: id, code: error.code }, "scheduled mailing could not start");
      await failMailing(tx, row, error.message);
    }
  });
}

/** Every minute: starts the scheduled mailings that are due. */
export async function startDueMailings(): Promise<number> {
  const due = await getDb()
    .select({ id: mailings.id })
    .from(mailings)
    .where(startable())
    // The longest without an attempt first, so waiting ones never hold up the others.
    .orderBy(sql`coalesce(${mailings.nextAttemptAt}, ${mailings.scheduledAt})`)
    .limit(50);
  for (const { id } of due) await startScheduled(id);
  return due.length;
}
