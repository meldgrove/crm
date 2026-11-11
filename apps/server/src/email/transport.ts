import nodemailer, { type Transporter } from "nodemailer";
import { and, eq, isNull, or } from "drizzle-orm";
import type { DbOrTx } from "../db/client";
import { emailAccounts } from "../db/schema";
import { decryptSecret } from "../core/crypto";
import { config } from "../config";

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

/** Where a message goes out: an email account, or the SMTP_URL fallback for system mail. */
export type Sender = { account: EmailAccount | null; fromEmail: string; fromName: string | null };

const transports = new Map<string, Transporter>();

function transportFor(account: EmailAccount | null): Transporter {
  const cacheKey = account ? `${account.id}:${account.updatedAt.getTime()}` : "fallback";
  const cached = transports.get(cacheKey);
  if (cached) return cached;
  if (account) {
    // An edited account gets a new transport; close the old one's pool.
    for (const [key, transport] of transports) {
      if (key.startsWith(`${account.id}:`)) {
        transport.close();
        transports.delete(key);
      }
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
    const url = config().SMTP_URL;
    if (!url) throw new Error("No email account is configured and SMTP_URL is not set");
    transport = nodemailer.createTransport(url);
  }
  transports.set(cacheKey, transport);
  return transport;
}

/**
 * The account for a team: the team's default account, else the
 * organization's default, else null (the SMTP_URL fallback).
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
  if (account) return { account, fromEmail: account.fromEmail, fromName: account.fromName };
  const fallback = config().MAIL_FROM;
  const match = fallback?.match(/^\s*(.*?)\s*<([^>]+)>\s*$/);
  return {
    account: null,
    fromEmail: match ? match[2]! : (fallback ?? `no-reply@${new URL(config().APP_URL).hostname}`),
    fromName: match ? match[1] || null : config().APP_NAME,
  };
}

/** Sends one message now. Returns the Message-ID. Throws on SMTP errors. */
export async function sendMessage(sender: Sender, message: OutgoingMessage): Promise<{ messageId: string }> {
  const transport = transportFor(sender.account);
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
