import { API_KEY_ROLES, createApiKeySchema } from "@crm/shared/api/api-keys";
import { parseInput } from "../http/openapi";
import { createApiKey, listApiKeys, revokeApiKey } from "../modules/api-keys/service";
import { rotateInboundSecret } from "../modules/email-accounts/service";
import { rotateWebhookSecret } from "../modules/webhooks/service";
import { UsageError, type CliIo } from "./io";
import { contextOf, entryId, json, parse } from "./settings";

const USAGES = {
  "api-key":
    `cli tokens create api-key --name <name> --role ${API_KEY_ROLES.join("|")} --scopes <scope>,<scope> ` +
    "[--description <text>] [--expires <ISO date-time>|never]",
  "inbound-secret": "cli tokens create inbound-secret --account <id>",
  "webhook-secret": "cli tokens create webhook-secret --webhook <id>",
} as const;
type TokenKind = keyof typeof USAGES;
export const TOKEN_KINDS = Object.keys(USAGES) as TokenKind[];

const USAGE = "cli tokens create|list|revoke";

/** Issues a token. It goes alone to stdout, so that `> file` keeps only the token. */
async function create(kind: TokenKind, args: string[], io: CliIo): Promise<void> {
  const usage = USAGES[kind];
  const context = () => contextOf(`cli tokens create ${kind}`);
  const text = { type: "string" } as const;
  if (kind === "api-key") {
    const options = { name: text, role: text, scopes: text, description: text, expires: text };
    const values = parse(args, options, usage);
    for (const name of ["name", "role", "scopes"] as const) {
      if (values[name] === undefined) throw new UsageError(`Give --${name}.`, usage);
    }
    const scopes = String(values.scopes).split(",");
    const input = parseInput(createApiKeySchema, {
      name: values.name,
      role: values.role,
      scopes: scopes.map((scope) => scope.trim()).filter(Boolean),
      description: values.description,
      expiresAt: values.expires === "never" ? null : values.expires,
    });
    const { apiKey, token } = await createApiKey(context(), input);
    io.out(`${token}\n`);
    io.err(
      `Created the API key ${apiKey.name} (${apiKey.role}), ` +
        `${apiKey.expiresAt ? `valid until ${apiKey.expiresAt}` : "without an end date"}. ` +
        `ID: ${apiKey.id}. The key is not shown again.\n`,
    );
    return;
  }
  if (kind === "inbound-secret") {
    const id = entryId(parse(args, { account: text }, usage).account, usage);
    const { secret, inboundUrl, eventsUrl } = await rotateInboundSecret(context(), id);
    io.out(`${secret}\n`);
    io.err(
      `A secret the account had before stops working now. The mail server sends this one to ${inboundUrl} ` +
        `(messages) and ${eventsUrl} (delivery events). It is not shown again.\n`,
    );
    return;
  }
  const id = entryId(parse(args, { webhook: text }, usage).webhook, usage);
  const { webhook, secret } = await rotateWebhookSecret(context(), id);
  io.out(`${secret}\n`);
  io.err(
    `New signing secret for the webhook ${webhook.name}; the old one stops working now. ` +
      "It is not shown again.\n",
  );
}

/** `cli tokens …`: issue tokens, list and revoke API keys. Returns the exit code. */
export async function tokensCommand(args: string[], io: CliIo): Promise<number> {
  const [command, ...rest] = args;
  switch (command) {
    case "create": {
      const [kind, ...options] = rest;
      const known = TOKEN_KINDS.find((candidate) => candidate === kind);
      if (!known) {
        const message = kind === undefined || kind.startsWith("-") ? "Name a kind" : "Unknown kind";
        throw new UsageError(`${message}: ${TOKEN_KINDS.join(", ")}.`, "cli tokens create <kind>");
      }
      await create(known, options, io);
      return 0;
    }
    case "list": {
      const values = parse(rest, { json: { type: "boolean" } }, "cli tokens list [--json]");
      const { items } = await listApiKeys(contextOf("cli tokens list"));
      if (values.json === true) {
        io.out(json(items));
        return 0;
      }
      for (const key of items) {
        io.out(`api-key  ${key.id}  ${key.status.padEnd(7)}  ${key.prefix}…  ${key.role}  ${key.name}\n`);
      }
      return 0;
    }
    case "revoke": {
      const [value, ...options] = rest;
      const usage = "cli tokens revoke <id>";
      parse(options, {}, usage);
      const id = entryId(value, usage);
      const key = await revokeApiKey(contextOf("cli tokens revoke"), id);
      io.err(`Revoked the API key ${key.name}.\n`);
      return 0;
    }
    default:
      throw new UsageError(command ? "Unknown command." : "Name a command.", USAGE);
  }
}
