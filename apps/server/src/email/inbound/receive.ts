import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import type { DbOrTx } from "../../db/client";
import { emailAccounts, inboundMessages } from "../../db/schema";
import { enqueue } from "../../jobs/queue";
import { headerValues, messageIdHash } from "./mime";

/**
 * Stores a received raw message for logging and queues its processing, in
 * the caller's transaction. A message with a Message-ID the account already
 * received is a duplicate: nothing is stored or queued.
 */
export async function storeInbound(
  db: DbOrTx,
  input: { accountId: string; raw: Buffer; source: "imap" | "webhook" },
): Promise<{ id: string | null; duplicate: boolean }> {
  // First sync can repeat unseen messages after a crash. Webhooks may legitimately repeat a body.
  const hash =
    messageIdHash(headerValues(input.raw, "message-id")[0]) ??
    (input.source === "imap"
      ? createHash("sha256").update("imap-raw:").update(input.raw).digest("hex")
      : null);
  const [row] = await db
    .insert(inboundMessages)
    .values({
      accountId: input.accountId,
      source: input.source,
      messageIdHash: hash,
      raw: input.raw,
      sizeBytes: input.raw.length,
    })
    .onConflictDoNothing()
    .returning({ id: inboundMessages.id });
  await db
    .update(emailAccounts)
    .set({ lastInboundAt: new Date() })
    .where(eq(emailAccounts.id, input.accountId));
  if (!row) return { id: null, duplicate: true };
  await enqueue(db, "email.process-inbound", { inboundId: row.id }, { maxAttempts: 8 });
  return { id: row.id, duplicate: false };
}
