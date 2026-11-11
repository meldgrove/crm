import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { getDb } from "../../db/client";
import { contacts, emails, mailingRecipients, mailings } from "../../db/schema";
import { contextFor, createApiKey, createTeam, createUser, request, resetDatabase } from "../../test/helpers";
import { insertAccount, insertContact, rawRequest } from "../../email/test-support";
import { recordEmail } from "../../email/log";
import { isSuppressed, suppressionReason } from "../../email/suppression";
import { getEmail, listEmails, recipientSuggestions } from "./service";

const page = { page: 1, pageSize: 50 };

async function logged(input: {
  contactIds: string[];
  userId?: string | null;
  subject: string;
  html?: string;
  messageId?: string;
  accountId?: string;
}) {
  return recordEmail(getDb(), {
    direction: "outbound",
    origin: "sent",
    status: "sent",
    messageId: input.messageId ?? null,
    from: { email: "office@example.org" },
    to: [{ email: "someone@example.net" }],
    subject: input.subject,
    bodyText: `Body of ${input.subject}`,
    bodyHtml: input.html ?? `<p>Body of ${input.subject}</p>`,
    userId: input.userId ?? null,
    accountId: input.accountId ?? null,
    contacts: input.contactIds.map((contactId) => ({ contactId, role: "to" as const })),
    actor: { kind: "system", id: null, label: "Test" },
  });
}

describe("the email log", () => {
  beforeEach(resetDatabase);

  it("shows mail of readable contacts and the principal's own, nothing else", async () => {
    const team = await createTeam("Youth");
    const member = await createUser({ teams: [{ id: team.id }] });
    const other = await createUser();
    const teamContact = await insertContact({ firstName: "Team", teamId: team.id, email: "t@example.net" });
    const privateContact = await insertContact({ firstName: "Private", ownerId: other.id });
    const visible = await logged({ contactIds: [teamContact.id], subject: "Team mail" });
    const own = await logged({ contactIds: [privateContact.id], userId: member.id, subject: "My mail" });
    const hidden = await logged({ contactIds: [privateContact.id], userId: other.id, subject: "Other mail" });

    const list = await listEmails(contextFor(member), page);
    expect(list.items.map((item) => item.subject).sort()).toEqual(["My mail", "Team mail"]);
    const mine = list.items.find((item) => item.id === own)!;
    // The private contact is not named, even on the principal's own message.
    expect(mine.contacts).toEqual([]);
    expect(list.items.find((item) => item.id === visible)!.contacts).toEqual([
      { id: teamContact.id, label: "Team Moreno" },
    ]);
    await expect(getEmail(contextFor(member), hidden)).rejects.toMatchObject({ status: 404 });
    expect((await listEmails(contextFor(member), { ...page, q: "team" })).total).toBe(1);
    expect((await listEmails(contextFor(member), { ...page, direction: "inbound" })).total).toBe(0);
    await expect(
      listEmails(contextFor(member), { ...page, contactId: privateContact.id }),
    ).rejects.toMatchObject({
      status: 404,
    });

    const { token } = await createApiKey({ scopes: ["mailings:read"] });
    expect((await request("GET", "/api/v1/emails", { token })).status).toBe(403);
  });

  it("returns a message with its thread and blocks remote images unless asked", async () => {
    const admin = await createUser({ role: "admin" });
    const contact = await insertContact();
    const first = await logged({
      contactIds: [contact.id],
      subject: "Plans",
      messageId: "<p1@example.org>",
      html: '<p>Hi</p><img src="https://track.example.net/p.gif" alt="pixel">',
    });
    const reply = await recordEmail(getDb(), {
      direction: "inbound",
      origin: "logged",
      status: "received",
      inReplyTo: "<p1@example.org>",
      from: { email: "someone@example.net" },
      to: [{ email: "office@example.org" }],
      subject: "Re: Plans",
      bodyText: "Thanks",
      bodyHtml: null,
      contacts: [{ contactId: contact.id, role: "from" }],
      actor: { kind: "system", id: null, label: "Test" },
    });
    const detail = await getEmail(contextFor(admin), first);
    expect(detail).toMatchObject({ hasRemoteImages: true, remoteImagesBlocked: true });
    expect(detail.bodyHtml).toBe("<p>Hi</p><span>pixel</span>");
    expect(detail.thread.map((item) => item.id)).toEqual([first, reply]);
    const withImages = await getEmail(contextFor(admin), first, { remoteImages: true });
    expect(withImages.bodyHtml).toContain('src="https://track.example.net/p.gif"');
    const { token } = await createApiKey({ role: "admin" });
    const http = await request("GET", `/api/v1/emails/${first}?remoteImages=true`, { token });
    expect(http.body.remoteImagesBlocked).toBe(false);
  });

  it("suggests readable contacts with their suppression", async () => {
    const member = await createUser();
    await insertContact({
      firstName: "Ada",
      lastName: "Moreno",
      email: "ada@example.org",
      ownerId: member.id,
      emailStatus: "bounced",
    });
    await insertContact({ firstName: "Ada", lastName: "Hidden", email: "hidden@example.org" });
    await insertContact({ firstName: "Ada", lastName: "Noaddress", ownerId: member.id });
    const { suppress } = await import("../../email/suppression");
    await suppress(getDb(), { email: "ada@example.org", reason: "bounced", source: "test" });
    const result = await recipientSuggestions(contextFor(member), { q: "ada" });
    expect(result.items).toEqual([
      expect.objectContaining({ name: "Ada Moreno", email: "ada@example.org", suppressed: "bounced" }),
    ]);
    const address = await recipientSuggestions(contextFor(member), { q: "Ada@example.org" });
    expect(address.address).toEqual({ email: "ada@example.org", suppressed: "bounced" });
  });
});

