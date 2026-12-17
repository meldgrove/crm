import { sql } from "drizzle-orm";
import type { DbOrTx } from "../db/client";
import { mailErrorMessage } from "./errors";
import { reserveSendSlot, retryAt } from "./throttle";
import {
  isSwitchedOff,
  prepareTransport,
  sendMessage,
  SystemEmailUnreadableError,
  UnconfirmedDeliveryError,
  type OutgoingMessage,
  type Sender,
} from "./transport";

/** What became of one try to hand a message to the mail server. `record` is the claimed record. */
export type Handoff<T> =
  /** The claim found nothing to send. */
  | { outcome: "nothing" }
  /** The sender can't send before `until`. Nothing was claimed, and no attempt is used up. */
  | { outcome: "wait"; until: Date; reason: string | null }
  | { outcome: "sent"; record: T }
  /**
   * - `unknown`: the mail server got the message but did not confirm it. Never send it again.
   * - `refused`: it will never take this message. Trying again is pointless.
   * - `failed`: a problem that may pass. Try again later.
   */
  | { outcome: "unknown" | "refused" | "failed"; record: T; reason: string; error: unknown };

/** After this long in `sending` a record was interrupted: well beyond the SMTP socket timeout (10 minutes). */
export const INTERRUPTED_AFTER = sql`interval '30 minutes'`;
export const INTERRUPTED = "Sending was interrupted. It is unclear whether the message went out.";

/** SMTP refusals that won't change by trying again (5xx, bad addresses). Authentication problems are temporary: someone can fix the account. */
export function isPermanentFailure(error: unknown): boolean {
  const { code, responseCode } = (error ?? {}) as { code?: unknown; responseCode?: unknown };
  if (code === "EAUTH") return false;
  if (typeof responseCode === "number") return responseCode >= 500 && responseCode < 600;
  return code === "EENVELOPE" || code === "EMESSAGE";
}

/**
 * The one way to send a queued message, so that nobody gets it twice: waits
 * for the sender (send rate, unreadable system email), has the caller claim
 * the record, sends, and says what to do next.
 *
 * `claim` sets the record from `pending` to `sending` and commits that before
 * it returns the message: whatever happens afterwards, a record left in
 * `sending` is not sent again (after `INTERRUPTED_AFTER` a sweep settles it).
 * It returns null when there is nothing to send, e.g. because another worker
 * claimed the record. The caller then settles the claimed record by outcome.
 *
 * A switched-off account sends nothing: that is a failure that may pass.
 */
export async function handOff<T>(
  db: DbOrTx,
  sender: Sender,
  claim: () => Promise<{ record: T; message: OutgoingMessage } | null>,
): Promise<Handoff<T>> {
  const switchedOff = isSwitchedOff(sender);
  if (!switchedOff) {
    try {
      prepareTransport(sender);
    } catch (error) {
      // Any other problem comes up again when sending, and counts as an attempt.
      if (error instanceof SystemEmailUnreadableError) {
        return { outcome: "wait", until: new Date(Date.now() + 10 * 60_000), reason: error.message };
      }
    }
    if (sender.account) {
      const slot = await reserveSendSlot(db, sender.account);
      if (!slot.allowed) return { outcome: "wait", until: retryAt(slot.retryAfterSeconds), reason: null };
    }
  }
  const claimed = await claim();
  if (!claimed) return { outcome: "nothing" };
  const { record, message } = claimed;
  try {
    if (switchedOff) throw new Error("The email account of this message is switched off");
    await sendMessage(sender, message);
    return { outcome: "sent", record };
  } catch (error) {
    const outcome =
      error instanceof UnconfirmedDeliveryError
        ? "unknown"
        : isPermanentFailure(error)
          ? "refused"
          : "failed";
    return { outcome, record, reason: mailErrorMessage(error, "Sending failed"), error };
  }
}
