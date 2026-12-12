import nodemailer, { type Transporter } from "nodemailer";
import { and, eq, isNull, or } from "drizzle-orm";
import type { DbOrTx } from "../db/client";
import { emailAccounts } from "../db/schema";
import { decryptSecret } from "../core/crypto";
import type { SmtpLogin } from "./smtp-reply";
import { readSystemEmail, systemSender } from "./system-email";

export type EmailAccount = typeof emailAccounts.$inferSelect;

export type OutgoingMessage = {
  to: { email: string; name?: string | null }[];
  cc?: { email: string; name?: string | null }[];
  replyTo?: string | null;
  subject: string;
  html: string;
  text: string;
  headers?: Record<string, string>;
  attachments?: { filename: string; contentType: string; content: string | Buffer }[];
  /** Message-ID to use, so the CRM can match replies. */
  messageId?: string;
};

/**
 * Where a message goes out: an email account, or the system email when none
 * applies. Neither: nothing can be sent (`canSend`).
 */
export type Sender = {
  account: EmailAccount | null;
  /** The encrypted SMTP URL of the system email; null with an account or when none is set. */
  systemUrl: string | null;
  fromEmail: string;
  fromName: string | null;
};

export function accountSender(account: EmailAccount): Sender {
  return { account, systemUrl: null, fromEmail: account.fromEmail, fromName: account.fromName };
}

/** Whether there is a mail server for the message. */
export function canSend(sender: Sender): boolean {
  return sender.account !== null || sender.systemUrl !== null;
}

/**
 * The system email's SMTP URL was encrypted with another ENCRYPTION_KEY. The
 * message is fine and waits until someone enters the URL again: it uses up no
 * attempt.
 */
export class SystemEmailUnreadableError extends Error {
  constructor() {
    super(
      "The SMTP URL of the system email can't be read with this ENCRYPTION_KEY. Enter it again under Administration → Email accounts",
    );
    this.name = "SystemEmailUnreadableError";
  }
}

/** When to try again while the system email can't be read. */
export const unreadableRetryAt = () => new Date(Date.now() + 10 * 60_000);

const transports = new Map<string, Transporter>();

function transportFor({ account, systemUrl }: Sender): Transporter {
  const owner = account ? account.id : "system";
  const cacheKey = `${owner}:${account ? account.updatedAt.getTime() : systemUrl}`;
  const cached = transports.get(cacheKey);
  if (cached) return cached;
  // An edited account or system email gets a new transport; close the old one's pool.
  for (const [key, transport] of transports) {
    if (key.startsWith(`${owner}:`)) {
      transport.close();
      transports.delete(key);
    }
  }
  let transport: Transporter;
  if (account) {
    transport = nodemailer.createTransport({
      host: account.smtpHost,
      port: account.smtpPort,
      secure: account.smtpSecurity === "tls",
      requireTLS: account.smtpSecurity === "starttls",
      ignoreTLS: account.smtpSecurity === "none",
      auth: account.smtpUser
        ? {
            user: account.smtpUser,
            pass: account.smtpPasswordEncrypted ? decryptSecret(account.smtpPasswordEncrypted) : "",
          }
        : undefined,
      pool: true,
      maxConnections: 3,
      connectionTimeout: 30_000,
      greetingTimeout: 30_000,
      socketTimeout: 60_000,
    });
  } else {
    if (systemUrl === null) throw new Error("No email account and no system email is set up");
    let url: string;
    try {
      url = decryptSecret(systemUrl);
    } catch {
      throw new SystemEmailUnreadableError();
    }
    transport = nodemailer.createTransport(url);
  }
  transports.set(cacheKey, transport);
  return transport;
}

/** The login a sender's mail server gets. */
export function loginOf(sender: Sender): SmtpLogin {
  const { auth } = transportFor(sender).options as { auth?: { user?: unknown; pass?: unknown } };
  return { user: String(auth?.user ?? ""), pass: String(auth?.pass ?? "") };
}

/**
 * The account for a team: the team's default account, else the
 * organization's default, else null (the system email).
 */
export async function resolveSender(
  db: DbOrTx,
  teamId: string | null,
  accountId?: string | null,
): Promise<Sender> {
  let account: EmailAccount | undefined;
  if (accountId) {
    [account] = await db
      .select()
      .from(emailAccounts)
      .where(and(eq(emailAccounts.id, accountId), eq(emailAccounts.isActive, true)));
  }
  if (!account) {
    const candidates = await db
      .select()
      .from(emailAccounts)
      .where(
        and(
          eq(emailAccounts.isActive, true),
          eq(emailAccounts.isDefault, true),
          teamId
            ? or(eq(emailAccounts.teamId, teamId), isNull(emailAccounts.teamId))
            : isNull(emailAccounts.teamId),
        ),
      );
    account =
      candidates.find((candidate) => candidate.teamId === teamId) ??
      candidates.find((candidate) => !candidate.teamId);
  }
  return account ? accountSender(account) : systemEmailSender(db);
}

/** The system email as a sender, whatever accounts exist. */
export async function systemEmailSender(db: DbOrTx): Promise<Sender> {
  const stored = await readSystemEmail(db);
  const from = systemSender(stored);
  return {
    account: null,
    systemUrl: stored.smtpUrlEncrypted,
    fromEmail: from.email,
    fromName: from.name,
  };
}

/** Sends one message now. Returns the Message-ID. Throws on SMTP errors. */
export async function sendMessage(sender: Sender, message: OutgoingMessage): Promise<{ messageId: string }> {
  const transport = transportFor(sender);
  const info = await transport.sendMail({
    from: { address: sender.fromEmail, name: sender.fromName ?? "" },
    to: message.to.map((to) => ({ address: to.email, name: to.name ?? "" })),
    cc: message.cc?.map((cc) => ({ address: cc.email, name: cc.name ?? "" })),
    replyTo: message.replyTo ?? sender.account?.replyTo ?? undefined,
    subject: message.subject,
    html: message.html,
    text: message.text,
    headers: message.headers,
    messageId: message.messageId,
    attachments: message.attachments?.map((attachment) => ({
      filename: attachment.filename,
      contentType: attachment.contentType,
      content:
        typeof attachment.content === "string"
          ? Buffer.from(attachment.content, "base64")
          : attachment.content,
    })),
  });
  return { messageId: info.messageId };
}

/** Tests only. */
export function clearTransportCache() {
  for (const transport of transports.values()) transport.close();
  transports.clear();
}
