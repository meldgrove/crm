import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { parseSender, type SystemEmail } from "@crm/shared/api/system-email";
import type { DbOrTx, Tx } from "../db/client";
import { settings } from "../db/schema";
import { decryptSecret, encryptSecret, storedSecrets } from "../core/crypto";
import { renewSecrets } from "../core/rotate-secrets";
import { config } from "../config";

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
  /** The variables 0.2.3 does not copy from the environment (again): kept for a rollback to it. */
  imported: z.unknown().optional(),
});
export type StoredSystemEmail = z.infer<typeof storedSchema>;

export async function readSystemEmail(db: DbOrTx): Promise<StoredSystemEmail> {
  const [row] = await db.select({ value: settings.value }).from(settings).where(eq(settings.key, KEY));
  return storedSchema.parse(row?.value ?? {});
}

/**
 * Changes the system email: `change` gets the stored one and returns the next,
 * or null to leave it. Saves wait for each other.
 */
export async function changeSystemEmail(
  tx: Tx,
  updatedBy: string | null,
  change: (stored: StoredSystemEmail) => Promise<StoredSystemEmail | null> | StoredSystemEmail | null,
): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('crm.system-email'))`);
  const changed = await change(await readSystemEmail(tx));
  if (!changed) return;
  const value = renewSecrets(changed, storedSecrets);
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

/** What the API and the operator command show; never the URL. */
export function systemEmailView(stored: StoredSystemEmail): SystemEmail {
  return {
    hasSmtpUrl: stored.smtpUrlEncrypted !== null,
    smtpUrlHint: stored.smtpUrlHint,
    smtpUrlReadable: readable(stored),
    from: stored.from,
    sender: systemSender(stored),
  };
}
