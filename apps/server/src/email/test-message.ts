import type { EmailAccountTestResult } from "@crm/shared/api/email-accounts";
import { isOperator, type OperatorPrincipal, type UserPrincipal } from "../auth/principal";
import { getSetting } from "../core/settings";
import type { DbOrTx } from "../db/client";
import { mailErrorMessage } from "./errors";
import { renderSystemMail } from "./system-mail";
import { sendMessage, type Sender } from "./transport";

export type TestRecipient = { email: string; name: string | null };

/** Where a test message goes: people get it themselves; only the operator names a recipient. */
export function testRecipient(
  admin: UserPrincipal | OperatorPrincipal,
  operatorRecipient: TestRecipient | undefined,
): TestRecipient {
  if (!isOperator(admin)) return { email: admin.email, name: admin.name };
  if (!operatorRecipient) throw new Error("The operator has no address of its own");
  return operatorRecipient;
}

/** Sends a test message now and says what happened, with the mail server's answer on failure. */
export async function sendTestMessage(
  db: DbOrTx,
  sender: Sender,
  to: TestRecipient,
  text: { subject: string; through: string },
): Promise<EmailAccountTestResult> {
  const mail = renderSystemMail({
    heading: "Test message",
    paragraphs: [
      `This message was sent through ${text.through} to check its SMTP settings.`,
      "If you can read it, sending works.",
    ],
    organizationName: await getSetting(db, "organizationName"),
  });
  try {
    await sendMessage(sender, { to: [to], subject: text.subject, ...mail });
    return { ok: true, message: `A test message was sent to ${to.email}.` };
  } catch (error) {
    return { ok: false, message: mailErrorMessage(error) };
  }
}
