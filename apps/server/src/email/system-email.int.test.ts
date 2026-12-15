import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { resetConfigForTests } from "../config";
import { decryptSecret } from "../core/crypto";
import { getDb } from "../db/client";
import { emailAccounts, mailingRecipients, mailings, outboundMessages, settings } from "../db/schema";
import { fakeSmtp, type FakeSmtp } from "../modules/mailings/test-support";
import { startMailing } from "../modules/mailings/start";
import { updateSystemEmail } from "../modules/system-email/service";
import { contextFor, createUser, resetDatabase, runTask, setSystemEmail } from "../test/helpers";
import { queueMessage } from "./outbox";
import { readSystemEmail, sealSmtpUrl, systemEmailView } from "./system-email";
import { insertAccount, insertContact, jobsOf, mailTo, runJobs, uniqueAddress } from "./test-support";
import { clearTransportCache, isSwitchedOff, resolveSender } from "./transport";

const OTHER_KEY = Buffer.alloc(32, 9).toString("base64");
const ENCRYPTION_KEY = process.env.ENCRYPTION_KEY!;

function setEncryptionKey(key: string) {
  process.env.ENCRYPTION_KEY = key;
  resetConfigForTests();
}

const message = (to: string) => ({
  kind: "invitation",
  to: { email: to },
  subject: "Invitation",
  html: "<p>H</p>",
  text: "H",
});

let smtp: FakeSmtp | undefined;

beforeEach(resetDatabase);

afterEach(async () => {
  setEncryptionKey(ENCRYPTION_KEY);
  clearTransportCache();
  await smtp?.close();
  smtp = undefined;
});

describe("a system email that 0.2.3 copied from SMTP_URL and MAIL_FROM", () => {
  it("keeps sending as before, unchanged by a save, also with options the page does not take", async () => {
    smtp = await fakeSmtp();
    const url = `smtp://relay@127.0.0.1:${smtp.port}?allowInternalNetworkInterfaces=true`;
    const imported = ["SMTP_URL", "MAIL_FROM"];
    await getDb()
      .insert(settings)
      .values({ key: "systemEmail", value: { ...sealSmtpUrl(url), from: "crm@example.org", imported } });
    const admin = contextFor(await createUser({ role: "superadmin" }));
    await updateSystemEmail(admin, { from: "office@example.org" });
    const stored = await readSystemEmail(getDb());
    expect(decryptSecret(stored.smtpUrlEncrypted!)).toBe(url);
    // After a rollback, 0.2.3 must not copy the variables again.
    expect(stored.imported).toEqual(imported);
    expect(await resolveSender(getDb(), null)).toMatchObject({
      account: null,
      fromEmail: "office@example.org",
      fromName: "Meldgrove CRM",
    });
    const id = await queueMessage(getDb(), message("relay@example.org"));
    await runTask("email.send-outbound", { messageId: id });
    expect(smtp.delivered).toEqual(["relay@example.org"]);
    await updateSystemEmail(admin, { smtpUrl: null });
    expect((await readSystemEmail(getDb())).imported).toEqual(imported);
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
    expect(await resolveSender(db, null)).toMatchObject({ account: null });
    // A chosen account is not replaced: the caller sees that it is switched off.
    const chosen = await resolveSender(db, null, account.id);
    expect(chosen).toMatchObject({ account: { id: account.id } });
    expect(isSwitchedOff(chosen)).toBe(true);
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
    setEncryptionKey(OTHER_KEY);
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
    setEncryptionKey(ENCRYPTION_KEY);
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
    setEncryptionKey(OTHER_KEY);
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
    setEncryptionKey(ENCRYPTION_KEY);
    await runJobs(["mailings.deliver"]);
    expect(await recipient()).toMatchObject({ status: "sent" });
    expect(await status()).toEqual([{ status: "sent" }]);
    expect(await mailTo(to)).toHaveLength(1);
  });
});
