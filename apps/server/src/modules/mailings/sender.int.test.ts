import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { asc, eq } from "drizzle-orm";
import type { UserPrincipal } from "../../auth/principal";
import { getDb } from "../../db/client";
import { emailAccounts, emails, mailingRecipients, mailings, outboundMessages } from "../../db/schema";
import { queueMessage } from "../../email/outbox";
import { insertAccount, insertContact, jobsOf, runJobs } from "../../email/test-support";
import { clearTransportCache } from "../../email/transport";
import { contextFor, createUser, resetDatabase, runTask } from "../../test/helpers";
import { deleteAccount } from "../email-accounts/service";
import { backToDraft, cancelMailing, retryFailed, startDueMailings } from "./service";
import { startMailing } from "./start";
import { fakeSmtp, type FakeSmtp } from "./test-support";

/** A mailing keeps the email account it was sent with: no other account takes over. */
let smtp: FakeSmtp;
let manager: UserPrincipal;

beforeEach(async () => {
  await resetDatabase();
  smtp = await fakeSmtp();
  manager = await createUser({ role: "manager" });
});

afterEach(async () => {
  clearTransportCache();
  await smtp.close();
});

const account = async (name: string, isDefault = false) =>
  (
    await insertAccount({
      name,
      fromEmail: `${name}@example.org`,
      isDefault,
      smtpHost: "127.0.0.1",
      smtpPort: smtp.port,
      smtpUser: null,
      smtpPasswordEncrypted: null,
    })
  ).account;

const setActive = (id: string, isActive: boolean) =>
  getDb().update(emailAccounts).set({ isActive }).where(eq(emailAccounts.id, id));

const superadmin = async () => contextFor(await createUser({ role: "superadmin" }));

async function launch(accountId: string | null, count = 2) {
  const contactIds: string[] = [];
  for (let index = 0; index < count; index++) {
    const email = `person${String(index).padStart(2, "0")}@example.org`;
    contactIds.push((await insertContact({ ownerId: manager.id, email })).id);
  }
  const { mailingId } = await getDb().transaction((tx) =>
    startMailing(tx, contextFor(manager), {
      name: "Autumn news",
      subject: "News",
      bodyHtml: "<p>Our news.</p>",
      accountId,
      audience: { kind: "contacts", contactIds },
    }),
  );
  return mailingId;
}

const mailingRow = async (id: string) =>
  (await getDb().select().from(mailings).where(eq(mailings.id, id)))[0]!;
const recipientsOf = (id: string) =>
  getDb()
    .select({ status: mailingRecipients.status, lastError: mailingRecipients.lastError })
    .from(mailingRecipients)
    .where(eq(mailingRecipients.mailingId, id))
    .orderBy(asc(mailingRecipients.email));
const sentFrom = async () =>
  (await getDb().select({ from: emails.fromEmail }).from(emails)).map((e) => e.from);
const OFF = "The email account of this mailing is switched off";

describe("a started mailing whose account is switched off", () => {
  it("stops with a reason instead of taking the default, and goes on with Retry failed", async () => {
    await account("default", true);
    const chosen = await account("chosen");
    const id = await launch(chosen.id);
    await setActive(chosen.id, false);
    await runJobs(["mailings.deliver"]);
    expect(smtp.delivered).toEqual([]);
    expect(await recipientsOf(id)).toEqual([
      { status: "failed", lastError: OFF },
      { status: "failed", lastError: OFF },
    ]);
    expect(await mailingRow(id)).toMatchObject({ status: "failed", failedCount: 2, lastError: OFF });
    // Not before the account is back.
    await expect(retryFailed(contextFor(manager), id)).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining(OFF),
    });
    expect(await mailingRow(id)).toMatchObject({ status: "failed", failedCount: 2 });
    await setActive(chosen.id, true);
    expect(await retryFailed(contextFor(manager), id)).toEqual({ requeued: 2 });
    await runJobs(["mailings.deliver"]);
    expect(await sentFrom()).toEqual(["chosen@example.org", "chosen@example.org"]);
    expect(await mailingRow(id)).toMatchObject({ status: "sent", sentCount: 2, lastError: null });
  });

  it("stops within a batch, too", async () => {
    await account("default", true);
    const chosen = await account("chosen");
    const id = await launch(chosen.id, 14);
    const [job] = await jobsOf("mailings.deliver");
    const run = runTask("mailings.deliver", job!.payload);
    while (smtp.delivered.length < 2) await new Promise((resolve) => setTimeout(resolve, 2));
    await setActive(chosen.id, false);
    await run;
    expect(smtp.delivered).toHaveLength(10);
    expect((await recipientsOf(id)).filter((row) => row.status === "failed")).toHaveLength(4);
    expect(await mailingRow(id)).toMatchObject({ status: "sent", sentCount: 10, failedCount: 4 });
    expect(new Set(await sentFrom())).toEqual(new Set(["chosen@example.org"]));
  });

  it("retries through the new default when nobody had chosen an account", async () => {
    const first = await account("first", true);
    const id = await launch(null);
    await getDb()
      .update(emailAccounts)
      .set({ isActive: false, isDefault: false })
      .where(eq(emailAccounts.id, first.id));
    await runJobs(["mailings.deliver"]);
    expect(smtp.delivered).toEqual([]);
    const second = await account("second", true);
    expect(await retryFailed(contextFor(manager), id)).toEqual({ requeued: 2 });
    await runJobs(["mailings.deliver"]);
    expect(await sentFrom()).toEqual(["second@example.org", "second@example.org"]);
    expect(await mailingRow(id)).toMatchObject({ status: "sent", accountId: second.id });
  });
});

