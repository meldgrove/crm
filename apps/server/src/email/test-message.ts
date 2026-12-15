import type { EmailAccountTestResult } from "@crm/shared/api/email-accounts";
import { isOperator, type OperatorPrincipal, type UserPrincipal } from "../auth/principal";
import { getSetting } from "../core/settings";
import type { DbOrTx } from "../db/client";
import { failureWithCode } from "./errors";
import { smtpReply, type SmtpLogin } from "./smtp-reply";
import { renderSystemMail } from "./system-mail";
import {
  loginOf,
  sendMessage,
  SystemEmailUnreadableError,
  UnconfirmedDeliveryError,
  type Sender,
} from "./transport";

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

/** The app's own sentence, with the mail server's answer or the error's code. */
function failure(error: unknown, login: SmtpLogin): string {
  if (error instanceof SystemEmailUnreadableError || error instanceof UnconfirmedDeliveryError) {
    return error.message;
  }
  const reply = smtpReply(error, login);
  return reply
    ? `The email was not sent: the mail server answered "${reply}".`
    : failureWithCode("The email was not sent", error);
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
  let login: SmtpLogin = { user: "", pass: "" };
  try {
    login = loginOf(sender);
    await sendMessage(sender, { to: [to], subject: text.subject, ...mail });
    return { ok: true, message: `A test message was sent to ${to.email}.` };
  } catch (error) {
    return { ok: false, message: failure(error, login) };
  }
}
