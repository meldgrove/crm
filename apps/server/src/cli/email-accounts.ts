import {
  emailAccountCreateSchema,
  emailAccountPatchSchema,
  type EmailAccount,
} from "@crm/shared/api/email-accounts";
import { parseInput } from "../http/openapi";
import {
  createAccount,
  deleteAccount,
  getAccount,
  listAccounts,
  testImapAccount,
  testSmtp,
  updateAccount,
} from "../modules/email-accounts/service";
import { UsageError } from "./io";
import type { Setting, SettingRow } from "./settings";
import { recipientOf } from "./system-email";

/** What the account's card shows at a glance; never a secret. */
function row(account: EmailAccount): SettingRow {
  const hints = [
    `"${account.name}" ${account.fromName} <${account.fromEmail}>`,
    account.team ? `team ${account.team.label}` : "whole organization",
    ...(account.isDefault ? ["default"] : []),
    ...(account.isActive ? [] : ["inactive"]),
    `SMTP ${account.smtpHost}:${account.smtpPort} (${account.smtpSecurity})`,
    account.hasSmtpPassword ? "password saved" : "no password",
  ];
  if (account.imapEnabled) {
    hints.push(
      `IMAP ${account.imapHost}:${account.imapPort ?? ""}`,
      account.hasImapPassword ? "IMAP password saved" : "no IMAP password",
    );
  }
  if (account.hasInboundSecret) hints.push("inbound secret created");
  if (account.lastTestError) hints.push("the last test failed");
  // A user name without its password can't sign in.
  const incomplete =
    (account.smtpUser !== null && !account.hasSmtpPassword) ||
    (account.imapEnabled && !account.hasImapPassword);
  return { name: "email-accounts", id: account.id, state: incomplete ? "incomplete" : "set", hints };
}

const TEST_USAGE = "cli settings test email-accounts --id <id> --to <address> | --imap";

/** `email-accounts`: the mailboxes the CRM sends from and reads, a list (Email accounts, /api/v1/email-accounts). */
export const emailAccounts: Setting = {
  name: "email-accounts",
  label: "the mailboxes the CRM sends from and reads (Email accounts)",
  list: true,
  async rows(ctx) {
    const { items } = await listAccounts(ctx);
    return items.length === 0
      ? [{ name: "email-accounts", state: "not set", hints: ["no email accounts"] }]
      : items.map(row);
  },
  show: (ctx, id) => (id === undefined ? listAccounts(ctx) : getAccount(ctx, id)),
  async apply(ctx, body, id) {
    if (id !== undefined) {
      return { json: await updateAccount(ctx, id, parseInput(emailAccountPatchSchema, body)) };
    }
    const account = await createAccount(ctx, parseInput(emailAccountCreateSchema, body));
    return { json: account, note: `Added the email account ${account.name}. ID: ${account.id}` };
  },
  async remove(ctx, id) {
    const account = await getAccount(ctx, id);
    await deleteAccount(ctx, id);
    return `Deleted the email account ${account.name}.`;
  },
  testOptions: { options: { to: { type: "string" }, imap: { type: "boolean" } }, usage: TEST_USAGE },
  async test(ctx, id, options) {
    if (options.imap === true && options.to !== undefined) {
      throw new UsageError("Test one at a time: --to <address> or --imap.", TEST_USAGE);
    }
    return options.imap === true
      ? testImapAccount(ctx, id!)
      : testSmtp(ctx, id!, recipientOf(options, TEST_USAGE));
  },
};
