import type { DbOrTx } from "../db/client";
import { consumeRateLimit } from "../http/rate-limit";

/**
 * The per-account send limit (`sendRatePerMinute`), shared by every process
 * through the rate-limit table. Take a slot right before each SMTP send; when
 * none is left, reschedule the work for `retryAfterSeconds` later instead of
 * sending (the outbox task and mailings do this).
 */
export async function reserveSendSlot(
  db: DbOrTx,
  account: { id: string; sendRatePerMinute: number },
): Promise<{ allowed: boolean; retryAfterSeconds: number }> {
  return consumeRateLimit(db, `email-account:${account.id}`, Math.max(1, account.sendRatePerMinute), 60);
}

/** When to try again after a refused slot: the window's end plus jitter, so waiting jobs spread out. */
export function retryAt(retryAfterSeconds: number, now = Date.now()): Date {
  return new Date(now + retryAfterSeconds * 1000 + Math.floor(Math.random() * 15_000));
}
