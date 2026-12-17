import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { ApiScope } from "@crm/shared/roles";
import { getDb } from "../../db/client";
import { activities, emailContacts, emails, outboundMessages, settings } from "../../db/schema";
import { clearTransportCache } from "../../email/transport";
import { suppress } from "../../email/suppression";
import { recordEmail } from "../../email/log";
import { contextFor, createApiKey, createUser, request, resetDatabase, runTask } from "../../test/helpers";
import {
  insertAccount,
  insertContact,
  jobsOf,
  mailTo,
  mailpitMessage,
  runJobs,
  uniqueAddress,
} from "../../email/test-support";
import { sendEmail } from "./service";

describe("one-to-one email", () => {
  beforeEach(async () => {
    await resetDatabase();
    clearTransportCache();
  });

  it("sends through the outbox with merge fields and signature, and logs it", async () => {
    const { account } = await insertAccount();
    await getDb()
      .insert(settings)
      .values({ key: "emailSignatureHtml", value: "<p>Best, {{sender.name}}</p>" });
    const member = await createUser({ name: "Grace Okafor", email: "grace@example.org" });
    const address = uniqueAddress("ada");
    const contact = await insertContact({
      firstName: "Ada",
      lastName: "Moreno",
      email: address,
      ownerId: member.id,
    });

    const result = await sendEmail(contextFor(member), {
      to: [{ contactId: contact.id }],
      subject: "Hello {{contact.firstName}}",
      bodyHtml: "<p>Dear {{contact.name}},</p><p>thanks!</p><script>x()</script>",
    });
    expect(result).toMatchObject({
      status: "queued",
      recipients: [{ email: address, contactId: contact.id, role: "to", suppressed: null }],
    });
    expect((await jobsOf("email.send-outbound")).map((job) => job.payload)).toEqual([
      { messageId: result.id },
    ]);
    await runJobs(["email.send-outbound"]);

    const [mail] = await mailTo(address);
    expect(mail).toMatchObject({
      Subject: "Hello Ada",
      From: { Address: "office@example.org", Name: "Grace Okafor" },
      To: [{ Address: address, Name: "Ada Moreno" }],
    });
    const message = await mailpitMessage(mail!.ID);
    expect(message.HTML).toContain("<p>Dear Ada Moreno,</p><p>thanks!</p><p>Best, Grace Okafor</p>");
    expect(message.HTML).not.toContain("script");
    expect(message.Text).toContain("Dear Ada Moreno,");
    expect(message.headers["Reply-To"]).toEqual(["grace@example.org"]);

    const [outbound] = await getDb()
      .select()
      .from(outboundMessages)
      .where(eq(outboundMessages.id, result.id));
    expect(outbound).toMatchObject({ status: "sent", attempts: 1 });
    const [email] = await getDb().select().from(emails);
    expect(email).toMatchObject({
      id: outbound!.emailId,
      direction: "outbound",
      origin: "sent",
      status: "sent",
      subject: "Hello Ada",
      userId: member.id,
      accountId: account.id,
      messageId: outbound!.messageId,
    });
    expect(message.headers["Message-Id"]?.[0]).toBe(outbound!.messageId);
    expect(await getDb().select().from(emailContacts)).toEqual([
      { emailId: email!.id, contactId: contact.id, role: "to" },
    ]);
    const timeline = await getDb().select().from(activities).where(eq(activities.type, "email"));
    expect(timeline).toMatchObject([
      {
        entityId: contact.id,
        title: "Hello Ada",
        relatedType: "email",
        relatedId: email!.id,
        actorKind: "user",
        actorId: member.id,
      },
    ]);

    // The email log shows it to the member.
    const { token } = await createApiKey({ role: "admin" });
    const log = await request("GET", `/api/v1/emails?contactId=${contact.id}`, { token });
    expect(log.body.items).toMatchObject([
      { id: email!.id, subject: "Hello Ada", contacts: [{ id: contact.id }] },
    ]);
  });

  it("logs a copy whose unsubscribe link does nothing", async () => {
    await insertAccount();
    const member = await createUser();
    const contact = await insertContact({ email: uniqueAddress("ada"), ownerId: member.id });
    const { id } = await sendEmail(contextFor(member), {
      to: [{ contactId: contact.id }],
      subject: "News",
      bodyHtml: '<p><a href="{{unsubscribe.url}}">Unsubscribe</a> or {{unsubscribe.url}}</p>',
    });
    await runJobs(["email.send-outbound"]);
    const [sent] = await getDb().select().from(outboundMessages).where(eq(outboundMessages.id, id));
    const token = /token=([\w.-]{50,})/.exec(sent!.bodyHtml!)?.[1];
    expect(token).toBeTruthy();
    const [email] = await getDb().select().from(emails);
    expect(email!.bodyHtml).toContain("/public/unsubscribe?token=test");
    const entries = await getDb().select().from(activities);
    expect(JSON.stringify([email, entries])).not.toContain(token);
  });

  it("sends to suppressed addresses but names them", async () => {
    await insertAccount();
    const member = await createUser();
    const address = uniqueAddress("optout");
    const contact = await insertContact({ email: address, ownerId: member.id });
    await suppress(getDb(), { email: address, reason: "unsubscribed", source: "test" });
    const result = await sendEmail(contextFor(member), {
      to: [{ contactId: contact.id }],
      subject: "Your question",
      bodyHtml: "<p>Answer</p>",
    });
    expect(result.recipients[0]!.suppressed).toBe("unsubscribed");
    await runJobs(["email.send-outbound"]);
    expect(await mailTo(address)).toHaveLength(1);
  });

  it("fills in personal merge fields only for a single recipient", async () => {
    await insertAccount();
    const member = await createUser();
    const first = await insertContact({ email: uniqueAddress("a"), ownerId: member.id });
    const cc = uniqueAddress("cc");
    const other = uniqueAddress("other");
    await expect(
      sendEmail(contextFor(member), {
        to: [{ contactId: first.id }, { email: other }],
        subject: "Hi {{contact.firstName}}",
        bodyHtml: "<p>x</p>",
      }),
    ).rejects.toMatchObject({
      status: 422,
      fields: { bodyHtml: [expect.stringContaining("single recipient")] },
    });
    await expect(
      sendEmail(contextFor(member), { to: [{ email: other }], subject: "Hi", bodyHtml: "<p>{{typo}}</p>" }),
    ).rejects.toMatchObject({ status: 422 });

    const result = await sendEmail(contextFor(member), {
      to: [{ contactId: first.id }, { email: other, name: "Other Person" }],
      cc: [{ email: cc }],
      subject: "Team news from {{sender.organization}}",
      bodyHtml: "<p>x</p>",
    });
    expect(result.recipients.map((recipient) => recipient.role)).toEqual(["to", "to", "cc"]);
    await runJobs(["email.send-outbound"]);
    const [mail] = await mailTo(other);
    expect(mail!.To.map((to) => to.Address)).toEqual([first.email, other]);
    expect(mail!.Cc?.map((entry) => entry.Address)).toEqual([cc]);
    expect(mail!.Subject).toBe("Team news from Meldgrove CRM");
  });

  it("needs read access to every contact and member role", async () => {
    await insertAccount();
    const owner = await createUser();
    const outsider = await createUser();
    const viewer = await createUser({ role: "viewer" });
    const contact = await insertContact({ email: uniqueAddress(), ownerId: owner.id });
    const input = { to: [{ contactId: contact.id }], subject: "Hi", bodyHtml: "<p>x</p>" };
    await expect(sendEmail(contextFor(outsider), input)).rejects.toMatchObject({ status: 404 });
    await expect(sendEmail(contextFor(viewer), input)).rejects.toMatchObject({ status: 403 });
    const noEmail = await insertContact({ email: null, ownerId: owner.id });
    await expect(
      sendEmail(contextFor(owner), { ...input, to: [{ contactId: noEmail.id }] }),
    ).rejects.toMatchObject({ status: 422, fields: { "to.0": expect.anything() } });
    // An address that belongs to a contact the sender can't read is not linked.
    const result = await sendEmail(contextFor(outsider), { ...input, to: [{ email: contact.email! }] });
    expect(result.recipients[0]!.contactId).toBeNull();
  });

  it("matches addresses to contacts for API keys only with contacts:read", async () => {
    await insertAccount();
    const address = uniqueAddress("ada");
    const contact = await insertContact({ email: address, firstName: "Ada", lastName: "Lovelace" });
    const send = async (scopes: ApiScope[]) => {
      const { token } = await createApiKey({ role: "admin", scopes });
      return request("POST", "/api/v1/emails/send", {
        token,
        body: { to: [{ email: address }], subject: "Hi {{contact.name}}", bodyHtml: "<p>x</p>" },
      });
    };

    const blind = await send(["mailings:write"]);
    expect(blind.status).toBe(200);
    expect(blind.body.recipients).toEqual([
      { email: address, name: null, contactId: null, role: "to", suppressed: null },
    ]);
    await runJobs(["email.send-outbound"]);
    const [mail] = await mailTo(address);
    expect(mail!.Subject).not.toContain("Ada");
    expect(await getDb().select().from(emailContacts)).toEqual([]);

    const seeing = await send(["mailings:write", "contacts:read"]);
    expect(seeing.body.recipients).toMatchObject([{ name: "Ada Lovelace", contactId: contact.id }]);
  });

  it("keeps to the account's send rate across messages", async () => {
    await insertAccount({ sendRatePerMinute: 1 });
    const member = await createUser();
    const first = uniqueAddress("first");
    const second = uniqueAddress("second");
    for (const address of [first, second]) {
      await sendEmail(contextFor(member), {
        to: [{ email: address }],
        subject: "Rate",
        bodyHtml: "<p>x</p>",
      });
    }
    await runJobs(["email.send-outbound"], 1);
    const rows = await getDb().select().from(outboundMessages).orderBy(outboundMessages.createdAt);
    expect(rows.map((row) => row.status)).toEqual(["sent", "pending"]);
    const waiting = await jobsOf("email.send-outbound");
    expect(waiting.map((job) => job.payload)).toEqual([{ messageId: rows[1]!.id }]);
    expect(waiting[0]!.runAt.getTime()).toBeGreaterThan(Date.now());
    expect(await mailTo(first)).toHaveLength(1);
  });

  it("logs a failed message after the last attempt", async () => {
    await insertAccount({ smtpPort: 1 });
    const member = await createUser();
    const contact = await insertContact({ email: uniqueAddress(), ownerId: member.id });
    const result = await sendEmail(contextFor(member), {
      to: [{ contactId: contact.id }],
      subject: "Will fail",
      bodyHtml: "<p>x</p>",
    });
    await expect(runTask("email.send-outbound", { messageId: result.id }, 1)).rejects.toThrow();
    expect(await getDb().select().from(emails)).toEqual([]);
    await expect(runTask("email.send-outbound", { messageId: result.id }, 10)).rejects.toThrow();
    const [email] = await getDb().select().from(emails);
    expect(email).toMatchObject({ status: "failed", subject: "Will fail" });
    expect(email!.error).toBeTruthy();
    const [outbound] = await getDb().select().from(outboundMessages);
    expect(outbound).toMatchObject({ status: "failed", emailId: email!.id });
  });

  it("gives up after the attempts the message has used, even in a fresh job", async () => {
    await insertAccount({ smtpPort: 1 });
    const member = await createUser();
    const result = await sendEmail(contextFor(member), {
      to: [{ email: uniqueAddress() }],
      subject: "Will fail",
      bodyHtml: "<p>x</p>",
    });
    await getDb().update(outboundMessages).set({ attempts: 7 }).where(eq(outboundMessages.id, result.id));
    await expect(runTask("email.send-outbound", { messageId: result.id }, 1)).rejects.toThrow();
    const [outbound] = await getDb().select().from(outboundMessages);
    expect(outbound).toMatchObject({ status: "failed", attempts: 8 });
    await runTask("email.send-outbound", { messageId: result.id }, 1);
    expect((await getDb().select().from(outboundMessages))[0]).toMatchObject({
      status: "failed",
      attempts: 8,
    });
  });

  it("answers a logged email in its thread", async () => {
    await insertAccount();
    const member = await createUser();
    const address = uniqueAddress("ada");
    const contact = await insertContact({ email: address, ownerId: member.id });
    const original = await recordEmail(getDb(), {
      direction: "inbound",
      origin: "logged",
      status: "received",
      messageId: "<question@example.net>",
      from: { email: address },
      to: [{ email: "grace@example.org" }],
      subject: "Question",
      bodyText: "Can you help?",
      bodyHtml: null,
      userId: member.id,
      contacts: [{ contactId: contact.id, role: "from" }],
      actor: { kind: "user", id: member.id, label: "Member" },
    });
    await sendEmail(contextFor(member), {
      to: [{ contactId: contact.id }],
      subject: "Re: Question",
      bodyHtml: "<p>Sure.</p>",
      inReplyToEmailId: original,
    });
    await runJobs(["email.send-outbound"]);
    const [mail] = await mailTo(address);
    const message = await mailpitMessage(mail!.ID);
    expect(message.headers["In-Reply-To"]).toEqual(["<question@example.net>"]);
    const rows = await getDb().select({ threadId: emails.threadId }).from(emails);
    expect(new Set(rows.map((row) => row.threadId)).size).toBe(1);
  });
});
