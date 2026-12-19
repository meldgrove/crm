import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { asc, eq } from "drizzle-orm";
import type { UserPrincipal } from "../../auth/principal";
import { getDb } from "../../db/client";
import { emailAccounts, emails, mailingRecipients, mailings, outboundMessages } from "../../db/schema";
import { queueMessage } from "../../email/outbox";
import { insertAccount, insertContact, jobsOf, runJobs } from "../../email/test-support";
import { clearTransportCache } from "../../email/transport";
import {
  contextFor,
  createTeam,
  createUser,
  resetDatabase,
  runTask,
  setSystemEmail,
} from "../../test/helpers";
import { deleteAccount } from "../email-accounts/service";
import {
  backToDraft,
  cancelMailing,
  createMailing,
  retryFailed,
  sendMailing,
  sendTest,
  startDueMailings,
} from "./service";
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

describe("mailing test copies", () => {
  const draft = (accountId?: string) =>
    createMailing(contextFor(manager), { name: "News", subject: "News", bodyHtml: "<p>News</p>", accountId });

  it("explains a switched-off choice just like a real send, even with a default", async () => {
    await account("office", true);
    const chosen = await account("chosen");
    const contact = await insertContact({ ownerId: manager.id, email: "guest@example.org" });
    const { id } = await createMailing(contextFor(manager), {
      name: "News",
      subject: "News",
      bodyHtml: "<p>News</p>",
      accountId: chosen.id,
      audience: { kind: "contacts", contactIds: [contact.id] },
    });
    await setActive(chosen.id, false);
    const refused = {
      status: 422,
      fields: { accountId: ["This email account is not active. Choose another one."] },
    };
    await expect(sendTest(contextFor(manager), id, {})).rejects.toMatchObject(refused);
    await expect(sendMailing(contextFor(manager), id, {})).rejects.toMatchObject(refused);
    expect(await getDb().select().from(outboundMessages)).toEqual([]);
  });

  it("keeps system email when a new default appears before the worker runs", async () => {
    await setSystemEmail(`smtp://127.0.0.1:${smtp.port}`, "System <system@example.org>");
    const { id } = await draft();
    await sendTest(contextFor(manager), id, {});
    await account("later", true);
    await runJobs(["email.send-outbound"]);
    expect(smtp.delivered).toEqual([manager.email]);
    expect(smtp.senders).toEqual(["system@example.org"]);
  });

  it("does not substitute a different account after a queued copy loses its sender", async () => {
    await account("office", true);
    const chosen = await account("chosen");
    const { id } = await draft(chosen.id);
    await sendTest(contextFor(manager), id, {});
    await deleteAccount(await superadmin(), chosen.id);
    await runJobs(["email.send-outbound"]);
    expect(smtp.delivered).toEqual([]);
    expect(await getDb().select().from(outboundMessages)).toMatchObject([{ status: "failed" }]);
  });
});

it("keeps system email across batches when a new default appears", async () => {
  await setSystemEmail(`smtp://127.0.0.1:${smtp.port}`, "System <system@example.org>");
  const id = await launch(null, 51);
  const jobs = await jobsOf("mailings.deliver");
  expect(jobs).toHaveLength(2);
  await runTask("mailings.deliver", jobs[0]!.payload);
  expect(await sentFrom()).toHaveLength(50);
  await account("later", true);
  await runTask("mailings.deliver", jobs[1]!.payload);
  const senders = await sentFrom();
  expect(senders).toHaveLength(51);
  expect(new Set(senders)).toEqual(new Set(["system@example.org"]));
  expect(await mailingRow(id)).toMatchObject({ status: "sent", accountId: null, accountChosen: false });
});

