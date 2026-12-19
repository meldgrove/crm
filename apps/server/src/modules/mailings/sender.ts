import type { ServiceContext } from "../../core/context";
import type { DbOrTx } from "../../db/client";
import { canSend, isSwitchedOff, pinnedSender, resolveSender, type Sender } from "../../email/transport";
import { conflict, fieldError } from "../../http/errors";
import { maySendFrom } from "../email-accounts/service";
import type { MailingRow } from "./dto";

/**
 * The default account, for a mailing nobody chose one for. Managers may file a
 * mailing under any team, but that must not let them send as a team whose
 * account they can't choose either.
 */
function checkDefault(ctx: ServiceContext, sender: Sender): Sender {
  if (sender.account && !maySendFrom(ctx, sender.account)) {
    throw fieldError("accountId", "You can't send from this team's default account. Choose another one.");
  }
  return sender;
}

/** The same selection for a test copy, scheduling and the actual start. */
export async function senderFor(db: DbOrTx, ctx: ServiceContext, mailing: MailingRow): Promise<Sender> {
  if (mailing.accountId) {
    const sender = await pinnedSender(db, mailing.accountId);
    if (!sender || isSwitchedOff(sender))
      throw fieldError("accountId", "This email account is not active. Choose another one.");
    return sender;
  }
  const sender = await resolveSender(db, mailing.teamId);
  if (!canSend(sender)) throw fieldError("accountId", "No email account is set up yet");
  return checkDefault(ctx, sender);
}

/** Every batch uses the sender fixed at launch, even if a new default appears. */
export async function senderOf(
  db: DbOrTx,
  mailing: Pick<MailingRow, "accountId" | "accountChosen">,
): Promise<{ sender: Sender } | { problem: string }> {
  const sender =
    !mailing.accountId && mailing.accountChosen ? undefined : await pinnedSender(db, mailing.accountId);
  if (!sender) return { problem: "The email account of this mailing was deleted" };
  if (isSwitchedOff(sender)) return { problem: "The email account of this mailing is switched off" };
  if (!canSend(sender)) return { problem: "System email is not set up" };
  return { sender };
}

/** Only an automatic choice may be replaced, and never under a running batch. */
export async function accountForRetry(
  db: DbOrTx,
  ctx: ServiceContext,
  mailing: MailingRow,
): Promise<string | null> {
  const found = await senderOf(db, mailing);
  if ("sender" in found && mailing.accountId) return mailing.accountId;
  // Older mailings without an account predate accountChosen. Their retries also use the default.
  if (mailing.accountChosen === false || (mailing.accountChosen === null && !mailing.accountId)) {
    const sender = await resolveSender(db, mailing.teamId);
    if (canSend(sender)) {
      const accountId = checkDefault(ctx, sender).account?.id ?? null;
      if (mailing.status === "sending" && accountId !== mailing.accountId) {
        throw conflict("Wait for this mailing to finish before retrying with a different account.");
      }
      return accountId;
    }
  }
  if ("problem" in found) throw conflict(`${found.problem}. Nothing was sent.`);
  return null;
}
