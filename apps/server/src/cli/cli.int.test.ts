import { spawn } from "node:child_process";
import path from "node:path";
import { asc, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { API_SCOPES } from "@crm/shared/roles";
import { resetConfigForTests } from "../config";
import { decryptSecret, sha256 } from "../core/crypto";
import { getDb } from "../db/client";
import { apiKeys, auditLog, emailAccounts, settings, webhookSubscriptions } from "../db/schema";
import { mailTo, uniqueAddress } from "../email/test-support";
import { logger } from "../logger";
import { startReceiver } from "../modules/webhooks/test-receiver";
import { SERVER_ROOT } from "../paths";
import { createUser, request, resetDatabase, signIn } from "../test/helpers";
import { runCli } from "./main";

const SMTP_PASSWORD = "smtp-password-7f3a";
const IMAP_PASSWORD = "imap-password-2c9e";
const SECRETS = [SMTP_PASSWORD, IMAP_PASSWORD];
const SYSTEM_URL = `smtps://crm:${SMTP_PASSWORD}@smtp.example.org:465`;

/** Everything the command printed in this test, and every log call. */
let printed: string[];

/** Runs `cli <args>` with `stdin` (a JSON value, or text as is). */
async function cli(args: string[], stdin?: unknown) {
  let stdout = "";
  let stderr = "";
  const code = await runCli(args, {
    readStdin: async () =>
      typeof stdin === "string" ? stdin : stdin === undefined ? "" : JSON.stringify(stdin),
    out: (text) => void (stdout += text),
    err: (text) => void (stderr += text),
  });
  printed.push(stdout, stderr);
  return { code, stdout, stderr, json: () => JSON.parse(stdout) as Record<string, unknown> };
}

/** The audit entries, oldest first: action, actor and command. */
async function audited() {
  const rows = await getDb().select().from(auditLog).orderBy(asc(auditLog.createdAt));
  return rows.map((row) => [row.action, row.actorKind, row.actorLabel, row.actorId]);
}

async function stored(key: string) {
  const [row] = await getDb().select().from(settings).where(eq(settings.key, key));
  return row;
}

beforeEach(async () => {
  await resetDatabase();
  printed = [];
  for (const level of ["trace", "debug", "info", "warn", "error", "fatal"] as const) {
    vi.spyOn(logger, level).mockImplementation((...args: unknown[]) => {
      printed.push(JSON.stringify(args));
    });
  }
});

afterEach(() => {
  // No secret in any output, message or log line of the test.
  for (const text of printed) for (const secret of SECRETS) expect(text).not.toContain(secret);
  vi.restoreAllMocks();
  delete process.env.WEBHOOK_ALLOW_HTTP;
  delete process.env.WEBHOOK_ALLOW_PRIVATE_NETWORKS;
  resetConfigForTests();
});

describe("cli settings list", () => {
  it("names every setting, set or not", async () => {
    const listed = await cli(["settings", "list"]);
    expect(listed).toMatchObject({ code: 0, stderr: "" });
    expect(listed.stdout).toBe(
      "organization    not set     Meldgrove CRM; language en; time zone UTC; currency EUR\n" +
        "system-email    not set\n" +
        "email-accounts  not set     no email accounts\n" +
        "webhooks        not set     no webhooks\n" +
        "attendance      not set\n" +
        "modules         set         all on\n",
    );
    const asJson = await cli(["settings", "list", "--json"]);
    expect(JSON.parse(asJson.stdout)).toMatchObject([
      { name: "organization", state: "not set" },
      { name: "system-email", state: "not set", hints: [] },
      { name: "email-accounts", state: "not set" },
      { name: "webhooks", state: "not set" },
      { name: "attendance", state: "not set" },
      { name: "modules", state: "set", hints: ["all on"] },
    ]);
  });
});

describe("cli settings … modules", () => {
  it("changes one module and records the operator", async () => {
    const applied = await cli(["settings", "apply", "modules"], { name: "deals", enabled: false });
    expect(applied.code).toBe(0);
    expect(applied.json()).toEqual({ deals: false, events: true, automation: true, mailings: true });
    expect((await cli(["settings", "show", "modules"])).json()).toEqual(applied.json());
    expect(await audited()).toEqual([["module.updated", "operator", "cli settings apply modules", null]]);
  });
});

describe("cli settings … system-email", () => {
  it("saves the server and the sender, hides the URL and sends a test message", async () => {
    const applied = await cli(["settings", "apply", "system-email"], {
      smtpUrl: SYSTEM_URL,
      from: "Example Nonprofit <crm@example.org>",
    });
    expect(applied).toMatchObject({ code: 0, stderr: "" });
    expect(applied.json()).toMatchObject({
      hasSmtpUrl: true,
      smtpUrlHint: "smtps://…@smtp.example.org:465",
      from: "Example Nonprofit <crm@example.org>",
    });
    const row = await stored("systemEmail");
    expect(JSON.stringify(row)).not.toContain(SMTP_PASSWORD);
    expect(decryptSecret((row!.value as { smtpUrlEncrypted: string }).smtpUrlEncrypted)).toBe(SYSTEM_URL);
    expect(row!.updatedBy).toBeNull();
    expect((await cli(["settings", "show", "system-email"])).stdout).toBe(applied.stdout);
    expect((await cli(["settings", "list"])).stdout).toContain(
      "system-email    set         server smtps://…@smtp.example.org:465; " +
        "from Example Nonprofit <crm@example.org>\n",
    );
    expect(await audited()).toEqual([
      ["system_email.updated", "operator", "cli settings apply system-email", null],
    ]);

    // The page shows the same, and an omitted URL keeps the saved one.
    const admin = await createUser({ role: "superadmin", password: "long-enough-password" });
    const cookie = await signIn(admin.email, "long-enough-password");
    expect((await request("GET", "/api/v1/system-email", { cookie })).body).toEqual(applied.json());
    const kept = await cli(["settings", "apply", "system-email"], { from: null });
    expect(kept.json()).toMatchObject({ hasSmtpUrl: true, from: null });

    await cli(["settings", "apply", "system-email"], { smtpUrl: "smtp://localhost:1025" });
    const to = uniqueAddress("operator");
    const tested = await cli(["settings", "test", "system-email", "--to", to]);
    expect(tested).toMatchObject({ code: 0, stderr: "" });
    expect(tested.json()).toEqual({ ok: true, message: `A test message was sent to ${to}.` });
    expect(await mailTo(to)).toMatchObject([{ Subject: "Test message: system email" }]);
  });

  it("refuses what the page refuses, with its message", async () => {
    expect(await cli(["settings", "apply", "system-email"], { smtpUrl: "smtp.example.org" })).toEqual(
      expect.objectContaining({
        code: 1,
        stdout: "",
        stderr: expect.stringContaining("Check the highlighted fields\n  smtpUrl: Enter a URL such as"),
      }),
    );
    expect(
      await cli(["settings", "apply", "system-email"], {
        smtpUrl: `smtp://crm:${SMTP_PASSWORD}@smtp.example.org?sendmail=true`,
      }),
    ).toMatchObject({ code: 1, stderr: expect.stringContaining("may only have these options") });
    expect(await stored("systemEmail")).toBeUndefined();
    const unset = await cli(["settings", "test", "system-email", "--to", "it@example.org"]);
    expect(unset).toMatchObject({
      code: 1,
      stderr: "No SMTP server is set up for the system email.\n",
    });
    expect(unset.json()).toMatchObject({ ok: false });
    expect(await cli(["settings", "test", "system-email", "--to", "nobody"])).toMatchObject({
      code: 1,
      stdout: "",
      stderr: "Check the highlighted fields\n  to: Invalid email address\n",
    });
    expect(await cli(["settings", "test", "system-email"])).toMatchObject({
      code: 2,
      stderr: expect.stringContaining("Name the recipient with --to <address>."),
    });
  });

  it("reports a saved URL that can't be read with this ENCRYPTION_KEY", async () => {
    await cli(["settings", "apply", "system-email"], { smtpUrl: SYSTEM_URL });
    const key = process.env.ENCRYPTION_KEY;
    process.env.ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
    resetConfigForTests();
    try {
      expect((await cli(["settings", "list"])).stdout).toMatch(
        /system-email {4}incomplete {2}server smtps:\/\/…@smtp\.example\.org:465; .*apply it again\n/,
      );
      const tested = await cli(["settings", "test", "system-email", "--to", "it@example.org"]);
      expect(tested.code).toBe(1);
      expect(tested.stderr).toContain("can't be read with this ENCRYPTION_KEY");
    } finally {
      process.env.ENCRYPTION_KEY = key;
      resetConfigForTests();
    }
  });
});

describe("cli settings … email-accounts", () => {
  const account = {
    name: "Office",
    fromName: "Example Association",
    fromEmail: "office@example.org",
    smtpHost: "localhost",
    smtpPort: 1025,
    smtpSecurity: "none",
  };

  it("adds, shows, changes, tests and removes an account", async () => {
    const refused = await cli(["settings", "apply", "email-accounts"], { ...account, imapEnabled: true });
    expect(refused).toMatchObject({
      code: 1,
      stdout: "",
      stderr: "  imapHost: Enter the IMAP server to read mail\n",
    });
    expect(await getDb().select().from(emailAccounts)).toHaveLength(0);

    const added = await cli(["settings", "apply", "email-accounts"], {
      ...account,
      smtpUser: "office",
      smtpPassword: SMTP_PASSWORD,
      imapPassword: IMAP_PASSWORD,
      isDefault: true,
    });
    expect(added.code).toBe(0);
    const id = added.json().id as string;
    expect(added.stderr).toBe(`Added the email account Office. ID: ${id}\n`);
    expect(added.json()).toMatchObject({ hasSmtpPassword: true, isDefault: true, hasInboundSecret: false });
    const [row] = await getDb().select().from(emailAccounts).where(eq(emailAccounts.id, id));
    expect(row!.smtpPasswordEncrypted).not.toContain(SMTP_PASSWORD);
    expect(decryptSecret(row!.smtpPasswordEncrypted!)).toBe(SMTP_PASSWORD);
    expect(row!.createdBy).toBeNull();
    expect((await cli(["settings", "show", "email-accounts", "--id", id])).stdout).toBe(added.stdout);
    expect((await cli(["settings", "show", "email-accounts"])).json()).toEqual({ items: [added.json()] });
    expect((await cli(["settings", "list"])).stdout).toContain(
      `email-accounts --id ${id}  set         "Office" Example Association <office@example.org>; ` +
        "whole organization; default; SMTP localhost:1025 (none); password saved\n",
    );

    const changed = await cli(["settings", "apply", "email-accounts", "--id", id], { name: "Main" });
    expect(changed.json()).toMatchObject({ id, name: "Main", hasSmtpPassword: true });
    await cli(["settings", "apply", "email-accounts", "--id", id], { smtpPassword: null });
    expect((await cli(["settings", "list"])).stdout).toContain(`${id}  incomplete  `);
    await cli(["settings", "apply", "email-accounts", "--id", id], { smtpUser: null });

    const to = uniqueAddress("operator");
    const tested = await cli(["settings", "test", "email-accounts", "--id", id, "--to", to]);
    expect(tested).toMatchObject({ code: 0, stderr: "" });
    expect(await mailTo(to)).toMatchObject([{ Subject: "Test message: Main" }]);
    const imap = await cli(["settings", "test", "email-accounts", "--id", id, "--imap"]);
    expect(imap).toMatchObject({ code: 1, stderr: "No IMAP server is configured.\n" });
    for (const wrong of [
      ["--id", id],
      ["--id", id, "--imap", "--to", to],
      ["--to", to],
    ]) {
      expect(await cli(["settings", "test", "email-accounts", ...wrong])).toMatchObject({ code: 2 });
    }

    const removed = await cli(["settings", "remove", "email-accounts", "--id", id]);
    expect(removed).toMatchObject({ code: 0, stdout: "", stderr: "Deleted the email account Main.\n" });
    expect(await cli(["settings", "show", "email-accounts", "--id", id])).toMatchObject({
      code: 1,
      stderr: "Not found\n",
    });
    expect(await audited()).toEqual([
      ["email_account.created", "operator", "cli settings apply email-accounts", null],
      ["email_account.updated", "operator", "cli settings apply email-accounts", null],
      ["email_account.updated", "operator", "cli settings apply email-accounts", null],
      ["email_account.updated", "operator", "cli settings apply email-accounts", null],
      ["email_account.deleted", "operator", "cli settings remove email-accounts", null],
    ]);
  });

  it("hands out the secret of the inbound webhooks alone on stdout", async () => {
    const added = await cli(["settings", "apply", "email-accounts"], account);
    const id = added.json().id as string;
    const created = await cli(["tokens", "create", "inbound-secret", "--account", id]);
    expect(created.code).toBe(0);
    expect(created.stdout).toMatch(/^whs_[\w-]{43}\n$/);
    expect(created.stderr).not.toContain(created.stdout.trim());
    expect(created.stderr).toContain(`http://localhost:3000/api/v1/inbound-email/${id}`);
    const [row] = await getDb().select().from(emailAccounts).where(eq(emailAccounts.id, id));
    expect(row!.inboundSecretHash).toBe(sha256(created.stdout.trim()));
    expect((await cli(["settings", "list"])).stdout).toContain("inbound secret created");
    expect((await audited()).at(-1)).toEqual([
      "email_account.inbound_secret_created",
      "operator",
      "cli tokens create inbound-secret",
      null,
    ]);
  });
});

describe("cli settings … webhooks", () => {
  it("adds one, shows its secret once, changes, tests, rotates and removes it", async () => {
    process.env.WEBHOOK_ALLOW_HTTP = "true";
    process.env.WEBHOOK_ALLOW_PRIVATE_NETWORKS = "true";
    resetConfigForTests();
    const receiver = await startReceiver();
    try {
      expect(
        await cli(["settings", "apply", "webhooks"], { name: "Hook", url: "ftp://x", topics: ["*"] }),
      ).toMatchObject({ code: 1, stdout: "", stderr: "  url: The URL must start with https://\n" });

      const added = await cli(["settings", "apply", "webhooks"], {
        name: "Hook",
        url: receiver.url,
        topics: ["contact.created", "contact.updated"],
      });
      expect(added.code).toBe(0);
      const { secret, ...webhook } = added.json();
      const id = webhook.id as string;
      expect(secret).toMatch(/^whsec_/);
      expect(added.stderr).toBe(
        `Added the webhook Hook. ID: ${id}\nThe signing secret is not shown again.\n`,
      );
      const row = async () =>
        (await getDb().select().from(webhookSubscriptions).where(eq(webhookSubscriptions.id, id)))[0]!;
      expect((await row()).secretEncrypted).not.toContain(secret);
      expect(decryptSecret((await row()).secretEncrypted)).toBe(secret);
      expect((await cli(["settings", "show", "webhooks", "--id", id])).json()).toEqual(webhook);
      expect(webhook.urlHint).toBe(`http://127.0.0.1:${receiver.port}`);
      expect(decryptSecret((await row()).url)).toBe(receiver.url);
      expect((await cli(["settings", "list"])).stdout).toContain(
        `webhooks --id ${id}  set         "Hook" http://127.0.0.1:${receiver.port}; active; 2 topics\n`,
      );

      const tested = await cli(["settings", "test", "webhooks", "--id", id]);
      expect(tested).toMatchObject({ code: 0, stderr: "" });
      expect(tested.json()).toEqual({ ok: true, message: "The receiver answered HTTP 200." });
      expect(receiver.requests).toHaveLength(1);
      receiver.respond = () => ({ status: 500 });
      expect(await cli(["settings", "test", "webhooks", "--id", id])).toMatchObject({
        code: 1,
        stderr: "The receiver answered HTTP 500\n",
      });

      const changed = await cli(["settings", "apply", "webhooks", "--id", id], { isActive: false });
      expect(changed.json()).toMatchObject({ id, status: "paused" });
      expect(changed.stdout).not.toContain("whsec_");

      // Disabled after repeated failures: saying it is active turns it back on, as the page's button.
      await getDb()
        .update(webhookSubscriptions)
        .set({ disabledAt: new Date(), consecutiveFailures: 20 })
        .where(eq(webhookSubscriptions.id, id));
      const renamed = await cli(["settings", "apply", "webhooks", "--id", id], { name: "Hook" });
      expect(renamed.json()).toMatchObject({ status: "disabled" });
      const enabled = await cli(["settings", "apply", "webhooks", "--id", id], { isActive: true });
      expect(enabled.json()).toMatchObject({ status: "active", consecutiveFailures: 0, disabledAt: null });

      const rotated = await cli(["tokens", "create", "webhook-secret", "--webhook", id]);
      expect(rotated.code).toBe(0);
      expect(rotated.stdout).toMatch(/^whsec_\S+\n$/);
      expect(rotated.stdout.trim()).not.toBe(secret);
      expect(decryptSecret((await row()).secretEncrypted)).toBe(rotated.stdout.trim());

      const removed = await cli(["settings", "remove", "webhooks", "--id", id]);
      expect(removed).toMatchObject({ code: 0, stdout: "", stderr: "Deleted the webhook Hook.\n" });
      expect(await audited()).toEqual([
        ["webhook.created", "operator", "cli settings apply webhooks", null],
        ["webhook.updated", "operator", "cli settings apply webhooks", null],
        ["webhook.updated", "operator", "cli settings apply webhooks", null],
        ["webhook.enabled", "operator", "cli settings apply webhooks", null],
        ["webhook.secret_rotated", "operator", "cli tokens create webhook-secret", null],
        ["webhook.deleted", "operator", "cli settings remove webhooks", null],
      ]);
      // Nothing but the two commands that hand a secret out printed one.
      expect(printed.filter((text) => text.includes("whsec_"))).toEqual([added.stdout, rotated.stdout]);
      expect(printed.filter((text) => text.includes("/hooks/crm"))).toEqual([]);

      // Another ENCRYPTION_KEY: the command asks for the URL again.
      const second = await cli(["settings", "apply", "webhooks"], {
        name: "Hook",
        url: receiver.url,
        topics: ["*"],
      });
      const key = process.env.ENCRYPTION_KEY;
      process.env.ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
      resetConfigForTests();
      const listed = await cli(["settings", "list"]);
      process.env.ENCRYPTION_KEY = key;
      resetConfigForTests();
      expect(listed.stdout).toContain(
        `webhooks --id ${String(second.json().id)}  incomplete  "Hook" …; active; all topics; ` +
          "the saved URL can't be read with this ENCRYPTION_KEY: apply it again\n",
      );
    } finally {
      await receiver.close();
    }
  });
});

describe("cli settings … organization", () => {
  it("saves the settings page's values", async () => {
    const applied = await cli(["settings", "apply", "organization"], {
      organizationName: "Example Friends",
      defaultTimeZone: "Europe/Berlin",
      requireTwoFactor: true,
    });
    expect(applied).toMatchObject({ code: 0, stderr: "" });
    expect(applied.json()).toMatchObject({
      values: { organizationName: "Example Friends", requireTwoFactor: true },
    });
    expect((await cli(["settings", "show", "organization"])).stdout).toBe(applied.stdout);
    expect((await cli(["settings", "list"])).stdout).toContain(
      "organization    set         Example Friends; language en; time zone Europe/Berlin; currency EUR\n",
    );
    expect(
      await cli(["settings", "apply", "organization"], { brandColor: "blue", defaultTimeZone: "Nowhere" }),
    ).toMatchObject({
      code: 1,
      stdout: "",
      stderr: expect.stringContaining("  defaultTimeZone: Choose a time zone from the list\n"),
    });
    expect((await stored("organizationName"))!.value).toBe("Example Friends");
    expect((await stored("organizationName"))!.updatedBy).toBeNull();
    expect(await audited()).toEqual([
      ["settings.updated", "operator", "cli settings apply organization", null],
    ]);
  });
});

describe("cli tokens", () => {
  const create = ["tokens", "create", "api-key", "--name", "Automation", "--role", "member"];

  it("creates an API key as the page does, alone on stdout, lists and revokes it", async () => {
    const created = await cli([...create, "--scopes", "contacts:read,contacts:write"]);
    expect(created.code).toBe(0);
    expect(created.stdout).toMatch(/^crm_[\w-]{43}\n$/);
    const token = created.stdout.trim();
    expect(created.stderr).not.toContain(token);
    const [key] = await getDb().select().from(apiKeys);
    expect(key).toMatchObject({
      name: "Automation",
      role: "member",
      scopes: ["contacts:read", "contacts:write"],
      keyHash: sha256(token),
      createdBy: null,
    });
    // One year, as the page's default.
    expect(key!.expiresAt!.getTime()).toBeGreaterThan(Date.now() + 364 * 86_400_000);
    expect((await request("GET", "/api/v1/contacts", { token })).status).toBe(200);
    // An API key never reaches the settings, also one the operator created.
    expect((await request("GET", "/api/v1/settings", { token })).status).toBe(403);
    expect((await request("GET", "/api/v1/api-keys", { token })).status).toBe(403);

    const listed = await cli(["tokens", "list"]);
    expect(listed.stdout).toBe(`api-key  ${key!.id}  active   ${key!.prefix}…  member  Automation\n`);
    expect((await cli(["tokens", "list", "--json"])).stdout).not.toContain(token);
    const revoked = await cli(["tokens", "revoke", key!.id]);
    expect(revoked).toMatchObject({ code: 0, stdout: "", stderr: "Revoked the API key Automation.\n" });
    expect((await request("GET", "/api/v1/contacts", { token })).status).toBe(401);
    expect(await audited()).toEqual([
      ["api_key.created", "operator", "cli tokens create api-key", null],
      ["api_key.revoked", "operator", "cli tokens revoke", null],
    ]);
  });

  it("takes an end date, or none, and refuses what the page refuses", async () => {
    const scopes = ["--scopes", "contacts:read"];
    expect((await cli([...create, ...scopes, "--expires", "never"])).code).toBe(0);
    expect((await cli([...create, ...scopes, "--expires", "2099-01-31T00:00:00Z"])).code).toBe(0);
    const ends = (await getDb().select().from(apiKeys)).map((key) => key.expiresAt?.toISOString() ?? null);
    expect(ends.sort()).toEqual(["2099-01-31T00:00:00.000Z", null]);
    const refusals: [string[], string][] = [
      [[...create, ...scopes, "--expires", "2001-01-31T00:00:00Z"], "expiresAt: Choose a date in the future"],
      [[...create, ...scopes, "--expires", "tomorrow"], "expiresAt: Invalid ISO datetime"],
      [[...create, "--scopes", "contacts:admin"], "scopes.0: Invalid option"],
      [[...create, "--scopes", ","], "scopes: Choose at least one scope"],
      [
        ["tokens", "create", "api-key", "--name", "A", "--role", "admin", ...scopes],
        'role: Invalid option: expected one of "viewer"|"member"|"manager"',
      ],
      [
        ["tokens", "create", "api-key", "--name", "A", "--role", "viewer", "--scopes", "contacts:write"],
        "scopes: Viewer keys can only have read scopes",
      ],
    ];
    for (const [args, message] of refusals) {
      const refused = await cli(args);
      expect(refused).toMatchObject({ code: 1, stdout: "" });
      expect(refused.stderr).toContain(message);
    }
    expect(await getDb().select().from(apiKeys)).toHaveLength(2);
    expect(API_SCOPES).toContain("contacts:read");
  });

  it("answers 2 to a wrong command and repeats no argument", async () => {
    const secret = "crm_typed-in-the-wrong-place";
    for (const args of [
      ["tokens"],
      ["tokens", "create"],
      ["tokens", "create", secret],
      ["tokens", "create", "api-key", "--name", "A"],
      [...create, "--scopes", "contacts:read", secret],
      [...create, "--scopes", "contacts:read", `--${secret}`],
      ["tokens", "create", "inbound-secret"],
      ["tokens", "create", "webhook-secret", "--webhook", secret],
      ["tokens", "revoke", secret],
      ["tokens", "revoke"],
      ["tokens", "list", secret],
      ["tokens", secret],
    ]) {
      const wrong = await cli(args);
      expect(wrong, args.join(" ")).toMatchObject({ code: 2, stdout: "" });
      expect(wrong.stderr).not.toContain(secret);
      expect(wrong.stderr).toContain("cli help");
    }
    expect(await getDb().select().from(apiKeys)).toHaveLength(0);
  });
});

describe("wrong commands", () => {
  it("answer 2, repeat no argument and change nothing", async () => {
    const id = crypto.randomUUID();
    for (const args of [
      [SMTP_PASSWORD],
      ["settings"],
      ["settings", SMTP_PASSWORD],
      ["settings", "list", SMTP_PASSWORD],
      ["settings", "apply"],
      ["settings", "apply", SMTP_PASSWORD],
      ["settings", "apply", "system-email", SMTP_PASSWORD],
      ["settings", "apply", "system-email", `--smtp-url=${SMTP_PASSWORD}`],
      ["settings", "apply", "system-email", "--id", id],
      ["settings", "apply", "webhooks", "--id", SMTP_PASSWORD],
      ["settings", "remove", "system-email", "--id", id],
      ["settings", "remove", "webhooks"],
      ["settings", "test", "organization"],
      ["settings", "test", "webhooks"],
      ["help", SMTP_PASSWORD],
    ]) {
      const wrong = await cli(args, {});
      expect(wrong, args.join(" ")).toMatchObject({ code: 2, stdout: "" });
      expect(wrong.stderr).not.toContain(SMTP_PASSWORD);
    }
    const notJson = await cli(["settings", "apply", "system-email"], `{"smtpUrl": "${SMTP_PASSWORD}`);
    expect(notJson).toMatchObject({ code: 2, stdout: "" });
    expect(notJson.stderr).toContain("The body on stdin is not JSON.");
    const wrongShape = await cli(["settings", "apply", "system-email"], `"${SMTP_PASSWORD}"`);
    expect(wrongShape).toMatchObject({ code: 1, stdout: "" });
    expect(await getDb().select().from(settings)).toHaveLength(0);
    expect(await audited()).toEqual([]);
  });

  it("help lists the commands and setting names", async () => {
    const help = await cli(["help"]);
    expect(help).toMatchObject({ code: 0, stderr: "" });
    for (const name of [
      "organization",
      "system-email",
      "email-accounts",
      "webhooks",
      "api-key",
      "inbound-secret",
      "webhook-secret",
      "docs/deployment.md#settings-from-the-command-line",
    ]) {
      expect(help.stdout).toContain(name);
    }
    expect(await cli([])).toMatchObject({ code: 2, stdout: "" });
  });
});

/** The command as its own process, as `cli` in the image runs it. */
function runProcess(
  args: string[],
  options: { stdin?: string; env?: Record<string, string>; readAfterMs?: number } = {},
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ["--import", "tsx", path.join(SERVER_ROOT, "src/cli.ts"), ...args],
      { cwd: SERVER_ROOT, env: { ...process.env, LOG_LEVEL: "trace", ...options.env }, timeout: 20_000 },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
    if (options.readAfterMs) {
      child.stdout.pause();
      setTimeout(() => child.stdout.resume(), options.readAfterMs);
    }
    child.on("error", reject);
    child.on("close", (code) => {
      printed.push(stdout, stderr);
      resolve({ code, stdout, stderr });
    });
    // A body over the limit is refused before all of it is read.
    child.stdin.on("error", () => undefined);
    child.stdin.end(options.stdin ?? "");
  });
}

