import { roleAtLeast } from "@crm/shared/roles";
import { and, asc, eq, inArray, isNull, ne, or, sql } from "drizzle-orm";
import type {
  EmailAccount as EmailAccountDto,
  EmailAccountCreate,
  EmailAccountPatch,
  EmailAccountTestResult,
  InboundSecret,
  SenderAccount,
} from "@crm/shared/api/email-accounts";
import type { DbOrTx } from "../../db/client";
import { emailAccounts, mailings, teams } from "../../db/schema";
import {
  requireSuperadminOrOperator,
  requireRole,
  requireScope,
  type AdminContext,
  type ServiceContext,
} from "../../core/context";
import { audit } from "../../core/audit";
import { encryptSecret, randomToken, safeEqual, sha256 } from "../../core/crypto";
import { conflict, fieldError, notFound } from "../../http/errors";
import { config } from "../../config";
import { accountSender, type EmailAccount } from "../../email/transport";
import { sendTestMessage, testRecipient, type TestRecipient } from "../../email/test-message";
import { isOperator } from "../../auth/principal";
import { failureWithCode } from "../../email/errors";
import { testImap, type ImapConnector } from "../../email/inbound/imap";

/**
 * Email accounts (Admin → Email accounts): SMTP for sending, IMAP or the
 * inbound webhook for logging. Administrators only; passwords and the inbound
 * secret are write-only. One default account per team and one for the whole
 * organization.
 */
type Row = EmailAccount;

const iso = (value: Date | null) => (value ? value.toISOString() : null);

export function inboundUrls(accountId: string) {
  const base = config().APP_URL;
  return {
    inboundUrl: `${base}/api/v1/inbound-email/${accountId}`,
    eventsUrl: `${base}/api/v1/email-events/${accountId}`,
  };
}

async function teamNames(db: DbOrTx, ids: (string | null)[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids.filter((id): id is string => id !== null))];
  if (unique.length === 0) return new Map();
  const rows = await db
    .select({ id: teams.id, name: teams.name })
    .from(teams)
    .where(inArray(teams.id, unique));
  return new Map(rows.map((row) => [row.id, row.name]));
}

