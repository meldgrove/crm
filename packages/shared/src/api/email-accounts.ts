import { z } from "zod";
import { refSchema } from "./records";

/** `tls`: implicit TLS (465 SMTP, 993 IMAP). `starttls`: upgrade (587, 143). `none`: development only. */
export const MAIL_SECURITY = ["tls", "starttls", "none"] as const;
export type MailSecurity = (typeof MAIL_SECURITY)[number];

/**
 * A mailbox the CRM sends from (SMTP) and optionally reads logged mail from
 * (IMAP, or the inbound webhook). Passwords and secrets are write-only: the
 * API only says whether one is stored.
 */
export const emailAccountSchema = z
  .object({
    id: z.uuid(),
    name: z.string(),
    team: refSchema.nullable(),
    isDefault: z.boolean(),
    isActive: z.boolean(),
    fromName: z.string(),
    fromEmail: z.string(),
    replyTo: z.string().nullable(),
    smtpHost: z.string(),
    smtpPort: z.number().int(),
    smtpSecurity: z.enum(MAIL_SECURITY),
    smtpUser: z.string().nullable(),
    hasSmtpPassword: z.boolean(),
    sendRatePerMinute: z.number().int(),
    imapEnabled: z.boolean(),
    imapHost: z.string().nullable(),
    imapPort: z.number().int().nullable(),
    imapSecurity: z.enum(MAIL_SECURITY).nullable(),
    imapUser: z.string().nullable(),
    hasImapPassword: z.boolean(),
    imapMailbox: z.string().nullable(),
    imapLastPolledAt: z.iso.datetime().nullable(),
    trustedAuthservId: z.string().nullable(),
    hasInboundSecret: z.boolean(),
    /** Where a mail server posts raw messages for logging (needs the inbound secret). */
    inboundUrl: z.string(),
    /** Where a mail server or relay posts delivery events (same secret). */
    eventsUrl: z.string(),
    lastInboundAt: z.iso.datetime().nullable(),
    lastInboundError: z.string().nullable(),
    lastTestedAt: z.iso.datetime().nullable(),
    lastTestError: z.string().nullable(),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  })
  .meta({ id: "EmailAccount" });
export type EmailAccount = z.infer<typeof emailAccountSchema>;

const host = z
  .string()
  .trim()
  .min(1)
  .max(255)
  .regex(/^[a-zA-Z0-9.:[\]-]+$/, "Enter a host name or IP address");
const port = z.number().int().min(1).max(65_535);
const optionalText = (max: number) => z.string().trim().max(max).nullable().optional();
/** Write-only secret: a string sets it, null removes it, leaving it out keeps it. */
const secret = z.string().max(1000).nullable().optional();

const accountFields = {
  name: z.string().trim().min(1).max(200),
  teamId: z.uuid().nullable().optional(),
  isDefault: z.boolean().optional(),
  isActive: z.boolean().optional(),
  fromName: z.string().trim().min(1).max(200),
  fromEmail: z.email().max(320),
  replyTo: z.email().max(320).nullable().optional(),
  smtpHost: host,
  smtpPort: port.optional(),
  smtpSecurity: z.enum(MAIL_SECURITY).optional(),
  smtpUser: optionalText(320),
  smtpPassword: secret,
  sendRatePerMinute: z.number().int().min(1).max(10_000).optional(),
  imapEnabled: z.boolean().optional(),
  imapHost: host.nullable().optional(),
  imapPort: port.nullable().optional(),
  imapSecurity: z.enum(MAIL_SECURITY).nullable().optional(),
  imapUser: optionalText(320),
  imapPassword: secret,
  imapMailbox: optionalText(500),
  trustedAuthservId: z
    .string()
    .trim()
    .max(255)
    .regex(/^[^\s;]*$/, "Enter the server name without spaces or semicolons")
    .nullable()
    .optional(),
};

export const emailAccountCreateSchema = z.object(accountFields).meta({ id: "EmailAccountCreate" });
export type EmailAccountCreate = z.infer<typeof emailAccountCreateSchema>;

export const emailAccountPatchSchema = z.object(accountFields).partial().meta({ id: "EmailAccountPatch" });
export type EmailAccountPatch = z.infer<typeof emailAccountPatchSchema>;

export const emailAccountTestResultSchema = z
  .object({
    ok: z.boolean(),
    /** What happened, in plain words (the server's answer on failure). */
    message: z.string(),
    /** IMAP test: messages in the mailbox. */
    messageCount: z.number().int().nullable().optional(),
  })
  .meta({ id: "EmailAccountTestResult" });
export type EmailAccountTestResult = z.infer<typeof emailAccountTestResultSchema>;

/** Returned once when a new inbound secret is generated; only its hash is stored. */
export const inboundSecretSchema = z
  .object({ secret: z.string(), inboundUrl: z.string(), eventsUrl: z.string() })
  .meta({ id: "InboundSecret" });
export type InboundSecret = z.infer<typeof inboundSecretSchema>;

/** An account people may send one-to-one email from. */
export const senderAccountSchema = z
  .object({
    id: z.uuid(),
    name: z.string(),
    fromName: z.string(),
    fromEmail: z.string(),
    team: refSchema.nullable(),
    isDefault: z.boolean(),
  })
  .meta({ id: "SenderAccount" });
export type SenderAccount = z.infer<typeof senderAccountSchema>;