describe("delivery events", () => {
  beforeEach(resetDatabase);

  async function events(accountId: string, secret: string, body: unknown) {
    return rawRequest("POST", `/api/v1/email-events/${accountId}`, {
      headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  }

  it("suppresses on hard bounces and complaints and updates messages and mailings", async () => {
    const { account, secret } = await insertAccount();
    const contact = await insertContact({ email: "ada@example.org" });
    const emailId = await logged({
      contactIds: [contact.id],
      subject: "News",
      messageId: "<news-1@example.org>",
      accountId: account.id,
    });
    const [mailing] = await getDb()
      .insert(mailings)
      .values({
        name: "News",
        subject: "News",
        bodyHtml: "<p>x</p>",
        status: "sent",
        sentCount: 1,
        recipientCount: 1,
      })
      .returning();
    await getDb().insert(mailingRecipients).values({
      mailingId: mailing!.id,
      contactId: contact.id,
      email: "ada@example.org",
      status: "sent",
      emailId,
    });

    const response = await events(account.id, secret, {
      events: [
        { type: "delivered", email: "ada@example.org", messageId: "news-1@example.org" },
        { type: "open", email: "ada@example.org", messageId: "<news-1@example.org>" },
        { type: "open", email: "ada@example.org", messageId: "<news-1@example.org>" },
        { type: "click", email: "ada@example.org", messageId: "<news-1@example.org>" },
        {
          type: "bounce",
          email: "ADA@example.org",
          messageId: "<news-1@example.org>",
          occurredAt: "2026-11-01T10:00:00+01:00",
        },
        { type: "delivered", email: "ada@example.org", messageId: "<news-1@example.org>" },
        { type: "delivered", email: "nobody@example.org", messageId: "<unknown@example.org>" },
      ],
    });
    expect(response.status).toBe(200);
    expect(response.json).toEqual({ applied: 6, ignored: 1 });
    const [email] = await getDb().select().from(emails).where(eq(emails.id, emailId));
    expect(email).toMatchObject({ status: "bounced" });
    expect(email!.bouncedAt?.toISOString()).toBe("2026-11-01T09:00:00.000Z");
    expect(email!.openedAt).toBeInstanceOf(Date);
    expect(email!.clickedAt).toBeInstanceOf(Date);
    const [recipient] = await getDb().select().from(mailingRecipients);
    expect(recipient).toMatchObject({ status: "bounced" });
    const [counts] = await getDb().select().from(mailings);
    expect(counts).toMatchObject({ bouncedCount: 1, openedCount: 1, clickedCount: 1 });
    expect(await suppressionReason(getDb(), "ada@example.org")).toBe("bounced");
    const [marked] = await getDb().select().from(contacts).where(eq(contacts.id, contact.id));
    expect(marked!.emailStatus).toBe("bounced");
  });

  it("does not suppress on soft bounces; complaints suppress without a message", async () => {
    const { account, secret } = await insertAccount();
    await events(account.id, secret, {
      events: [{ type: "bounce", bounceType: "soft", email: "soft@example.org" }],
    });
    expect(await isSuppressed(getDb(), "soft@example.org")).toBe(false);
    const complaint = await events(account.id, secret, {
      events: [{ type: "complaint", email: "angry@example.org" }],
    });
    expect(complaint.json).toEqual({ applied: 1, ignored: 0 });
    expect(await suppressionReason(getDb(), "angry@example.org")).toBe("complained");
  });

  it("only updates the account's own messages and checks the secret first", async () => {
    const { account, secret } = await insertAccount();
    const other = await insertAccount({ name: "Other", fromEmail: "other@example.org", isDefault: false });
    const contact = await insertContact();
    const emailId = await logged({
      contactIds: [contact.id],
      subject: "X",
      messageId: "<x@example.org>",
      accountId: other.account.id,
    });
    await events(account.id, secret, {
      events: [{ type: "delivered", email: "a@example.org", messageId: "<x@example.org>" }],
    });
    const [email] = await getDb().select().from(emails).where(eq(emails.id, emailId));
    expect(email!.status).toBe("sent");

    expect((await events(account.id, "wrong", { events: [] })).status).toBe(401);
    expect((await events(account.id, secret, { events: [] })).status).toBe(422);
  });
});
