import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { and, asc, eq, sql } from "drizzle-orm";
import { runOnce } from "graphile-worker";
import { getDb, getPool } from "../../db/client";
import {
  activities,
  emails,
  mailingRecipients,
  mailings,
  notifications,
  rateLimitBuckets,
  webhookDeliveries,
  webhookSubscriptions,
} from "../../db/schema";
import { contextFor, createUser, resetDatabase, runTask } from "../../test/helpers";
import {
  insertAccount,
  insertContact,
  jobsOf,
  mailpitMessage,
  mailTo,
  rawRequest,
  runJobs,
  uniqueAddress,
} from "../../email/test-support";
import { clearTransportCache } from "../../email/transport";
import { applyDeliveryEvents } from "../../email/delivery-events";
import { encryptSecret } from "../../core/crypto";
import { workerLogger } from "../../jobs/logger";
import type { DeliveryPayload } from "./delivery";
import { cancelMailing, deleteMailing, retryFailed } from "./service";
import { startMailing } from "./start";
import { clickToken, openToken, readTrackingToken } from "./render";
import { fakeSmtp, type FakeSmtp } from "./test-support";

const recipientsOf = (mailingId: string) =>
  getDb()
    .select()
    .from(mailingRecipients)
    .where(eq(mailingRecipients.mailingId, mailingId))
    .orderBy(asc(mailingRecipients.email));

const mailingRow = async (id: string) =>
  (await getDb().select().from(mailings).where(eq(mailings.id, id)))[0]!;

async function launch(
  manager: Awaited<ReturnType<typeof createUser>>,
  contactIds: string[],
  extra: { bodyHtml?: string; trackOpens?: boolean; trackClicks?: boolean; accountId?: string } = {},
) {
  return getDb().transaction((tx) =>
    startMailing(tx, contextFor(manager), {
      name: "Autumn news",
      subject: "News for {{contact.firstName}}",
      bodyHtml: extra.bodyHtml ?? "<p>Dear {{contact.name}}, here is our news.</p>",
      audience: { kind: "contacts", contactIds },
      ...extra,
    }),
  );
}

let smtp: FakeSmtp | undefined;

