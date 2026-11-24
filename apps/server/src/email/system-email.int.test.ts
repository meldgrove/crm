import { spawn } from "node:child_process";
import { createServer, type AddressInfo } from "node:net";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { resetConfigForTests } from "../config";
import { decryptSecret } from "../core/crypto";
import { getDb } from "../db/client";
import { auditLog, emailAccounts, mailingRecipients, mailings, outboundMessages } from "../db/schema";
import { logger } from "../logger";
import { SERVER_ROOT } from "../paths";
import { fakeSmtp, type FakeSmtp } from "../modules/mailings/test-support";
import { startMailing } from "../modules/mailings/start";
import { contextFor, createUser, resetDatabase, runTask, setSystemEmail } from "../test/helpers";
import { queueMessage } from "./outbox";
import { changeSystemEmail, importSystemEmail, readSystemEmail, systemEmailView } from "./system-email";
import { insertAccount, insertContact, jobsOf, mailTo, runJobs, uniqueAddress } from "./test-support";
import { clearTransportCache, resolveSender } from "./transport";

const OTHER_KEY = Buffer.alloc(32, 9).toString("base64");
const ENCRYPTION_KEY = process.env.ENCRYPTION_KEY!;

async function freePort(): Promise<number> {
  const server = createServer().listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

/** The environment of a process of an earlier version. */
function environment(values: { SMTP_URL?: string; MAIL_FROM?: string; ENCRYPTION_KEY?: string }) {
  for (const name of ["SMTP_URL", "MAIL_FROM"] as const) {
    if (values[name] === undefined) delete process.env[name];
    else process.env[name] = values[name];
  }
  process.env.ENCRYPTION_KEY = values.ENCRYPTION_KEY ?? ENCRYPTION_KEY;
  resetConfigForTests();
}

const imports = () => getDb().select().from(auditLog).where(eq(auditLog.action, "system_email.imported"));
const url = async () => {
  const { smtpUrlEncrypted } = await readSystemEmail(getDb());
  return smtpUrlEncrypted && decryptSecret(smtpUrlEncrypted);
};

const message = (to: string) => ({
  kind: "invitation",
  to: { email: to },
  subject: "Invitation",
  html: "<p>H</p>",
  text: "H",
});

const SECRET_URL = "smtps://relay:env-secret-42@smtp.example.org:465?tls.rejectUnauthorized=false";
const FROM = "Example Nonprofit <crm@example.org>";

let smtp: FakeSmtp | undefined;
let warnings: unknown[][];
let infos: unknown[][];

beforeEach(async () => {
  await resetDatabase();
  warnings = [];
  infos = [];
  vi.spyOn(logger, "warn").mockImplementation((...args: unknown[]) => void warnings.push(args));
  vi.spyOn(logger, "info").mockImplementation((...args: unknown[]) => void infos.push(args));
});

afterEach(async () => {
  vi.restoreAllMocks();
  environment({});
  clearTransportCache();
  await smtp?.close();
  smtp = undefined;
});

describe("the variables of earlier versions", () => {
  it("are copied once, unchanged, and recorded without their values", async () => {
    environment({ SMTP_URL: SECRET_URL, MAIL_FROM: FROM });
    await importSystemEmail(getDb());
    expect(await url()).toBe(SECRET_URL);
    const stored = await readSystemEmail(getDb());
    expect(JSON.stringify(stored)).not.toContain("env-secret-42");
    expect(systemEmailView(stored)).toEqual({
      hasSmtpUrl: true,
      smtpUrlHint: "smtps://…@smtp.example.org:465",
      smtpUrlReadable: true,
      from: FROM,
      sender: { name: "Example Nonprofit", email: "crm@example.org" },
      environment: [
        { name: "SMTP_URL", state: "ignored" },
        { name: "MAIL_FROM", state: "ignored" },
      ],
    });
    expect(await imports()).toMatchObject([
      {
        actorKind: "environment",
        actorId: null,
        actorLabel: "SMTP_URL, MAIL_FROM",
        category: "security",
        changes: { smtpUrl: "(set)", from: FROM },
      },
    ]);
    expect(infos).toEqual([
      [
        { variables: ["SMTP_URL", "MAIL_FROM"] },
        "system email copied from the environment into the database",
      ],
    ]);
    // One warning names what can be deleted.
    expect(warnings).toEqual([
      [{ variables: ["SMTP_URL", "MAIL_FROM"] }, expect.stringContaining("Delete them from .env")],
    ]);
    expect(JSON.stringify([infos, warnings])).not.toContain("env-secret-42");
  });

  it("are never read again: the database wins, also after an administrator clears a field", async () => {
    environment({ SMTP_URL: SECRET_URL, MAIL_FROM: FROM });
    await importSystemEmail(getDb());
    environment({ SMTP_URL: "smtp://other.example.org", MAIL_FROM: "other@example.org" });
    await importSystemEmail(getDb());
    expect(await url()).toBe(SECRET_URL);
    await getDb().transaction((tx) =>
      changeSystemEmail(tx, null, (stored) => ({
        ...stored,
        smtpUrlEncrypted: null,
        smtpUrlHint: null,
        from: null,
      })),
    );
    await importSystemEmail(getDb());
    expect(await readSystemEmail(getDb())).toMatchObject({ smtpUrlEncrypted: null, from: null });
    expect(await imports()).toHaveLength(1);
    expect(warnings).toHaveLength(3);
  });

  it("do not replace what is set in the app, and fill what is not", async () => {
    await setSystemEmail("smtp://set-in-app.example.org", null);
    environment({ SMTP_URL: SECRET_URL, MAIL_FROM: FROM });
    await importSystemEmail(getDb());
    expect(await url()).toBe("smtp://set-in-app.example.org");
    expect((await readSystemEmail(getDb())).from).toBe(FROM);
    expect(await imports()).toMatchObject([{ actorLabel: "MAIL_FROM", changes: { from: FROM } }]);
  });

  it("are copied by one of the processes that start together", async () => {
    environment({ SMTP_URL: SECRET_URL, MAIL_FROM: FROM });
    await Promise.all([1, 2, 3, 4].map(() => importSystemEmail(getDb())));
    expect(await imports()).toHaveLength(1);
    expect(infos).toHaveLength(1);
  });

  it("are left alone when SMTP_URL was never usable, until it is", async () => {
    environment({ SMTP_URL: "smtp.example.org:587" });
    await importSystemEmail(getDb());
    expect(await url()).toBeNull();
    expect(systemEmailView(await readSystemEmail(getDb())).environment).toEqual([
      { name: "SMTP_URL", state: "not_copied" },
    ]);
    expect(warnings).toEqual([[{ variables: ["SMTP_URL"] }, expect.stringContaining("was not copied")]]);
    environment({ SMTP_URL: "smtp://smtp.example.org:587" });
    await importSystemEmail(getDb());
    expect(await url()).toBe("smtp://smtp.example.org:587");
  });

  it("change nothing when none is set", async () => {
    environment({});
    await importSystemEmail(getDb());
    expect([...infos, ...warnings]).toEqual([]);
    expect(await getDb().select().from(auditLog)).toEqual([]);
  });

  it("keep sending as before: a user name without a password, a bare sender", async () => {
    smtp = await fakeSmtp();
    environment({ SMTP_URL: `smtp://relay@127.0.0.1:${smtp.port}`, MAIL_FROM: "crm@example.org" });
    await importSystemEmail(getDb());
    expect(await resolveSender(getDb(), null)).toMatchObject({
      account: null,
      fromEmail: "crm@example.org",
      fromName: "Meldgrove CRM",
    });
    const id = await queueMessage(getDb(), message("relay@example.org"));
    await runTask("email.send-outbound", { messageId: id });
    expect(smtp.delivered).toEqual(["relay@example.org"]);
  });

  it("are copied by a process that starts with them", async () => {
    const port = await freePort();
    const start = (role: string) =>
      new Promise<{ code: number | null; output: string }>((resolve, reject) => {
        const child = spawn(process.execPath, ["--import", "tsx", path.join(SERVER_ROOT, "src/main.ts")], {
          cwd: SERVER_ROOT,
          env: {
            ...process.env,
            NODE_ENV: "production",
            LOG_LEVEL: "info",
            APP_ROLE: role,
            PORT: String(port),
            SMTP_URL: SECRET_URL,
            MAIL_FROM: FROM,
          },
          timeout: 25_000,
        });
        let output = "";
        const read = (chunk: Buffer) => {
          output += chunk.toString();
          if (/web server listening|worker started/.test(output)) child.kill("SIGTERM");
        };
        child.stdout.on("data", read);
        child.stderr.on("data", read);
        child.on("error", reject);
        child.on("close", (code) => resolve({ code, output }));
      });
    const worker = await start("worker");
    expect(worker).toMatchObject({ code: 0 });
    expect(worker.output).toContain("system email copied from the environment");
    expect(worker.output).toContain("no longer read");
    expect(worker.output).not.toContain("env-secret-42");
    expect(await url()).toBe(SECRET_URL);
    const web = await start("web");
    expect(web).toMatchObject({ code: 0 });
    expect(web.output).not.toContain("system email copied");
    expect(web.output).toContain("no longer read");
    expect(await imports()).toHaveLength(1);
  });
});

describe("the system email", () => {
  it("is used only when no email account applies, and a change takes effect at once", async () => {
    const db = getDb();
    expect(await resolveSender(db, null)).toMatchObject({
      account: null,
      systemUrl: null,
      fromEmail: "no-reply@localhost",
      fromName: "Meldgrove CRM",
    });
    await setSystemEmail();
    const to = uniqueAddress("system");
    const first = await queueMessage(db, message(to));
    await runTask("email.send-outbound", { messageId: first });
    expect(await mailTo(to)).toMatchObject([{ From: { Address: "crm@example.org", Name: "CRM Test" } }]);

    smtp = await fakeSmtp();
    await setSystemEmail(`smtp://127.0.0.1:${smtp.port}`);
    const second = await queueMessage(db, message("second@example.org"));
    await runTask("email.send-outbound", { messageId: second });
    expect(smtp.delivered).toEqual(["second@example.org"]);

    const { account } = await insertAccount();
    expect(await resolveSender(db, null)).toMatchObject({
      account: { id: account.id },
      systemUrl: null,
      fromEmail: "office@example.org",
    });
    await db.update(emailAccounts).set({ isActive: false }).where(eq(emailAccounts.id, account.id));
    expect(await resolveSender(db, null, account.id)).toMatchObject({ account: null });
  });

  it("fails messages when nothing is set up, as before", async () => {
    const id = await queueMessage(getDb(), message("nobody@example.org"));
    await expect(runTask("email.send-outbound", { messageId: id }, 10)).rejects.toThrow(
      "No email account and no system email is set up",
    );
    const [row] = await getDb().select().from(outboundMessages);
    expect(row).toMatchObject({ status: "failed" });
  });
});

describe("a system email that can't be read with this ENCRYPTION_KEY", () => {
  it("keeps queued messages waiting, also on their last attempt, and sends them afterwards", async () => {
    const db = getDb();
    const to = uniqueAddress("waits");
    const id = await queueMessage(db, message(to));
    await setSystemEmail();
    environment({ ENCRYPTION_KEY: OTHER_KEY });
    expect(systemEmailView(await readSystemEmail(db))).toMatchObject({
      hasSmtpUrl: true,
      smtpUrlHint: "smtp://localhost:1025",
      smtpUrlReadable: false,
    });
    await runTask("email.send-outbound", { messageId: id }, 10);
    const row = async () => (await db.select().from(outboundMessages).where(eq(outboundMessages.id, id)))[0]!;
    expect(await row()).toMatchObject({ status: "pending", attempts: 0 });
    expect((await row()).lastError).toContain("can't be read with this ENCRYPTION_KEY");
    const [job] = await jobsOf("email.send-outbound");
    expect(job!.payload).toEqual({ messageId: id });
    expect(job!.runAt.getTime()).toBeGreaterThan(Date.now() + 5 * 60_000);

    // Entered again (here: the key is back), the message goes out.
    environment({});
    await runJobs(["email.send-outbound"]);
    expect(await row()).toMatchObject({ status: "sent", lastError: null });
    expect(await mailTo(to)).toHaveLength(1);
  });

  it("keeps the recipients of a mailing waiting without using up their attempts", async () => {
    const db = getDb();
    await setSystemEmail();
    const manager = await createUser({ role: "manager" });
    const to = uniqueAddress("mailing");
    const contact = await insertContact({ ownerId: manager.id, email: to });
    const { mailingId } = await db.transaction((tx) =>
      startMailing(tx, contextFor(manager), {
        name: "News",
        subject: "News",
        bodyHtml: "<p>News</p>",
        audience: { kind: "contacts", contactIds: [contact.id] },
      }),
    );
    environment({ ENCRYPTION_KEY: OTHER_KEY });
    await runJobs(["mailings.deliver"], 8);
    const recipient = async () =>
      (await db.select().from(mailingRecipients).where(eq(mailingRecipients.mailingId, mailingId)))[0]!;
    expect(await recipient()).toMatchObject({ status: "pending", attempts: 0 });
    const status = () =>
      db
        .select({ status: mailings.status })
        .from(mailings)
        .where(and(eq(mailings.id, mailingId)));
    expect(await status()).toEqual([{ status: "sending" }]);
    environment({});
    await runJobs(["mailings.deliver"]);
    expect(await recipient()).toMatchObject({ status: "sent" });
    expect(await status()).toEqual([{ status: "sent" }]);
    expect(await mailTo(to)).toHaveLength(1);
  });
});
