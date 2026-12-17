import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { asc, eq } from "drizzle-orm";
import { getDb } from "../db/client";
import { emails, mailingRecipients, mailings, outboundMessages } from "../db/schema";
import { fakeSmtp, type FakeSmtp } from "../modules/mailings/test-support";
import { MAX_RECIPIENT_ATTEMPTS } from "../modules/mailings/delivery";
import { retryFailed } from "../modules/mailings/service";
import { startMailing } from "../modules/mailings/start";
import { testSystemEmail } from "../modules/system-email/service";
import { contextFor, createUser, resetDatabase, runTask, setSystemEmail } from "../test/helpers";
import { queueMessage } from "./outbox";
import { insertAccount, insertContact, jobsOf, runJobs } from "./test-support";
import { clearTransportCache } from "./transport";

/**
 * A mail server that took the whole message but whose answer never came: the
 * message may have been delivered, so it is never sent again by itself.
 */
let smtp: FakeSmtp | undefined;

beforeEach(resetDatabase);

afterEach(async () => {
  clearTransportCache();
  await smtp?.close();
  smtp = undefined;
});

/** The system email on the fake server, which gives up waiting after 300 ms. */
const useSystemEmail = () => setSystemEmail(`smtp://127.0.0.1:${smtp!.port}?socketTimeout=300`);

const useAccount = () =>
  insertAccount({
    smtpHost: "127.0.0.1",
    smtpPort: smtp!.port,
    smtpUser: null,
    smtpPasswordEncrypted: null,
  });

const recipientsOf = (mailingId: string) =>
  getDb()
    .select()
    .from(mailingRecipients)
    .where(eq(mailingRecipients.mailingId, mailingId))
    .orderBy(asc(mailingRecipients.email));

async function launch(addresses: string[]) {
  const user = await createUser({ role: "manager" });
  const manager = contextFor(user);
  const contactIds: string[] = [];
  for (const email of addresses) contactIds.push((await insertContact({ ownerId: user.id, email })).id);
  const { mailingId } = await getDb().transaction((tx) =>
    startMailing(tx, manager, {
      name: "Autumn news",
      subject: "News",
      bodyHtml: "<p>Our news.</p>",
      audience: { kind: "contacts", contactIds },
    }),
  );
  return { manager, mailingId };
}

const FAILURES = [
  ["the answer comes too late", { delay: 900 }, useSystemEmail],
  ["the connection closes after the body", "close", useAccount],
] as const;

describe.each(FAILURES)("a mailing, when %s", (_name, outcome, useSender) => {
  it("marks that recipient unclear, sends to the others and never sends it again", async () => {
    smtp = await fakeSmtp(
      () => null,
      (address) => (address.startsWith("a-lost") ? outcome : null),
    );
    await useSender();
    const { manager, mailingId } = await launch(["a-lost@example.org", "b-fine@example.org"]);
    await runJobs(["mailings.deliver"], 12);
    expect(await recipientsOf(mailingId)).toMatchObject([
      { status: "unknown", attempts: 1, lastError: expect.stringContaining("did not confirm") },
      { status: "sent" },
    ]);
    expect(smtp.delivered).toEqual(["a-lost@example.org", "b-fine@example.org"]);
    const [mailing] = await getDb().select().from(mailings).where(eq(mailings.id, mailingId));
    expect(mailing).toMatchObject({ status: "sent", sentCount: 1, failedCount: 0 });
    expect(await retryFailed(manager, mailingId)).toEqual({ requeued: 0 });
  });
});

describe("a mailing", () => {
  it("pauses after an unclear recipient, so a broken mail server leaves few of them", async () => {
    smtp = await fakeSmtp(
      () => null,
      () => "close",
    );
    await useAccount();
    const addresses = Array.from({ length: 8 }, (_, index) => `person${index}@example.org`);
    const { mailingId } = await launch(addresses);
    const [job] = await jobsOf("mailings.deliver");
    await runTask("mailings.deliver", job!.payload);
    expect((await recipientsOf(mailingId)).map((row) => row.status)).toEqual([
      "unknown",
      ...Array<string>(7).fill("pending"),
    ]);
    await runJobs(["mailings.deliver"], 12);
    const recipients = await recipientsOf(mailingId);
    expect(recipients.map((row) => row.status)).toEqual([
      ...Array<string>(6).fill("unknown"),
      "failed",
      "failed",
    ]);
    // Their message never left: they can be retried.
    expect(recipients[6]!.lastError).toContain("kept losing the connection");
    const [mailing] = await getDb().select().from(mailings).where(eq(mailings.id, mailingId));
    expect(mailing).toMatchObject({
      status: "failed",
      lastError: "It is unclear whether any message went out",
    });
  });

  it("still retries a connection lost before the body and a refusal after it, with one Message-ID", async () => {
    let failures = 0;
    smtp = await fakeSmtp(
      () => (failures++ === 0 ? "close" : null),
      () => (failures++ < 4 ? "451 4.3.0 Try again later" : null),
    );
    await useAccount();
    const { mailingId } = await launch(["later@example.org"]);
    await runJobs(["mailings.deliver"], 12);
    const [recipient] = await recipientsOf(mailingId);
    expect(recipient).toMatchObject({ status: "sent" });
    expect(recipient!.attempts).toBeGreaterThanOrEqual(3);
    expect(smtp.delivered).toEqual(["later@example.org"]);
    expect(smtp.messageIds.length).toBeGreaterThanOrEqual(2);
    expect(new Set(smtp.messageIds).size).toBe(1);
    const [logged] = await getDb().select().from(emails);
    expect(logged!.messageId).toBe(smtp.messageIds[0]);
  });
});