describe("mailing delivery", () => {
  beforeEach(resetDatabase);
  afterEach(async () => {
    clearTransportCache();
    await smtp?.close();
    smtp = undefined;
  });

  it("delivers through SMTP, logs each message and completes the mailing", async () => {
    const { account, secret: _secret } = await insertAccount();
    const manager = await createUser({ role: "manager" });
    const first = uniqueAddress("ada");
    const second = uniqueAddress("bob");
    const ada = await insertContact({ ownerId: manager.id, firstName: "Ada", email: first });
    const bob = await insertContact({ ownerId: manager.id, firstName: "Bob", email: second });
    await getDb()
      .insert(webhookSubscriptions)
      .values({
        name: "Mailings",
        url: "https://hooks.example.org/crm",
        secretEncrypted: encryptSecret("secret"),
        topics: ["mailing.sent"],
      });

    const { mailingId } = await launch(manager, [ada.id, bob.id]);
    await runJobs(["mailings.deliver"]);

    const [message] = await mailTo(first);
    expect(message).toMatchObject({ Subject: "News for Ada", From: { Address: account.fromEmail } });
    const full = await mailpitMessage(message!.ID);
    expect(full.HTML).toContain("Dear Ada Moreno, here is our news.");
    expect(full.HTML).toContain("/public/unsubscribe?token=");
    expect(full.Text).toContain("Unsubscribe");
    expect(full.headers["List-Unsubscribe"]?.[0]).toMatch(
      /^<http:\/\/localhost:3000\/public\/unsubscribe\?token=/,
    );
    expect(full.headers["List-Unsubscribe-Post"]).toEqual(["List-Unsubscribe=One-Click"]);
    expect(await mailTo(second)).toHaveLength(1);

    const rows = await recipientsOf(mailingId);
    expect(rows.map((row) => row.status)).toEqual(["sent", "sent"]);
    const [logged] = await getDb().select().from(emails).where(eq(emails.id, rows[0]!.emailId!));
    expect(logged).toMatchObject({
      origin: "mailing",
      status: "sent",
      subject: "News for Ada",
      accountId: account.id,
    });
    expect(logged!.messageId).toMatch(/^<.+@localhost>$/);
    const entries = await getDb()
      .select()
      .from(activities)
      .where(and(eq(activities.entityId, ada.id), eq(activities.type, "mailing")));
    expect(entries).toMatchObject([{ title: "Autumn news", relatedType: "email", metadata: { mailingId } }]);
    // No second timeline entry for the same message.
    expect(
      await getDb()
        .select()
        .from(activities)
        .where(and(eq(activities.entityId, ada.id), eq(activities.type, "email"))),
    ).toEqual([]);

    const mailing = await mailingRow(mailingId);
    expect(mailing).toMatchObject({ status: "sent", sentCount: 2, failedCount: 0 });
    expect(mailing.completedAt).not.toBeNull();
    const [delivery] = await getDb().select().from(webhookDeliveries);
    expect(delivery!.topic).toBe("mailing.sent");
    expect(
      await getDb().select().from(notifications).where(eq(notifications.userId, manager.id)),
    ).toMatchObject([
      { type: "mailing_sent", title: "Autumn news", entityType: "mailing", entityId: mailingId },
    ]);

    // Delivery events reach the recipient through its email id.
    await applyDeliveryEvents(getDb(), account.id, [
      { type: "bounce", email: first, messageId: logged!.messageId!, bounceType: "hard" },
    ]);
    expect((await recipientsOf(mailingId))[0]!.status).toBe("bounced");
    expect((await mailingRow(mailingId)).bouncedCount).toBe(1);
  });

  it("tracks opens and clicks with signed links that only lead to the mailing's links", async () => {
    await insertAccount();
    const manager = await createUser({ role: "manager" });
    const address = uniqueAddress("tracked");
    const contact = await insertContact({ ownerId: manager.id, firstName: "Tia", email: address });
    const bodyHtml =
      '<p><a href="https://example.org/a?x=1&amp;y=2">A</a> <a href="mailto:office@example.org">Mail</a> ' +
      '<a href="https://example.org/b">B</a> <a href="{{unsubscribe.url}}">Leave</a></p>';
    const { mailingId } = await launch(manager, [contact.id], {
      bodyHtml,
      trackOpens: true,
      trackClicks: true,
    });
    await runJobs(["mailings.deliver"]);

    const [message] = await mailTo(address);
    const html = (await mailpitMessage(message!.ID)).HTML;
    const clicks = [...html.matchAll(/http:\/\/localhost:3000(\/public\/t\/c\/[^"]+)"/g)].map(
      (match) => match[1]!,
    );
    expect(clicks).toHaveLength(2);
    expect(html).toContain('href="mailto:office@example.org"');
    expect(html).toMatch(/href="http:\/\/localhost:3000\/public\/unsubscribe\?token=/);
    const pixel = /src="http:\/\/localhost:3000(\/public\/t\/o\/[^"]+)"/.exec(html)![1]!;
    // The email log keeps the message without tracking.
    const [recipient] = await recipientsOf(mailingId);
    const [logged] = await getDb().select().from(emails).where(eq(emails.id, recipient!.emailId!));
    expect(logged!.bodyHtml).not.toContain("/public/t/");

    const opened = await rawRequest("GET", pixel);
    expect(opened.status).toBe(200);
    expect(opened.headers.get("content-type")).toBe("image/gif");
    await rawRequest("GET", pixel);
    const first = await rawRequest("GET", clicks[0]!);
    expect(first.status).toBe(302);
    expect(first.headers.get("location")).toBe("https://example.org/a?x=1&y=2");
    expect((await rawRequest("GET", clicks[1]!)).headers.get("location")).toBe("https://example.org/b");

    const after = await mailingRow(mailingId);
    expect(after).toMatchObject({ openedCount: 1, clickedCount: 1 });
    const [tracked] = await recipientsOf(mailingId);
    expect(tracked!.openedAt).not.toBeNull();
    expect(tracked!.clickedAt).not.toBeNull();
    const [email] = await getDb().select().from(emails).where(eq(emails.id, tracked!.emailId!));
    expect(email!.clickedAt).not.toBeNull();

    // Forged, damaged or out-of-range tokens never redirect.
    const token = clicks[0]!.split("/").pop()!;
    expect(readTrackingToken(token)).toMatchObject({ kind: "click", index: 0 });
    const damaged = await rawRequest("GET", `/public/t/c/${token.slice(0, -2)}xx`);
    expect(damaged.status).toBe(404);
    expect(damaged.headers.get("location")).toBeNull();
    expect((await rawRequest("GET", `/public/t/c/${clickToken(recipient!.id, 7)}`)).status).toBe(404);
    expect((await rawRequest("GET", "/public/t/o/nonsense")).status).toBe(200);
  });

  it("works without tracking: plain links, no image, links still resolve", async () => {
    await insertAccount();
    const manager = await createUser({ role: "manager" });
    const address = uniqueAddress("plain");
    const contact = await insertContact({ ownerId: manager.id, firstName: "Pat", email: address });
    const { mailingId } = await launch(manager, [contact.id], {
      bodyHtml: '<p><a href="https://example.org/plain">Read</a></p>',
    });
    await runJobs(["mailings.deliver"]);
    const html = (await mailpitMessage((await mailTo(address))[0]!.ID)).HTML;
    expect(html).toContain('href="https://example.org/plain"');
    expect(html).not.toContain("/public/t/");
    const [recipient] = await recipientsOf(mailingId);
    const response = await rawRequest("GET", `/public/t/c/${clickToken(recipient!.id, 0)}`);
    expect(response.headers.get("location")).toBe("https://example.org/plain");
    expect((await mailingRow(mailingId)).clickedCount).toBe(0);
  });

  it("keeps the links of a deleted mailing working, without recording opens and clicks", async () => {
    await insertAccount();
    const manager = await createUser({ role: "manager" });
    const contact = await insertContact({
      ownerId: manager.id,
      firstName: "Del",
      email: uniqueAddress("deleted"),
    });
    const { mailingId } = await launch(manager, [contact.id], {
      bodyHtml: '<p><a href="https://example.org/a">A</a></p>',
      trackOpens: true,
      trackClicks: true,
    });
    await runJobs(["mailings.deliver"]);
    await deleteMailing(contextFor(manager), mailingId);
    const [recipient] = await recipientsOf(mailingId);
    const click = await rawRequest("GET", `/public/t/c/${clickToken(recipient!.id, 0)}`);
    expect(click.status).toBe(302);
    expect(click.headers.get("location")).toBe("https://example.org/a");
    expect((await rawRequest("GET", `/public/t/o/${openToken(recipient!.id)}`)).status).toBe(200);
    // Only the mailing's own links, as before.
    expect((await rawRequest("GET", `/public/t/c/${clickToken(recipient!.id, 1)}`)).status).toBe(404);
    expect(
      (await rawRequest("GET", `/public/t/c/${clickToken(recipient!.id, 0).slice(0, -2)}xx`)).status,
    ).toBe(404);
    expect(await mailingRow(mailingId)).toMatchObject({ openedCount: 0, clickedCount: 0 });
    expect(await recipientsOf(mailingId)).toMatchObject([{ openedAt: null, clickedAt: null }]);
    const [email] = await getDb().select().from(emails).where(eq(emails.id, recipient!.emailId!));
    expect(email).toMatchObject({ openedAt: null, clickedAt: null });
  });

  it("waits for the account's send rate instead of failing", async () => {
    await insertAccount({ sendRatePerMinute: 2 });
    const manager = await createUser({ role: "manager" });
    const contacts = await Promise.all(
      ["a", "b", "c", "d"].map((name) =>
        insertContact({ ownerId: manager.id, firstName: name, email: uniqueAddress(`rate-${name}`) }),
      ),
    );
    const { mailingId } = await launch(
      manager,
      contacts.map((contact) => contact.id),
    );
    const [job] = await jobsOf("mailings.deliver");
    await getDb().execute(sql`select graphile_worker.complete_jobs(array[${job!.id}::bigint])`);
    await runTask("mailings.deliver", job!.payload);

    const statuses = (await recipientsOf(mailingId)).map((row) => row.status);
    expect(statuses.filter((status) => status === "sent")).toHaveLength(2);
    expect(statuses.filter((status) => status === "pending")).toHaveLength(2);
    const [continuation] = await jobsOf("mailings.deliver");
    expect(continuation!.payload.recipientIds).toHaveLength(2);
    expect(continuation!.runAt.getTime()).toBeGreaterThan(Date.now());
    // Attempts used up by waiting are given back.
    expect(
      (await recipientsOf(mailingId)).filter((row) => row.status === "pending").map((row) => row.attempts),
    ).toEqual([0, 0]);

    await getDb().delete(rateLimitBuckets);
    await runJobs(["mailings.deliver"]);
    expect((await recipientsOf(mailingId)).every((row) => row.status === "sent")).toBe(true);
    expect((await mailingRow(mailingId)).status).toBe("sent");
  });

  it("marks recipients interrupted while sending as unknown and never sends them again", async () => {
    await insertAccount();
    const manager = await createUser({ role: "manager" });
    const lost = uniqueAddress("lost");
    const fine = uniqueAddress("fine");
    const a = await insertContact({ ownerId: manager.id, firstName: "Lost", email: lost });
    const b = await insertContact({ ownerId: manager.id, firstName: "Fine", email: fine });
    const { mailingId } = await launch(manager, [a.id, b.id]);
    // A crash after the claim leaves the recipient `sending`.
    await getDb()
      .update(mailingRecipients)
      .set({ status: "sending", attempts: 1 })
      .where(eq(mailingRecipients.email, lost));
    await runJobs(["mailings.deliver"]);
    const rows = await recipientsOf(mailingId);
    expect(rows.find((row) => row.email === lost)).toMatchObject({
      status: "unknown",
      lastError: expect.stringContaining("interrupted"),
    });
    expect(rows.find((row) => row.email === fine)!.status).toBe("sent");
    expect(await mailTo(fine)).toHaveLength(1);
    expect(await mailTo(lost, 1)).toEqual([]);
    expect((await mailingRow(mailingId)).status).toBe("sent");
    // Retrying failed recipients leaves unknown ones alone.
    expect(await retryFailed(contextFor(manager), mailingId)).toEqual({ requeued: 0 });
  });

  it("continues within minutes after a worker crashed during a send", async () => {
    await insertAccount();
    const manager = await createUser({ role: "manager" });
    const lost = uniqueAddress("lost");
    const fine = uniqueAddress("fine");
    const next = uniqueAddress("next");
    const [a, b, c] = await Promise.all(
      [lost, fine, next].map((email) => insertContact({ ownerId: manager.id, email })),
    );
    const { mailingId } = await launch(manager, [a!.id, b!.id]);
    const other = await launch(manager, [c!.id]);
    // What a killed worker leaves behind: its claim, and the locks on its job and the account's queue.
    const crash = async (minutes: number) => {
      await getDb().execute(sql`
        with job as (
          update graphile_worker._private_jobs
          set locked_by = 'dead-worker', locked_at = now() - ${minutes} * interval '1 minute', attempts = 1
          where key like ${`mailing:${mailingId}:%`}
          returning job_queue_id
        )
        update graphile_worker._private_job_queues
        set locked_by = 'dead-worker', locked_at = now() - ${minutes} * interval '1 minute'
        where id in (select job_queue_id from job)`);
      await getDb()
        .update(mailingRecipients)
        .set({
          status: "sending",
          attempts: 1,
          updatedAt: sql`now() - ${minutes} * interval '1 minute'`,
        })
        .where(eq(mailingRecipients.email, lost));
    };
    const work = () =>
      runOnce({
        pgPool: getPool(),
        logger: workerLogger,
        taskList: {
          "mailings.deliver": (payload) => runTask("mailings.deliver", payload as DeliveryPayload),
        },
      });

    // A send may take a while: nothing changes yet.
    await crash(29);
    await runTask("mailings.recover-interrupted", {});
    await work();
    expect((await recipientsOf(mailingId)).map((row) => row.status).sort()).toEqual(["pending", "sending"]);

    await crash(31);
    await runTask("mailings.recover-interrupted", {});
    await work();
    const rows = await recipientsOf(mailingId);
    expect(rows.find((row) => row.email === lost)).toMatchObject({
      status: "unknown",
      lastError: expect.stringContaining("interrupted"),
    });
    expect(rows.find((row) => row.email === fine)!.status).toBe("sent");
    expect(await mailTo(fine)).toHaveLength(1);
    expect(await mailTo(lost, 1)).toEqual([]);
    expect((await mailingRow(mailingId)).status).toBe("sent");
    // runOnce can stop before its asynchronous completion releases the
    // account queue. Give the next mailing another worker pass after that.
    await expect
      .poll(async () => {
        await work();
        return (await mailingRow(other.mailingId)).status;
      })
      .toBe("sent");
  });

  it("leaves the job of another batch alone when it recovers a recipient", async () => {
    await insertAccount();
    const manager = await createUser({ role: "manager" });
    const contact = await insertContact({ ownerId: manager.id, email: uniqueAddress("stuck") });
    const { mailingId } = await launch(manager, [contact.id]);
    await getDb()
      .update(mailingRecipients)
      .set({ status: "sending", attempts: 1, updatedAt: sql`now() - interval '31 minutes'` });
    // Its own job just started again; it settles the recipient itself.
    await getDb().execute(
      sql`update graphile_worker._private_jobs set locked_by = 'live-worker', locked_at = now()`,
    );
    await runTask("mailings.recover-interrupted", {});
    const locks = await getDb().execute(sql`select locked_by from graphile_worker._private_jobs
      where key like ${`mailing:${mailingId}:%`}`);
    expect(locks.rows).toEqual([{ locked_by: "live-worker" }]);
  });

  it("fails permanent refusals at once, retries temporary ones with backoff, then fails them", async () => {
    let refuse = true;
    smtp = await fakeSmtp((address) => {
      if (!refuse) return null;
      if (address.startsWith("c-reject")) return "550 5.1.1 No such mailbox";
      if (address.startsWith("b-later")) return "451 4.3.0 Try again later";
      return null;
    });
    const { account } = await insertAccount({
      smtpHost: "127.0.0.1",
      smtpPort: smtp.port,
      smtpUser: null,
      smtpPasswordEncrypted: null,
    });
    const manager = await createUser({ role: "manager" });
    const contacts = await Promise.all(
      ["a-ok", "b-later", "c-reject"].map((prefix) =>
        insertContact({ ownerId: manager.id, firstName: prefix, email: `${prefix}@example.org` }),
      ),
    );
    const { mailingId } = await launch(
      manager,
      contacts.map((contact) => contact.id),
      { accountId: account.id },
    );

    const [job] = await jobsOf("mailings.deliver");
    await getDb().execute(sql`select graphile_worker.complete_jobs(array[${job!.id}::bigint])`);
    await runTask("mailings.deliver", job!.payload);
    let rows = await recipientsOf(mailingId);
    expect(rows.map((row) => [row.email, row.status])).toEqual([
      ["a-ok@example.org", "sent"],
      ["b-later@example.org", "pending"],
      ["c-reject@example.org", "pending"],
    ]);
    expect(rows[1]!.lastError).toContain("451");
    const [continuation] = await jobsOf("mailings.deliver");
    // The temporarily refused recipient goes last; the continuation waits.
    expect(continuation!.payload.recipientIds).toEqual([rows[2]!.id, rows[1]!.id]);
    expect(continuation!.runAt.getTime()).toBeGreaterThan(Date.now());

    await runJobs(["mailings.deliver"], 12);
    rows = await recipientsOf(mailingId);
    expect(rows.map((row) => row.status)).toEqual(["sent", "failed", "failed"]);
    expect(rows[2]!.lastError).toContain("550");
    expect(rows[1]!.lastError).toContain("451");
    expect(smtp.delivered).toEqual(["a-ok@example.org"]);
    expect(await mailingRow(mailingId)).toMatchObject({ status: "sent", sentCount: 1, failedCount: 2 });

    // Once the server accepts again, retrying sends to the failed recipients.
    refuse = false;
    expect(await retryFailed(contextFor(manager), mailingId)).toEqual({ requeued: 2 });
    expect((await mailingRow(mailingId)).status).toBe("sending");
    await runJobs(["mailings.deliver"]);
    expect((await recipientsOf(mailingId)).map((row) => row.status)).toEqual(["sent", "sent", "sent"]);
    expect(await mailingRow(mailingId)).toMatchObject({ status: "sent", sentCount: 3, failedCount: 0 });
    expect(smtp.delivered.sort()).toEqual([
      "a-ok@example.org",
      "b-later@example.org",
      "c-reject@example.org",
    ]);
  });

  it("fails the mailing when no message could be sent", async () => {
    smtp = await fakeSmtp(() => "550 5.7.1 Rejected");
    await insertAccount({
      smtpHost: "127.0.0.1",
      smtpPort: smtp.port,
      smtpUser: null,
      smtpPasswordEncrypted: null,
    });
    const manager = await createUser({ role: "manager" });
    const contact = await insertContact({
      ownerId: manager.id,
      firstName: "Nope",
      email: "nope@example.org",
    });
    const { mailingId } = await launch(manager, [contact.id]);
    await runJobs(["mailings.deliver"]);
    expect(await mailingRow(mailingId)).toMatchObject({
      status: "failed",
      failedCount: 1,
      lastError: "No message could be sent",
    });
    expect(
      await getDb().select().from(notifications).where(eq(notifications.userId, manager.id)),
    ).toMatchObject([{ type: "mailing_failed" }]);
  });

  it("stops a sending mailing when it is cancelled", async () => {
    await insertAccount();
    const manager = await createUser({ role: "manager" });
    const address = uniqueAddress("cancel");
    const contact = await insertContact({ ownerId: manager.id, firstName: "Cal", email: address });
    const other = await insertContact({
      ownerId: manager.id,
      firstName: "Cora",
      email: uniqueAddress("cancel2"),
    });
    const { mailingId } = await launch(manager, [contact.id, other.id]);
    const cancelled = await cancelMailing(contextFor(manager), mailingId);
    expect(cancelled.status).toBe("cancelled");
    expect(cancelled.counts).toMatchObject({ cancelled: 2, pending: 0 });
    await runJobs(["mailings.deliver"]);
    expect((await recipientsOf(mailingId)).map((row) => row.status)).toEqual(["cancelled", "cancelled"]);
    expect(await mailTo(address, 1)).toEqual([]);
    expect((await mailingRow(mailingId)).status).toBe("cancelled");
  });
});