function toDto(row: Row, names: Map<string, string>): EmailAccountDto {
  return {
    id: row.id,
    name: row.name,
    team: row.teamId ? { id: row.teamId, label: names.get(row.teamId) ?? "" } : null,
    isDefault: row.isDefault,
    isActive: row.isActive,
    fromName: row.fromName,
    fromEmail: row.fromEmail,
    replyTo: row.replyTo,
    smtpHost: row.smtpHost,
    smtpPort: row.smtpPort,
    smtpSecurity: row.smtpSecurity,
    smtpUser: row.smtpUser,
    hasSmtpPassword: Boolean(row.smtpPasswordEncrypted),
    sendRatePerMinute: row.sendRatePerMinute,
    imapEnabled: row.imapEnabled,
    imapHost: row.imapHost,
    imapPort: row.imapPort,
    imapSecurity: row.imapSecurity,
    imapUser: row.imapUser,
    hasImapPassword: Boolean(row.imapPasswordEncrypted),
    imapMailbox: row.imapMailbox,
    imapLastPolledAt: iso(row.imapLastPolledAt),
    trustedAuthservId: row.trustedAuthservId,
    hasInboundSecret: Boolean(row.inboundSecretHash),
    ...inboundUrls(row.id),
    lastInboundAt: iso(row.lastInboundAt),
    lastInboundError: row.lastInboundError,
    lastTestedAt: iso(row.lastTestedAt),
    lastTestError: row.lastTestError,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

async function loadRow(db: DbOrTx, id: string): Promise<Row> {
  const [row] = await db.select().from(emailAccounts).where(eq(emailAccounts.id, id));
  if (!row) throw notFound();
  return row;
}

export async function listAccounts(ctx: AdminContext): Promise<{ items: EmailAccountDto[] }> {
  requireSuperadminOrOperator(ctx);
  const rows = await ctx.db.select().from(emailAccounts).orderBy(asc(emailAccounts.name));
  const names = await teamNames(
    ctx.db,
    rows.map((row) => row.teamId),
  );
  return { items: rows.map((row) => toDto(row, names)) };
}

export async function getAccount(ctx: AdminContext, id: string): Promise<EmailAccountDto> {
  requireSuperadminOrOperator(ctx);
  const row = await loadRow(ctx.db, id);
  return toDto(row, await teamNames(ctx.db, [row.teamId]));
}

/** The columns an input sets; secrets are encrypted, `undefined` leaves a column alone. */
function columnsFrom(input: EmailAccountPatch) {
  const secret = (value: string | null | undefined) =>
    value === undefined ? undefined : value === null || value === "" ? null : encryptSecret(value);
  const columns = {
    name: input.name,
    teamId: input.teamId,
    isActive: input.isActive,
    fromName: input.fromName,
    fromEmail: input.fromEmail?.toLowerCase(),
    replyTo: input.replyTo === undefined ? undefined : (input.replyTo?.toLowerCase() ?? null),
    smtpHost: input.smtpHost,
    smtpPort: input.smtpPort,
    smtpSecurity: input.smtpSecurity,
    smtpUser: input.smtpUser === undefined ? undefined : input.smtpUser || null,
    smtpPasswordEncrypted: secret(input.smtpPassword),
    sendRatePerMinute: input.sendRatePerMinute,
    imapEnabled: input.imapEnabled,
    imapHost: input.imapHost === undefined ? undefined : input.imapHost || null,
    imapPort: input.imapPort,
    imapSecurity: input.imapSecurity,
    imapUser: input.imapUser === undefined ? undefined : input.imapUser || null,
    imapPasswordEncrypted: secret(input.imapPassword),
    imapMailbox: input.imapMailbox === undefined ? undefined : input.imapMailbox || null,
    trustedAuthservId:
      input.trustedAuthservId === undefined ? undefined : input.trustedAuthservId?.toLowerCase() || null,
  };
  return Object.fromEntries(Object.entries(columns).filter(([, value]) => value !== undefined));
}

/** What the audit log records of a change: secrets only as set/removed. */
function auditChanges(input: EmailAccountPatch): Record<string, unknown> {
  const changes: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    if (value === undefined) continue;
    changes[key] = key.endsWith("Password") ? (value ? "(set)" : "(removed)") : value;
  }
  return changes;
}

async function validate(db: DbOrTx, row: Pick<Row, "teamId" | "imapEnabled" | "imapHost" | "imapUser">) {
  if (row.teamId) {
    const [team] = await db.select({ id: teams.id }).from(teams).where(eq(teams.id, row.teamId));
    if (!team) throw fieldError("teamId", "This team doesn't exist");
  }
  if (row.imapEnabled && !row.imapHost) throw fieldError("imapHost", "Enter the IMAP server to read mail");
  if (row.imapEnabled && !row.imapUser) throw fieldError("imapUser", "Enter the IMAP user name");
}

/**
 * A saved password is write-only: nobody can read it back. Sending it to
 * another server would give it to whoever runs that server, so a new host
 * needs the password again. The operator command can read every secret anyway.
 */
function requirePasswordForNewServer(before: Row, next: Row, input: EmailAccountPatch) {
  // Also from no host: the old one may have been removed a moment ago.
  const moved = (from: string | null, to: string | null) =>
    to !== null && from?.toLowerCase() !== to.toLowerCase();
  const message = "Enter the password again for the new server";
  if (
    input.smtpPassword === undefined &&
    before.smtpPasswordEncrypted &&
    moved(before.smtpHost, next.smtpHost)
  )
    throw fieldError("smtpPassword", message);
  if (
    input.imapPassword === undefined &&
    before.imapPasswordEncrypted &&
    moved(before.imapHost, next.imapHost)
  )
    throw fieldError("imapPassword", message);
}

/** Clears the default of a scope (team or organization) other than `id`, before `id` takes it. */
async function clearDefault(db: DbOrTx, id: string, teamId: string | null) {
  await db.execute(
    sql`select pg_advisory_xact_lock(hashtext(${`email-account-default:${teamId ?? "org"}`}))`,
  );
  await db
    .update(emailAccounts)
    .set({ isDefault: false })
    .where(
      and(
        ne(emailAccounts.id, id),
        eq(emailAccounts.isDefault, true),
        teamId ? eq(emailAccounts.teamId, teamId) : isNull(emailAccounts.teamId),
      ),
    );
}

async function claimDefault(db: DbOrTx, id: string, teamId: string | null) {
  await clearDefault(db, id, teamId);
  await db.update(emailAccounts).set({ isDefault: true }).where(eq(emailAccounts.id, id));
}

export async function createAccount(ctx: AdminContext, input: EmailAccountCreate): Promise<EmailAccountDto> {
  const user = requireSuperadminOrOperator(ctx);
  const id = await ctx.db.transaction(async (tx) => {
    const columns = columnsFrom(input);
    await validate(tx, {
      teamId: input.teamId ?? null,
      imapEnabled: input.imapEnabled ?? false,
      imapHost: input.imapHost ?? null,
      imapUser: input.imapUser ?? null,
    });
    const [row] = await tx
      .insert(emailAccounts)
      .values({
        ...(columns as Partial<typeof emailAccounts.$inferInsert>),
        name: input.name,
        fromName: input.fromName,
        fromEmail: input.fromEmail.toLowerCase(),
        smtpHost: input.smtpHost,
        isDefault: false,
        createdBy: user.id,
      })
      .returning({ id: emailAccounts.id });
    if (input.isDefault) await claimDefault(tx, row!.id, input.teamId ?? null);
    await audit(tx, ctx, {
      action: "email_account.created",
      category: "security",
      entityType: "email_account",
      entityId: row!.id,
      changes: auditChanges(input),
    });
    return row!.id;
  });
  return getAccount(ctx, id);
}

export async function updateAccount(
  ctx: AdminContext,
  id: string,
  input: EmailAccountPatch,
): Promise<EmailAccountDto> {
  requireSuperadminOrOperator(ctx);
  await ctx.db.transaction(async (tx) => {
    const before = await loadRow(tx, id);
    const columns = columnsFrom(input);
    const next = { ...before, ...columns } as Row;
    await validate(tx, next);
    if (!isOperator(ctx.principal)) requirePasswordForNewServer(before, next, input);
    const scopeChanged = input.teamId !== undefined && input.teamId !== before.teamId;
    if (input.isDefault === true) await clearDefault(tx, id, next.teamId);
    // Compare against the row being updated, including any intervening edits.
    const changed = or(
      ...(["imapHost", "imapUser", "imapMailbox"] as const)
        .filter((key) => key in columns)
        .map((key) => sql`${emailAccounts[key]} is distinct from ${columns[key]}`),
    );
    await tx
      .update(emailAccounts)
      .set({
        ...(columns as Partial<typeof emailAccounts.$inferInsert>),
        ...(changed
          ? {
              imapUidValidity: sql`case when ${changed} then null else ${emailAccounts.imapUidValidity} end`,
              imapLastUid: sql`case when ${changed} then null else ${emailAccounts.imapLastUid} end`,
              imapLastPolledAt: sql`case when ${changed} then null else ${emailAccounts.imapLastPolledAt} end`,
              lastInboundError: sql`case when ${changed} then null else ${emailAccounts.lastInboundError} end`,
            }
          : {}),
        // Moving a default account to another scope gives up the default.
        isDefault: input.isDefault ?? (scopeChanged ? false : before.isDefault),
        updatedAt: new Date(),
      })
      .where(eq(emailAccounts.id, id));
    await audit(tx, ctx, {
      action: "email_account.updated",
      category: "security",
      entityType: "email_account",
      entityId: id,
      changes: auditChanges(input),
    });
  });
  return getAccount(ctx, id);
}

/** Refused while a scheduled or sending mailing uses the account: it must not change its sender. */
export async function deleteAccount(ctx: AdminContext, id: string): Promise<void> {
  requireSuperadminOrOperator(ctx);
  await ctx.db.transaction(async (tx) => {
    const row = await loadRow(tx, id);
    // Locked, so none of them starts before the account is gone.
    const users = await tx
      .select({ status: mailings.status })
      .from(mailings)
      .where(eq(mailings.accountId, id))
      .orderBy(asc(mailings.id))
      .for("update");
    const open = users.filter(({ status }) => status === "scheduled" || status === "sending").length;
    if (open > 0) {
      throw conflict(
        `${open === 1 ? "A scheduled or sending mailing uses" : `${open} scheduled or sending mailings use`} this account. Cancel ${open === 1 ? "it" : "them"} first, or switch the account off.`,
      );
    }
    await tx.delete(emailAccounts).where(eq(emailAccounts.id, id));
    await audit(tx, ctx, {
      action: "email_account.deleted",
      category: "security",
      entityType: "email_account",
      entityId: id,
      changes: { name: row.name, fromEmail: row.fromEmail },
    });
  });
}

/**
 * Sends a test message through the account: to the administrator, or where
 * the operator says (a request never names a recipient).
 */
export async function testSmtp(
  ctx: AdminContext,
  id: string,
  operatorRecipient?: TestRecipient,
): Promise<EmailAccountTestResult> {
  const to = testRecipient(requireSuperadminOrOperator(ctx), operatorRecipient);
  const account = await loadRow(ctx.db, id);
  const result = await sendTestMessage(ctx.db, accountSender(account), to, {
    subject: `Test message: ${account.name}`,
    through: `the email account "${account.name}"`,
  });
  await ctx.db
    .update(emailAccounts)
    .set({ lastTestedAt: new Date(), lastTestError: result.ok ? null : result.message })
    .where(eq(emailAccounts.id, id));
  return result;
}

/** Connects to the account's IMAP server, opens the mailbox and counts its messages. */
export async function testImapAccount(
  ctx: AdminContext,
  id: string,
  connector?: ImapConnector,
): Promise<EmailAccountTestResult> {
  requireSuperadminOrOperator(ctx);
  const account = await loadRow(ctx.db, id);
  if (!account.imapHost) return { ok: false, message: "No IMAP server is configured.", messageCount: null };
  let result: EmailAccountTestResult;
  try {
    const { messageCount } = await testImap(account, connector);
    result = { ok: true, message: `Connected. The mailbox has ${messageCount} messages.`, messageCount };
  } catch (error) {
    const message = failureWithCode("The mailbox could not be opened", error);
    result = { ok: false, message, messageCount: null };
  }
  await ctx.db
    .update(emailAccounts)
    .set({ lastTestedAt: new Date(), lastTestError: result.ok ? null : result.message })
    .where(eq(emailAccounts.id, id));
  return result;
}

/** Generates a new secret for the inbound and delivery-event webhooks. Shown once; the old one stops working. */
export async function rotateInboundSecret(ctx: AdminContext, id: string): Promise<InboundSecret> {
  requireSuperadminOrOperator(ctx);
  const secret = `whs_${randomToken(32)}`;
  await ctx.db.transaction(async (tx) => {
    await loadRow(tx, id);
    await tx
      .update(emailAccounts)
      .set({ inboundSecretHash: sha256(secret), updatedAt: new Date() })
      .where(eq(emailAccounts.id, id));
    await audit(tx, ctx, {
      action: "email_account.inbound_secret_created",
      category: "security",
      entityType: "email_account",
      entityId: id,
    });
  });
  return { secret, ...inboundUrls(id) };
}

/** The active account whose inbound secret is `secret`, or null (unknown account, wrong secret). */
export async function accountForInboundSecret(
  db: DbOrTx,
  accountId: string,
  secret: string | null,
): Promise<Row | null> {
  if (!secret || !/^[0-9a-f-]{36}$/.test(accountId)) return null;
  const [row] = await db.select().from(emailAccounts).where(eq(emailAccounts.id, accountId));
  if (!row?.isActive || !row.inboundSecretHash) return null;
  return safeEqual(sha256(secret), row.inboundSecretHash) ? row : null;
}

/** Accounts the principal may send one-to-one email from: organization-wide ones and their teams'. */
export async function senderAccounts(ctx: ServiceContext): Promise<{ items: SenderAccount[] }> {
  requireRole(ctx, "member");
  requireScope(ctx, "mailings:write");
  const teamIds = ctx.principal.kind === "user" ? ctx.principal.teamIds : [];
  const everything = ctx.principal.kind === "system" || roleAtLeast(ctx.principal.role, "admin");
  const rows = await ctx.db
    .select()
    .from(emailAccounts)
    .where(
      and(
        eq(emailAccounts.isActive, true),
        everything
          ? sql`true`
          : or(
              isNull(emailAccounts.teamId),
              teamIds.length > 0 ? inArray(emailAccounts.teamId, teamIds) : sql`false`,
            ),
      ),
    )
    .orderBy(asc(emailAccounts.name));
  const names = await teamNames(
    ctx.db,
    rows.map((row) => row.teamId),
  );
  return {
    items: rows.map((row) => ({
      id: row.id,
      name: row.name,
      fromName: row.fromName,
      fromEmail: row.fromEmail,
      team: row.teamId ? { id: row.teamId, label: names.get(row.teamId) ?? "" } : null,
      isDefault: row.isDefault,
    })),
  };
}

/** May the principal send from this account? Same rule as `senderAccounts`. */
export function maySendFrom(ctx: ServiceContext, account: Pick<Row, "teamId">): boolean {
  const { principal } = ctx;
  if (!account.teamId || principal.kind === "system" || roleAtLeast(principal.role, "admin")) return true;
  return principal.kind === "user" && principal.teamIds.includes(account.teamId);
}

/** The account, when it is active and the principal may send from it. */
export async function usableSenderAccount(ctx: ServiceContext, accountId: string): Promise<Row> {
  const [row] = await ctx.db.select().from(emailAccounts).where(eq(emailAccounts.id, accountId));
  if (!row?.isActive || !maySendFrom(ctx, row)) {
    throw fieldError("accountId", "You can't send from this email account");
  }
  return row;
}
