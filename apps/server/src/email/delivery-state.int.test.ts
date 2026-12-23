import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { addressHash } from "../core/crypto";
import { getDb } from "../db/client";
import {
  contacts,
  emailContacts,
  emails,
  emailSuppressions,
  mailingRecipients,
  mailings,
  outboundMessages,
  settings,
} from "../db/schema";
import { fakeSmtp, type FakeSmtp } from "../modules/mailings/test-support";
import { startMailing } from "../modules/mailings/start";
import { mergeContacts } from "../modules/contacts/merge";
import { previewContact } from "../modules/privacy/service";
import { getStatus } from "../modules/status/service";
import { contextFor, createUser, resetDatabase, runTask } from "../test/helpers";
import { queueMessage } from "./outbox";
import { insertAccount, insertContact, runJobs } from "./test-support";
import * as transport from "./transport";

let smtp: FakeSmtp;

beforeEach(async () => {
  await resetDatabase();
  smtp = await fakeSmtp();
  await insertAccount({
    smtpHost: "127.0.0.1",
    smtpPort: smtp.port,
    smtpUser: null,
    smtpPasswordEncrypted: null,
  });
});

afterEach(async () => {
  vi.restoreAllMocks();
  transport.clearTransportCache();
  await smtp.close();
});

async function queue() {
  const email = "one@example.org";
  const contact = await insertContact({ email });
  const messageId = await queueMessage(getDb(), {
    kind: "one_to_one",
    to: { email },
    subject: "Hello",
    html: "<p>Hello</p>",
    text: "Hello",
    contactId: contact.id,
    logToTimeline: true,
  });
  return { messageId, contact };
}

it("does not resend if the worker loses the result after SMTP acceptance", async () => {
  const db = getDb();
  const admin = contextFor(await createUser({ role: "superadmin" }));
  const { messageId, contact } = await queue();
  // Fail exactly the confirmation write, after the SMTP server has accepted DATA.
  await db.execute(
    sql`alter table outbound_messages add constraint prevent_confirmation check (status <> 'sent')`,
  );
  try {
    await expect(runTask("email.send-outbound", { messageId })).rejects.toThrow();
  } finally {
    await db.execute(sql`alter table outbound_messages drop constraint prevent_confirmation`);
  }
  expect(smtp.delivered).toEqual(["one@example.org"]);
  await runTask("email.send-outbound", { messageId }, 2);
  expect(smtp.delivered).toEqual(["one@example.org"]);
  await runTask("email.recover-outbound", {});
  expect(await db.select().from(outboundMessages)).toMatchObject([
    { status: "sending", sentAt: expect.any(Date) },
  ]);
  expect((await previewContact(admin, contact.id)).pendingMail).toBe(true);
  expect((await getStatus(admin)).email.pendingTransactional).toBe(1);
  await db.update(contacts).set({ deletedAt: sql`now() - interval '90 days'` });
  await db.insert(settings).values({ key: "deletedContactDays", value: 30 });
  await runTask("privacy.retention", {});
  expect(await db.select().from(contacts)).toMatchObject([{ id: contact.id }]);

  await db.update(outboundMessages).set({ sentAt: sql`now() - interval '31 minutes'` });
  await Promise.all([runTask("email.recover-outbound", {}), runTask("email.recover-outbound", {})]);
  await runTask("email.send-outbound", { messageId }, 3);
  expect(await db.select().from(outboundMessages)).toMatchObject([
    {
      status: "unknown",
      attempts: 1,
      sentAt: null,
      lastError: expect.stringContaining("interrupted"),
    },
  ]);
  expect((await getStatus(admin)).email).toMatchObject({ pendingTransactional: 0, unclearTransactional: 1 });
  expect((await previewContact(admin, contact.id)).pendingMail).toBe(false);
  await runTask("privacy.retention", {});
  expect(await db.select().from(contacts)).toHaveLength(0);
  expect(smtp.delivered).toEqual(["one@example.org"]);
});

it("keeps the recovery result when the original worker resumes late", async () => {
  const { messageId } = await queue();
  const send = transport.sendMessage;
  vi.spyOn(transport, "sendMessage").mockImplementationOnce(async (sender, message) => {
    const result = await send(sender, message);
    await getDb()
      .update(outboundMessages)
      .set({ sentAt: sql`now() - interval '31 minutes'` });
    await runTask("email.recover-outbound", {});
    return result;
  });
  await runTask("email.send-outbound", { messageId });
  expect(smtp.delivered).toEqual(["one@example.org"]);
  expect(await getDb().select().from(outboundMessages)).toMatchObject([
    { status: "unknown", attempts: 1, emailId: null },
  ]);
  expect(await getDb().select().from(emails)).toHaveLength(0);
});

