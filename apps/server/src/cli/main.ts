import { AppError, databaseErrorCode } from "../http/errors";
import { logger } from "../logger";
import { attendance } from "./attendance";
import { emailAccounts } from "./email-accounts";
import { UsageError, type CliIo } from "./io";
import { modules } from "./modules";
import { organization } from "./organization";
import { recordBackup } from "../modules/status/monitor";
import { rotateSecretsCommand } from "./rotate-secrets";
import { settingsCommand, type Setting } from "./settings";
import { systemEmail } from "./system-email";
import { tokensCommand } from "./tokens";
import { staffCommand } from "./staff";
import { webhooks } from "./webhooks";
import { transferEvents } from "./transfer-events";

/** The settings of the admin pages. */
export const SETTINGS: Setting[] = [organization, systemEmail, emailAccounts, webhooks, attendance, modules];

const DOCS = "docs/deployment.md#settings-from-the-command-line in https://github.com/meldgrove/crm";

function help(): string {
  const width = Math.max(...SETTINGS.map((setting) => setting.name.length));
  return `Meldgrove CRM: the operator command. On a server with compose.yaml:
  docker compose run --rm -T migrate cli <command>
Commands that print a secret (cli tokens create, adding a webhook), whose output
Docker's log must not keep:
  (umask 077; set -C; docker compose exec -T app cli <command> > file)
In a terminal of the app's container (Coolify): cli <command>

  cli backup-completed                            record a successful backup for monitoring

Legacy event transfer (with the old CRM stopped):
  cli transfer-events inventory                    count records and deliveries
  cli transfer-events export                       private JSON on stdout
  cli transfer-events retain                       stage CRM 0.3 events for local upgrade

Staff sign-in:
  cli staff status                                 active revision and CRM IDs
  cli staff plan < mapping.json                    validate the full mapping without changes
  cli staff apply --review HASH < mapping.json     activate the reviewed mapping
  cli staff rollback --revision UUID               restore the preceding policy
  cli staff bundle-first [--review HASH] < first.json   review or create a bundled superadmin
  cli staff bundle-inventory                       prepare an external OIDC transfer on a copy
  cli staff bundle [--review HASH] < review.json    review or apply the transfer

Settings:
  cli settings list [--json]                       every setting: set, not set or incomplete, with hints
  cli settings show <name> [--id <id>]             the setting as JSON, as the admin page reads it
  cli settings apply <name> [--id <id>] < body.json
                                                   save the admin page's JSON body from stdin;
                                                   a list without --id: add an entry;
                                                   a webhook with "isActive": true: also enable it
  cli settings remove <name> --id <id>             remove an entry of a list
  cli settings test system-email --to <address>    send a test message
  cli settings test email-accounts --id <id> --to <address> | --imap
                                                   send a test message, or open the mailbox
  cli settings test webhooks --id <id>             send a test event

Tokens (alone on stdout, shown once):
  cli tokens create api-key --name <name> --role viewer|member|manager --scopes <scope>,<scope>
                    [--description <text>] [--expires <ISO date-time>|never]
  cli tokens create inbound-secret --account <id>  for the inbound webhooks of an email account
  cli tokens create webhook-secret --webhook <id>  a new signing secret
  cli tokens list [--json]                         the API keys
  cli tokens revoke <id>                           revoke an API key

  cli rotate-secrets                               encrypt stored credentials again with the first ENCRYPTION_KEY

  cli help                                         this text

Setting names:
${SETTINGS.map((setting) => `  ${setting.name.padEnd(width)}  ${setting.label}`).join("\n")}

Secrets go only on stdin, never in an argument; output shows hints only.
Adding a webhook prints its signing secret once, as "secret": run it with exec.
Exit codes: 0 done, 1 refused (the page's message on stderr), 2 wrong command
or a body that is not JSON. Example bodies: ${DOCS}
`;
}

/**
 * What went wrong, for stderr, with the page's messages. A database error
 * gets the page's generic message: its text can quote values.
 */
function report(error: unknown, io: CliIo): number {
  if (error instanceof UsageError) {
    io.err(
      `${error.message}\n${error.usage ? `Usage: ${error.usage}\n` : ""}Run "cli help" for the commands.\n`,
    );
    return 2;
  }
  if (error instanceof AppError) {
    const fields = Object.entries(error.fields ?? {});
    // A single field's message is the error's message.
    if (!fields.some(([, messages]) => messages.includes(error.message))) io.err(`${error.message}\n`);
    for (const [field, messages] of fields) io.err(`  ${field}: ${messages.join(" ")}\n`);
    return 1;
  }
  const code = databaseErrorCode(error);
  if (code && /^[0-9A-Z]{5}$/.test(code)) {
    io.err(`Something went wrong. Try again. (database error ${code})\n`);
    return 1;
  }
  logger.error({ err: error }, "command failed");
  io.err("Something went wrong. Try again.\n");
  return 1;
}

/** Runs `cli <args>` and returns the exit code. */
export async function runCli(args: string[], io: CliIo): Promise<number> {
  try {
    const [command, ...rest] = args;
    switch (command) {
      case "help":
      case "--help":
      case "-h":
        if (rest.length > 0) throw new UsageError("help takes no arguments.");
        io.out(help());
        return 0;
      case "backup-completed":
        if (rest.length) throw new UsageError("backup-completed takes no arguments.");
        await recordBackup();
        return 0;
      case "rotate-secrets":
        return await rotateSecretsCommand(rest, io);
      case "settings":
        return await settingsCommand(rest, io, SETTINGS);
      case "transfer-events":
        return await transferEvents(rest, io);
      case "staff":
        return await staffCommand(rest, io);
      case "tokens":
        return await tokensCommand(rest, io);
      case undefined:
        io.err(help());
        return 2;
      default:
        throw new UsageError("Unknown command.");
    }
  } catch (error) {
    return report(error, io);
  }
}