describe("a scheduled mailing", () => {
  const schedule = async (accountId: string) => {
    const contact = await insertContact({ ownerId: manager.id, email: "person@example.org" });
    const [row] = await getDb()
      .insert(mailings)
      .values({
        name: "Autumn news",
        subject: "News",
        bodyHtml: "<p>Our news.</p>",
        audience: { kind: "contacts", contactIds: [contact.id] },
        accountId,
        ownerId: manager.id,
        status: "scheduled",
        scheduledAt: new Date(Date.now() - 1000),
        sentByKind: "user",
        sentById: manager.id,
        sentByLabel: manager.name,
      })
      .returning();
    return row!.id;
  };

  it("fails with a reason when its account is switched off, and can go back to draft", async () => {
    await account("default", true);
    const chosen = await account("chosen");
    const id = await schedule(chosen.id);
    await setActive(chosen.id, false);
    await startDueMailings();
    await runJobs(["mailings.deliver"]);
    expect(smtp.delivered).toEqual([]);
    expect(await mailingRow(id)).toMatchObject({
      status: "failed",
      lastError: "This email account is not active. Choose another one.",
    });
    expect(await backToDraft(contextFor(manager), id)).toMatchObject({ status: "draft" });
  });

  it("keeps its account from being deleted until it is cancelled", async () => {
    const chosen = await account("chosen");
    const id = await schedule(chosen.id);
    const admin = await superadmin();
    await expect(deleteAccount(admin, chosen.id)).rejects.toMatchObject({ status: 409 });
    expect((await mailingRow(id)).accountId).toBe(chosen.id);
    await cancelMailing(contextFor(manager), id);
    await deleteAccount(admin, chosen.id);
    expect(await getDb().select().from(emailAccounts)).toEqual([]);
  });
});

describe("deleting an email account", () => {
  it("waits for a mailing that is being sent, and the mailing never changes its sender afterwards", async () => {
    await account("default", true);
    const chosen = await account("chosen");
    const id = await launch(chosen.id);
    const admin = await superadmin();
    await expect(deleteAccount(admin, chosen.id)).rejects.toMatchObject({ status: 409 });
    await setActive(chosen.id, false);
    await runJobs(["mailings.deliver"]);
    await deleteAccount(admin, chosen.id);
    await expect(retryFailed(contextFor(manager), id)).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining("The email account of this mailing was deleted"),
    });
    await runJobs(["mailings.deliver"]);
    expect(smtp.delivered).toEqual([]);
    expect((await recipientsOf(id)).map((row) => row.status)).toEqual(["failed", "failed"]);
  });
});

describe("a single message whose account is switched off", () => {
  it("is not sent through another account and fails with a reason after its last attempt", async () => {
    await account("default", true);
    const chosen = await account("chosen");
    const contact = await insertContact({ ownerId: manager.id, email: "one@example.org" });
    const messageId = await queueMessage(getDb(), {
      kind: "one_to_one",
      to: { email: "one@example.org" },
      subject: "Hello",
      html: "<p>Hello</p>",
      text: "Hello",
      accountId: chosen.id,
      contactId: contact.id,
      logToTimeline: true,
    });
    await setActive(chosen.id, false);
    await expect(runTask("email.send-outbound", { messageId })).rejects.toThrow("switched off");
    expect(await getDb().select().from(outboundMessages)).toMatchObject([{ status: "pending", attempts: 1 }]);
    await expect(runTask("email.send-outbound", { messageId }, 10)).rejects.toThrow("switched off");
    expect(smtp.delivered).toEqual([]);
    expect(await getDb().select().from(outboundMessages)).toMatchObject([{ status: "failed" }]);
    expect(await getDb().select().from(emails)).toMatchObject([
      {
        status: "failed",
        fromEmail: "chosen@example.org",
        error: "The email account of this message is switched off",
      },
    ]);
  });
});