it("keeps the recovery result of a mailing when the original worker resumes late", async () => {
  const db = getDb();
  const manager = await createUser({ role: "manager" });
  const contact = await insertContact({ ownerId: manager.id, email: "slow@example.org" });
  await db.transaction((tx) =>
    startMailing(tx, contextFor(manager), {
      name: "Summer news",
      subject: "News",
      bodyHtml: "<p>News</p>",
      audience: { kind: "contacts", contactIds: [contact.id] },
    }),
  );
  const send = transport.sendMessage;
  vi.spyOn(transport, "sendMessage").mockImplementationOnce(async (sender, message) => {
    const result = await send(sender, message);
    await db.update(mailingRecipients).set({ updatedAt: sql`now() - interval '31 minutes'` });
    await runTask("mailings.recover-interrupted", {});
    return result;
  });
  await runJobs(["mailings.deliver"]);
  expect(smtp.delivered).toEqual(["slow@example.org"]);
  expect(await db.select().from(mailingRecipients)).toMatchObject([{ status: "unknown", emailId: null }]);
  expect(await db.select().from(mailings)).toMatchObject([{ status: "failed", sentCount: 0 }]);
  expect(await db.select().from(emails)).toHaveLength(0);
});

it("allows only one worker to hand off a pending message", async () => {
  const { messageId } = await queue();
  await Promise.all([
    runTask("email.send-outbound", { messageId }),
    runTask("email.send-outbound", { messageId }),
  ]);
  expect(smtp.delivered).toEqual(["one@example.org"]);
  expect(await getDb().select().from(emails)).toMatchObject([{ status: "sent" }]);
});

it("counts a late opt-out once and skips the handoff within the same batch", async () => {
  const db = getDb();
  const manager = await createUser({ role: "manager" });
  const first = await insertContact({ ownerId: manager.id, email: "a@example.org" });
  const second = await insertContact({ ownerId: manager.id, email: "b@example.org" });
  await db.transaction((tx) =>
    startMailing(tx, contextFor(manager), {
      name: "Summer news",
      subject: "News",
      bodyHtml: "<p>News</p>",
      audience: { kind: "contacts", contactIds: [first.id, second.id] },
    }),
  );
  const send = transport.sendMessage;
  vi.spyOn(transport, "sendMessage").mockImplementationOnce(async (sender, message) => {
    const result = await send(sender, message);
    await db.insert(emailSuppressions).values({
      addressHash: addressHash("b@example.org"),
      reason: "unsubscribed",
      source: "unsubscribe",
    });
    return result;
  });
  await runJobs(["mailings.deliver"]);
  expect(smtp.delivered).toEqual(["a@example.org"]);
  expect(await db.select().from(mailingRecipients).orderBy(mailingRecipients.email)).toMatchObject([
    { status: "sent", attempts: 1 },
    { status: "suppressed", attempts: 0, lastError: "unsubscribed" },
  ]);
  expect(await db.select().from(mailings)).toMatchObject([
    {
      status: "sent",
      sentCount: 1,
      suppressedCount: 1,
      failedCount: 0,
    },
  ]);
});

it("logs an email on the kept contact when its contact is merged during the send", async () => {
  const db = getDb();
  const ctx = contextFor(await createUser({ role: "admin" }));
  const { messageId, contact } = await queue();
  const next = await insertContact({ email: "next@example.org" });
  const kept = await insertContact({ email: "kept@example.org" });
  let merge: Promise<unknown> | undefined;
  const send = transport.sendMessage;
  vi.spyOn(transport, "sendMessage").mockImplementationOnce(async (sender, message) => {
    const result = await send(sender, message);
    await mergeContacts(ctx, { sourceId: contact.id, targetId: next.id });
    // The second merge commits only once the worker waits for it.
    await new Promise<void>((merged) => {
      merge = db.transaction(async (tx) => {
        await mergeContacts({ ...ctx, db: tx }, { sourceId: next.id, targetId: kept.id });
        merged();
        await vi.waitFor(
          async () => {
            const { rows } = await tx.execute(
              sql`select 1 from pg_stat_activity where pg_backend_pid() = any(pg_blocking_pids(pid))`,
            );
            expect(rows).not.toHaveLength(0);
          },
          { timeout: 5000 },
        );
      });
      merge.catch(() => merged());
    });
    return result;
  });
  await runTask("email.send-outbound", { messageId });
  await merge;
  expect(await db.select().from(emailContacts)).toMatchObject([{ contactId: kept.id, role: "to" }]);
});
