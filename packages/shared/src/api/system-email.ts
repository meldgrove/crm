import { z } from "zod";

/**
 * The system email: the SMTP server and sender for messages that no email
 * account applies to. Invitations and password links before the first account
 * exists, and any other message while no default account is set.
 */

/**
 * The options an SMTP URL may carry after `?`. Nodemailer reads every option
 * from there, also ones that run a program on the server (`sendmail`) or print
 * messages (`logger`), so only these are accepted.
 */
export const SMTP_URL_OPTIONS = [
  "requireTLS",
  "ignoreTLS",
  "name",
  "authMethod",
  "pool",
  "maxConnections",
  "maxMessages",
  "connectionTimeout",
  "greetingTimeout",
  "socketTimeout",
  "tls.rejectUnauthorized",
  "tls.servername",
] as const;

/** What is wrong with an SMTP URL, or null. The message never repeats the URL: it holds the password. */
export function smtpUrlProblem(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return "Enter a URL such as smtps://user:password@smtp.example.org:465. Encode special characters in the user name and password, e.g. @ as %40";
  }
  if (url.protocol !== "smtps:" && url.protocol !== "smtp:") {
    return "The URL must start with smtps:// or smtp://";
  }
  if (!url.hostname) return "The URL has no server name";
  if ((url.pathname !== "" && url.pathname !== "/") || url.hash) {
    return "Encode special characters in the user name and password, e.g. @ as %40, / as %2F, # as %23";
  }
  for (const option of url.searchParams.keys()) {
    if (!(SMTP_URL_OPTIONS as readonly string[]).includes(option)) {
      return `After ?, the URL may only have these options: ${SMTP_URL_OPTIONS.join(", ")}`;
    }
  }
  return null;
}

/** The parts of a sender such as `Example Nonprofit <crm@example.org>`; null for a bare address. */
export function parseSender(value: string): { name: string | null; email: string } | null {
  const match = value.match(/^\s*(.*?)\s*<([^>]+)>\s*$/);
  return match ? { name: match[1] || null, email: match[2]! } : null;
}

/** Write-only: a string sets the URL, null removes it, leaving it out keeps it. */
const smtpUrl = z
  .string()
  .trim()
  .max(2000)
  .superRefine((value, ctx) => {
    const problem = smtpUrlProblem(value);
    if (problem) ctx.addIssue({ code: "custom", message: problem });
  });

const sender = z
  .string()
  .trim()
  .max(600)
  .refine(
    (value) =>
      value === "" ||
      (!/[\r\n]/.test(value) && z.email().safeParse(parseSender(value)?.email ?? value).success),
    "Enter an address such as crm@example.org or Example Nonprofit <crm@example.org>",
  );

export const systemEmailInputSchema = z
  .object({ smtpUrl: smtpUrl.nullable().optional(), from: sender.nullable().optional() })
  .meta({ id: "SystemEmailInput" });
export type SystemEmailInput = z.infer<typeof systemEmailInputSchema>;

/** Variables of earlier versions that hold the system email. */
export const SYSTEM_EMAIL_VARIABLES = ["SMTP_URL", "MAIL_FROM"] as const;
export type SystemEmailVariable = (typeof SYSTEM_EMAIL_VARIABLES)[number];

export const systemEmailSchema = z
  .object({
    /** A server is saved. Its URL is write-only. */
    hasSmtpUrl: z.boolean(),
    /** The server without user name, password and options, e.g. `smtps://…@smtp.example.org:465`. */
    smtpUrlHint: z.string().nullable(),
    /** False: the saved URL was encrypted with another ENCRYPTION_KEY. Messages wait until it is entered again. */
    smtpUrlReadable: z.boolean(),
    /** The saved sender, or null for the default one. */
    from: z.string().nullable(),
    /** The sender messages have. */
    sender: z.object({ name: z.string().nullable(), email: z.string() }),
    /**
     * Variables of earlier versions that are still set in the server's
     * environment. `ignored`: no longer read, delete it. `not_copied`: its
     * value was not taken over.
     */
    environment: z.array(
      z.object({ name: z.enum(SYSTEM_EMAIL_VARIABLES), state: z.enum(["ignored", "not_copied"]) }),
    ),
  })
  .meta({ id: "SystemEmail" });
export type SystemEmail = z.infer<typeof systemEmailSchema>;
