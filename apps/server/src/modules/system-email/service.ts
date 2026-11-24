import type { EmailAccountTestResult } from "@crm/shared/api/email-accounts";
import type { SystemEmail, SystemEmailInput } from "@crm/shared/api/system-email";
import { requireAdminOrOperator, type AdminContext } from "../../core/context";
import { audit } from "../../core/audit";
import { changeSystemEmail, readSystemEmail, sealSmtpUrl, systemEmailView } from "../../email/system-email";
import { sendTestMessage, testRecipient, type TestRecipient } from "../../email/test-message";
import { canSend, systemEmailSender } from "../../email/transport";

/**
 * The system email (Admin → Email accounts → System email): the SMTP server
 * and sender of messages no email account applies to. Administrators only;
 * the SMTP URL is write-only.
 */
export async function getSystemEmail(ctx: AdminContext): Promise<SystemEmail> {
  requireAdminOrOperator(ctx);
  return systemEmailView(await readSystemEmail(ctx.db));
}

export async function updateSystemEmail(ctx: AdminContext, input: SystemEmailInput): Promise<SystemEmail> {
  const admin = requireAdminOrOperator(ctx);
  await ctx.db.transaction((tx) =>
    changeSystemEmail(tx, admin.id, async (stored) => {
      const from = input.from === undefined ? stored.from : input.from || null;
      const changes: Record<string, unknown> = {};
      if (input.smtpUrl !== undefined) changes.smtpUrl = input.smtpUrl === null ? "(removed)" : "(set)";
      if (from !== stored.from) changes.from = [stored.from, from];
      // A saved field, also an empty one, is never filled from the environment again.
      const imported = new Set(stored.imported);
      if (input.smtpUrl !== undefined) imported.add("SMTP_URL");
      if (input.from !== undefined) imported.add("MAIL_FROM");
      if (Object.keys(changes).length > 0) {
        await audit(tx, ctx, {
          action: "system_email.updated",
          category: "security",
          entityType: "system_email",
          changes,
        });
      } else if (imported.size === stored.imported.length) {
        return null;
      }
      return {
        ...stored,
        ...(input.smtpUrl === undefined ? {} : sealSmtpUrl(input.smtpUrl)),
        from,
        imported: [...imported],
      };
    }),
  );
  return getSystemEmail(ctx);
}

/** Sends a test message through the system email: to the administrator, or where the operator says. */
export async function testSystemEmail(
  ctx: AdminContext,
  operatorRecipient?: TestRecipient,
): Promise<EmailAccountTestResult> {
  const to = testRecipient(requireAdminOrOperator(ctx), operatorRecipient);
  const sender = await systemEmailSender(ctx.db);
  if (!canSend(sender)) return { ok: false, message: "No SMTP server is set up for the system email." };
  return sendTestMessage(ctx.db, sender, to, {
    subject: "Test message: system email",
    through: "the system email",
  });
}
