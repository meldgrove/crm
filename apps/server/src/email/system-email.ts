import nodemailer from "nodemailer";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import {
  parseSender,
  SYSTEM_EMAIL_VARIABLES,
  type SystemEmail,
  type SystemEmailVariable,
} from "@crm/shared/api/system-email";
import type { Db, DbOrTx, Tx } from "../db/client";
import { settings } from "../db/schema";
import { auditBy } from "../core/audit";
import { decryptSecret, encryptSecret } from "../core/crypto";
import { config } from "../config";
import { logger } from "../logger";

/**
 * The system email: the SMTP server and sender of messages that no email
 * account applies to (transport.ts). One row of `settings`, apart from the
 * catalog of organization settings: the SMTP URL is encrypted.
 */
const KEY = "systemEmail";

const storedSchema = z.object({
  smtpUrlEncrypted: z.string().nullable().catch(null),
  smtpUrlHint: z.string().nullable().catch(null),
  from: z.string().nullable().catch(null),
  /** Environment variables whose field was copied, had a value or was saved: never read again. */
  imported: z.array(z.enum(SYSTEM_EMAIL_VARIABLES)).catch([]),
});
export type StoredSystemEmail = z.infer<typeof storedSchema>;

export async function readSystemEmail(db: DbOrTx): Promise<StoredSystemEmail> {
  const [row] = await db.select({ value: settings.value }).from(settings).where(eq(settings.key, KEY));
  return storedSchema.parse(row?.value ?? {});
}

/**
 * Changes the system email: `change` gets the stored one and returns the next,
 * or null to leave it. Saves and the import wait for each other.
 */
export async function changeSystemEmail(
  tx: Tx,
  updatedBy: string | null,
  change: (stored: StoredSystemEmail) => Promise<StoredSystemEmail | null> | StoredSystemEmail | null,
): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('crm.system-email'))`);
  const value = await change(await readSystemEmail(tx));
  if (!value) return;
  await tx
    .insert(settings)
    .values({ key: KEY, value, updatedBy, updatedAt: new Date() })
    .onConflictDoUpdate({ target: settings.key, set: { value, updatedBy, updatedAt: new Date() } });
}

/** The server of an SMTP URL, without credentials and options: `smtps://…@smtp.example.org:465`. */
export function smtpUrlHint(value: string): string {
  try {
    const url = new URL(value);
    // A password with an unencoded / or # would show up as the server.
    if (!url.host || (url.pathname !== "" && url.pathname !== "/") || url.hash) return "…";
    return `${url.protocol}//${url.username || url.password ? "…@" : ""}${url.host}`;
  } catch {
    return "…";
  }
}

/** The stored columns of an SMTP URL. */
export function sealSmtpUrl(url: string | null): Pick<StoredSystemEmail, "smtpUrlEncrypted" | "smtpUrlHint"> {
  return url === null
    ? { smtpUrlEncrypted: null, smtpUrlHint: null }
    : { smtpUrlEncrypted: encryptSecret(url), smtpUrlHint: smtpUrlHint(url) };
}

/** The sender of system email, as the SMTP server gets it. */
export function systemSender(stored: Pick<StoredSystemEmail, "from">): {
  name: string | null;
  email: string;
} {
  const { APP_NAME, APP_URL } = config();
  if (stored.from === null) return { name: APP_NAME, email: `no-reply@${new URL(APP_URL).hostname}` };
  return parseSender(stored.from) ?? { name: APP_NAME, email: stored.from };
}

function readable(stored: StoredSystemEmail): boolean {
  try {
    if (stored.smtpUrlEncrypted) decryptSecret(stored.smtpUrlEncrypted);
    return true;
  } catch {
    return false;
  }
}

const variables = () => {
  const { SMTP_URL, MAIL_FROM } = config();
  return { SMTP_URL, MAIL_FROM };
};

/** What the API and the operator command show; never the URL. */
export function systemEmailView(stored: StoredSystemEmail): SystemEmail {
  const environment = variables();
  return {
    hasSmtpUrl: stored.smtpUrlEncrypted !== null,
    smtpUrlHint: stored.smtpUrlHint,
    smtpUrlReadable: readable(stored),
    from: stored.from,
    sender: systemSender(stored),
    environment: SYSTEM_EMAIL_VARIABLES.filter((name) => environment[name] !== undefined).map((name) => ({
      name,
      state: stored.imported.includes(name) ? "ignored" : "not_copied",
    })),
  };
}

/** Whether mail went out through this SMTP_URL until now: nodemailer takes it. */
function usable(url: string): boolean {
  if (!/^(smtps?|direct):/i.test(url)) return false;
  try {
    nodemailer.createTransport(url).close();
    return true;
  } catch {
    return false;
  }
}

/**
 * Copies `SMTP_URL` and `MAIL_FROM`, which earlier versions sent with, into
 * the system email: each once, unchanged, into a field without a value. From
 * then on the database wins and the variable is ignored, also after an
 * administrator clears the field. Every process runs this when it starts;
 * processes that start together wait for each other. Logs names only.
 */
export async function importSystemEmail(db: Db): Promise<void> {
  const environment = variables();
  const given = SYSTEM_EMAIL_VARIABLES.filter((name) => environment[name] !== undefined);
  if (given.length === 0) return;
  const copied: SystemEmailVariable[] = [];
  await db.transaction((tx) =>
    changeSystemEmail(tx, null, async (stored) => {
      const next = { ...stored, imported: [...stored.imported] };
      for (const name of given) {
        if (stored.imported.includes(name)) continue;
        const value = environment[name]!;
        if (name === "SMTP_URL") {
          if (stored.smtpUrlEncrypted === null) {
            if (!usable(value)) continue;
            Object.assign(next, sealSmtpUrl(value));
            copied.push(name);
          }
        } else if (stored.from === null) {
          next.from = value;
          copied.push(name);
        }
        next.imported.push(name);
      }
      if (copied.length > 0) {
        await auditBy(
          tx,
          { kind: "environment", id: null, label: copied.join(", ") },
          {
            action: "system_email.imported",
            category: "security",
            entityType: "system_email",
            changes: {
              ...(copied.includes("SMTP_URL") ? { smtpUrl: "(set)" } : {}),
              ...(copied.includes("MAIL_FROM") ? { from: next.from } : {}),
            },
          },
        );
      }
      return next.imported.length > stored.imported.length ? next : null;
    }),
  );
  if (copied.length > 0) {
    logger.info({ variables: copied }, "system email copied from the environment into the database");
  }
  const { environment: left } = systemEmailView(await readSystemEmail(db));
  const named = (state: (typeof left)[number]["state"]) =>
    left.filter((variable) => variable.state === state).map((variable) => variable.name);
  if (named("ignored").length > 0) {
    logger.warn(
      { variables: named("ignored") },
      "these variables are no longer read: the system email is set in the app. Delete them from .env",
    );
  }
  if (named("not_copied").length > 0) {
    logger.warn(
      { variables: named("not_copied") },
      "SMTP_URL is not an SMTP URL and was not copied: set the system email in the app and delete the variable from .env",
    );
  }
}
