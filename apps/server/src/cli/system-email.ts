import { z } from "zod";
import { systemEmailInputSchema, type SystemEmail } from "@crm/shared/api/system-email";
import { parseInput } from "../http/openapi";
import type { TestRecipient } from "../email/test-message";
import { getSystemEmail, testSystemEmail, updateSystemEmail } from "../modules/system-email/service";
import { UsageError } from "./io";
import type { OptionValues, Setting } from "./settings";

/** The recipient of a test message: the operator has no address of its own. */
export function recipientOf(options: OptionValues, usage: string): TestRecipient {
  if (options.to === undefined) throw new UsageError("Name the recipient with --to <address>.", usage);
  return { email: parseInput(z.object({ to: z.email() }), { to: options.to }).to, name: null };
}

/** The variables of earlier versions that are still set, as the page names them. */
function environmentHints({ environment }: SystemEmail): string[] {
  return environment.map(({ name, state }) =>
    state === "ignored"
      ? `${name} is still set in the environment and no longer read: delete it from .env`
      : `${name} is set in the environment and was not copied (docs/configuration.md)`,
  );
}

const TEST_USAGE = "cli settings test system-email --to <address>";

/** `system-email`: the mail server when no email account applies (Email accounts, /api/v1/system-email). */
export const systemEmail: Setting = {
  name: "system-email",
  label: "the mail server when no email account applies (Email accounts)",
  list: false,
  async rows(ctx) {
    const view = await getSystemEmail(ctx);
    const hints = environmentHints(view);
    if (!view.hasSmtpUrl) return [{ name: "system-email", state: "not set", hints }];
    const sender = view.sender.name ? `${view.sender.name} <${view.sender.email}>` : view.sender.email;
    return [
      {
        name: "system-email",
        state: view.smtpUrlReadable ? "set" : "incomplete",
        hints: [
          `server ${view.smtpUrlHint ?? "…"}`,
          `from ${sender}`,
          ...(view.smtpUrlReadable
            ? []
            : ["the saved SMTP URL can't be read with this ENCRYPTION_KEY: apply it again"]),
          ...hints,
        ],
      },
    ];
  },
  show: (ctx) => getSystemEmail(ctx),
  async apply(ctx, body) {
    return { json: await updateSystemEmail(ctx, parseInput(systemEmailInputSchema, body)) };
  },
  testOptions: { options: { to: { type: "string" } }, usage: TEST_USAGE },
  test: (ctx, _id, options) => testSystemEmail(ctx, recipientOf(options, TEST_USAGE)),
};