describe("a mailing on its last attempt", () => {
  it("marks a recipient unclear, not failed, so that a retry leaves them out", async () => {
    let bodies = 0;
    smtp = await fakeSmtp(
      () => null,
      () => (++bodies < MAX_RECIPIENT_ATTEMPTS ? "451 4.3.0 Try again later" : "close"),
    );
    await useAccount();
    const { manager, mailingId } = await launch(["late@example.org"]);
    await runJobs(["mailings.deliver"], 12);
    expect(await recipientsOf(mailingId)).toMatchObject([
      { status: "unknown", attempts: MAX_RECIPIENT_ATTEMPTS },
    ]);
    expect(await retryFailed(manager, mailingId)).toEqual({ requeued: 0 });
    expect(smtp.delivered).toEqual(["late@example.org"]);
  });
});

describe.each(FAILURES)("a single message, when %s", (_name, outcome, useSender) => {
  it("is not sent again and shows as unclear", async () => {
    smtp = await fakeSmtp(
      () => null,
      () => outcome,
    );
    await useSender();
    const contact = await insertContact({ email: "one@example.org" });
    const messageId = await queueMessage(getDb(), {
      kind: "one_to_one",
      to: { email: "one@example.org" },
      subject: "Hello",
      html: "<p>Hello</p>",
      text: "Hello",
      contactId: contact.id,
      logToTimeline: true,
    });
    // Both runs end without an error: a job that failed would be tried again.
    await runTask("email.send-outbound", { messageId });
    await runTask("email.send-outbound", { messageId }, 2);
    expect(smtp.delivered).toEqual(["one@example.org"]);
    const [message] = await getDb().select().from(outboundMessages);
    expect(message).toMatchObject({
      status: "unknown",
      sentAt: null,
      lastError: expect.stringContaining("did not confirm"),
    });
    const [logged] = await getDb().select().from(emails);
    expect(logged).toMatchObject({
      id: message!.emailId,
      status: "unknown",
      error: expect.stringContaining("did not confirm"),
    });
  });
});

describe("a single message", () => {
  it("fails at once when the mail server refuses it for good", async () => {
    smtp = await fakeSmtp(() => "550 5.1.1 No such mailbox");
    await useAccount();
    const contact = await insertContact({ email: "gone@example.org" });
    const messageId = await queueMessage(getDb(), {
      kind: "one_to_one",
      to: { email: "gone@example.org" },
      subject: "Hello",
      html: "<p>Hello</p>",
      text: "Hello",
      contactId: contact.id,
      logToTimeline: true,
    });
    // Ends without an error: a job that failed would be tried again.
    await runTask("email.send-outbound", { messageId });
    expect(await getDb().select().from(outboundMessages)).toMatchObject([
      { status: "failed", attempts: 1, lastError: expect.stringContaining("550") },
    ]);
    expect(await getDb().select().from(emails)).toMatchObject([
      { status: "failed", error: expect.stringContaining("550") },
    ]);
  });

  it("is still retried after a connection lost before the body", async () => {
    let first = true;
    smtp = await fakeSmtp(() => {
      const answer = first ? "close" : null;
      first = false;
      return answer;
    });
    await useAccount();
    const messageId = await queueMessage(getDb(), {
      kind: "invitation",
      to: { email: "one@example.org" },
      subject: "Hello",
      html: "<p>Hello</p>",
      text: "Hello",
    });
    await expect(runTask("email.send-outbound", { messageId })).rejects.toThrow();
    await runTask("email.send-outbound", { messageId }, 2);
    expect(smtp.delivered).toEqual(["one@example.org"]);
    expect(await getDb().select().from(outboundMessages)).toMatchObject([{ status: "sent" }]);
  });
});

describe("a test message", () => {
  it("is not reported as unsent when the server did not confirm it", async () => {
    smtp = await fakeSmtp(
      () => null,
      () => "close",
    );
    await useSystemEmail();
    const admin = contextFor(await createUser({ role: "superadmin" }));
    const result = await testSystemEmail(admin);
    expect(result).toMatchObject({ ok: false, message: expect.stringContaining("did not confirm") });
    expect(result.message).not.toContain("was not sent");
  });
});