it("waits for the last batch before a retry can switch defaults", async () => {
  const first = await account("first", true);
  const id = await launch(null, 51);
  const jobs = await jobsOf("mailings.deliver");
  await getDb()
    .update(emailAccounts)
    .set({ isActive: false, isDefault: false })
    .where(eq(emailAccounts.id, first.id));
  await runTask("mailings.deliver", jobs[0]!.payload);
  const second = await account("second", true);
  await expect(retryFailed(contextFor(manager), id)).rejects.toMatchObject({ status: 409 });
  expect(await mailingRow(id)).toMatchObject({ status: "sending", accountId: first.id, failedCount: 50 });
  expect((await recipientsOf(id)).filter((r) => r.status === "pending")).toHaveLength(1);
  await runTask("mailings.deliver", jobs[1]!.payload);
  expect(smtp.delivered).toEqual([]);
  expect(await retryFailed(contextFor(manager), id)).toEqual({ requeued: 51 });
  expect(await mailingRow(id)).toMatchObject({ status: "sending", accountId: second.id });
});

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

  it.each(["off", "deleted"])("retries with a new default when the old one is %s", async (reason) => {
    const first = await account("first", true);
    const id = await launch(null);
    await getDb()
      .update(emailAccounts)
      .set({ isActive: false, isDefault: false })
      .where(eq(emailAccounts.id, first.id));
    await runJobs(["mailings.deliver"]);
    expect(smtp.delivered).toEqual([]);
    if (reason === "deleted") {
      await deleteAccount(await superadmin(), first.id);
      // The mailing predates the column that distinguishes chosen accounts from defaults.
      await getDb().update(mailings).set({ accountChosen: null }).where(eq(mailings.id, id));
      await setSystemEmail(`smtp://127.0.0.1:${smtp.port}`, "System <system@example.org>");
    }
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

describe("the default account of another team", () => {
  const REFUSED = "You can't send from this team's default account. Choose another one.";
  const inAnHour = () => new Date(Date.now() + 3_600_000).toISOString();

  async function boardDraft(values: Partial<typeof mailings.$inferInsert> = {}) {
    const team = await createTeam("Board");
    const board = await account("board", true);
    await getDb().update(emailAccounts).set({ teamId: team.id }).where(eq(emailAccounts.id, board.id));
    const contact = await insertContact({ ownerId: manager.id, email: "person@example.org" });
    const [row] = await getDb()
      .insert(mailings)
      .values({
        name: "Board news",
        subject: "News",
        bodyHtml: "<p>Our news.</p>",
        audience: { kind: "contacts", contactIds: [contact.id] },
        ownerId: manager.id,
        teamId: team.id,
        ...values,
      })
      .returning();
    return { team, board, id: row!.id };
  }

  it("is refused for managers outside the team, now and for later", async () => {
    const { team, id } = await boardDraft();
    const refused = { status: 422, fields: { accountId: [REFUSED] } };
    await expect(sendTest(contextFor(manager), id, {})).rejects.toMatchObject(refused);
    expect(await getDb().select().from(outboundMessages)).toEqual([]);
    await expect(sendMailing(contextFor(manager), id, {})).rejects.toMatchObject(refused);
    await expect(sendMailing(contextFor(manager), id, { scheduledAt: inAnHour() })).rejects.toMatchObject(
      refused,
    );
    expect(await mailingRow(id)).toMatchObject({ status: "draft", accountId: null });

    const contactIds = [(await insertContact({ teamId: team.id, email: "board@example.org" })).id];
    await getDb()
      .update(mailings)
      .set({ audience: { kind: "contacts", contactIds } })
      .where(eq(mailings.id, id));
    const colleague = await createUser({ role: "manager", teams: [{ id: team.id }] });
    await sendMailing(contextFor(colleague), id, {});
    await runJobs(["mailings.deliver"]);
    expect(await sentFrom()).toEqual(["board@example.org"]);
  });

  it("still goes out when someone of the team chose the account", async () => {
    const { board, id } = await boardDraft();
    await getDb().update(mailings).set({ accountId: board.id }).where(eq(mailings.id, id));
    await sendMailing(contextFor(manager), id, {});
    await runJobs(["mailings.deliver"]);
    expect(await sentFrom()).toEqual(["board@example.org"]);
  });

  it("doesn't take over a scheduled start or a retry", async () => {
    const { team, id } = await boardDraft({
      status: "scheduled",
      scheduledAt: new Date(Date.now() - 1000),
      sentByKind: "user",
      sentById: manager.id,
      sentByLabel: manager.name,
    });
    await startDueMailings();
    expect(await mailingRow(id)).toMatchObject({ status: "failed", startedAt: null, lastError: REFUSED });

    const office = await account("office", true);
    const started = await launch(null);
    await setActive(office.id, false);
    await runJobs(["mailings.deliver"]);
    await getDb().update(mailings).set({ teamId: team.id }).where(eq(mailings.id, started));
    const retry = () => retryFailed(contextFor(manager), started);
    await expect(retry()).rejects.toMatchObject({ message: REFUSED });
    await deleteAccount(await superadmin(), office.id);
    await expect(retry()).rejects.toMatchObject({ message: REFUSED });
    expect(smtp.delivered).toEqual([]);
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