describe("the cli process", () => {
  it("reads the body from stdin, keeps stdout for its output, logs to stderr and exits", async () => {
    const applied = await runProcess(["settings", "apply", "system-email"], {
      // With the byte order mark an editor may write.
      stdin: `\uFEFF${JSON.stringify({ smtpUrl: SYSTEM_URL })}`,
    });
    expect(applied.code).toBe(0);
    expect(JSON.parse(applied.stdout)).toMatchObject({ hasSmtpUrl: true });
    const listed = await runProcess(["settings", "list", "--json"]);
    expect(listed.code).toBe(0);
    expect(JSON.parse(listed.stdout)).toHaveLength(6);
    const refused = await runProcess(["settings", "apply", "system-email"], { stdin: "[]" });
    expect(refused).toMatchObject({ code: 1, stdout: "" });
    const unreachable = await runProcess(["settings", "list"], {
      env: { DATABASE_URL: `postgres://crm:${SMTP_PASSWORD}@127.0.0.1:9/crm` },
    });
    expect(unreachable).toMatchObject({ code: 1, stdout: "" });
    expect(unreachable.stderr).toContain("Something went wrong. Try again.");
    // A wrong command answers 2 also where the configuration is missing.
    for (const args of [
      ["settings", "list", "--nope"],
      ["settings", "apply", "system-email"],
      ["settings", "test", "system-email"],
      ["tokens", "create", "api-key"],
    ]) {
      expect(await runProcess(args, { env: { AUTH_SECRET: "" } })).toMatchObject({ code: 2, stdout: "" });
    }
    const tooLarge = await runProcess(["settings", "apply", "organization"], {
      stdin: JSON.stringify({ emailSignatureHtml: "x".repeat(600 * 1024) }),
    });
    expect(tooLarge).toMatchObject({ code: 1, stdout: "" });
    expect(tooLarge.stderr).toContain("The body is larger than 512 KiB");
  }, 60_000);

  it("writes all its output also to a slow reader", async () => {
    await getDb()
      .insert(emailAccounts)
      .values(
        Array.from({ length: 200 }, (_, index) => ({
          name: `Account ${index}`,
          fromName: "Example Association",
          fromEmail: `office${index}@example.org`,
          smtpHost: "smtp.example.org",
        })),
      );
    const shown = await runProcess(["settings", "show", "email-accounts"], { readAfterMs: 1500 });
    expect(shown.code).toBe(0);
    expect(shown.stdout.length).toBeGreaterThan(150_000);
    expect((JSON.parse(shown.stdout) as { items: unknown[] }).items).toHaveLength(200);
  }, 60_000);
});

it("sets the attendance integration without printing credentials", async () => {
  const token = "private-event-token";
  const applied = await cli(["settings", "apply", "attendance"], {
    action: "event",
    origin: "https://event.example.org",
    token,
  });
  expect(applied.code).toBe(0);
  expect(applied.stdout).not.toContain(token);
  const shown = await cli(["settings", "show", "attendance"]);
  expect(shown.json()).toMatchObject({
    sources: [{ provider: "event", account: "https://event.example.org" }],
  });
  expect(shown.stdout).not.toContain(token);
});
