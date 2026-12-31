import { storedSecrets } from "../core/crypto";
import { describeRotation, rotateSecrets, type SecretColumn } from "../core/rotate-secrets";
import { getPool } from "../db/client";
import { UsageError, type CliIo } from "./io";

/** Every column with values of `encryptSecret`. */
const SECRETS: SecretColumn[] = [
  { table: "settings", column: "value", fields: ["smtpUrlEncrypted"] },
  { table: "email_accounts", column: "smtp_password_encrypted" },
  { table: "email_accounts", column: "imap_password_encrypted" },
  { table: "webhook_subscriptions", column: "url", plainUrl: "url" },
  { table: "webhook_subscriptions", column: "secret_encrypted" },
  { table: "attendance_sources", column: "secret" },
  { table: "attendance_sources", column: "webhook_secret" },
  { table: "attendance_evidence", column: "email" },
  { table: "hubspot_runs", column: "secret" },
  // Links of earlier releases.
  { table: "app_switch_links", column: "proof", expires: true },
  { table: "sessions", column: "native_logout_url", expires: true },
];

/** `cli rotate-secrets`: encrypts stored credentials again with the first key in ENCRYPTION_KEY. */
export async function rotateSecretsCommand(args: string[], io: CliIo): Promise<number> {
  if (args.length > 0) throw new UsageError("rotate-secrets takes no arguments.");
  const { lines, done } = describeRotation(await rotateSecrets(getPool(), SECRETS, storedSecrets));
  (done ? io.out : io.err)(`${lines.join("\n")}\n`);
  return done ? 0 : 1;
}
