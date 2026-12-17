import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { getDb } from "../../db/client";
import {
  activities,
  auditLog,
  contacts,
  emailAccounts,
  emailContacts,
  emails,
  emailThreads,
  inboundMessages,
  settings,
  webhookDeliveries,
  webhookSubscriptions,
} from "../../db/schema";
import { encryptSecret } from "../../core/crypto";
import type { WebhookPayload } from "../../core/events";
import { createUser, resetDatabase } from "../../test/helpers";
import { insertAccount, insertContact, jobsOf, rawRequest } from "../test-support";
import { MAX_PARTICIPANTS, processInbound } from "./process";
import { pollImapAccount, type ImapSession } from "./imap";
import { dkimKey, rawMessage, signMessage, stubResolver, type DkimKey, type TestMessage } from "./testing";

let staffKey: DkimKey;
let partnerKey: DkimKey;
beforeAll(() => {
  staffKey = dkimKey("example.org");
  partnerKey = dkimKey("partner.example");
});
const resolver = () => stubResolver([staffKey, partnerKey]);

async function post(accountId: string, secret: string, raw: Buffer | string) {
  return rawRequest("POST", `/api/v1/inbound-email/${accountId}`, {
    headers: { authorization: `Bearer ${secret}`, "content-type": "message/rfc822" },
    body: typeof raw === "string" ? Buffer.from(raw) : raw,
  });
}

/** Posts a message through the webhook and processes the queued job. */
async function receive(accountId: string, secret: string, message: TestMessage, key: DkimKey | null) {
  const raw = key ? await signMessage(rawMessage(message), key) : Buffer.from(rawMessage(message));
  const response = await post(accountId, secret, raw);
  expect(response.status).toBe(202);
  if (!response.json.id) return { response, outcome: null };
  const outcome = await processInbound(response.json.id, { resolver: resolver() });
  return { response, outcome };
}

describe("logging received mail", () => {
  beforeEach(resetDatabase);

  it("logs a user's BCC to the logging mailbox and creates the unknown contact", async () => {
    await getDb()
      .insert(webhookSubscriptions)
      .values({
        name: "All",
        url: "https://hooks.example.org/in",
        secretEncrypted: encryptSecret("s"),
        topics: ["*"],
      });
    const { account, secret } = await insertAccount({ fromEmail: "log@example.org" });
    const ada = await createUser({ name: "Ada Moreno", email: "ada@example.org" });
    const known = await insertContact({
      firstName: "Charles",
      lastName: "Babbage",
      email: "charles@partner.example",
    });
    const { response, outcome } = await receive(
      account.id,
      secret,
      {
        from: "Ada Moreno <ada@example.org>",
        to: ['"Brown, Alan" <alan@partner.example>', "grace@example.org"],
        cc: ["Charles@Partner.example", "log@example.org"],
        subject: "Engine plans",
        messageId: "<plans-1@example.org>",
        text: "Here are the plans.",
        html: '<p>Here are the <b>plans</b>.</p><script>alert(1)</script><img src="https://track.example.net/p.gif">',
      },
      staffKey,
    );
    expect(response.json).toMatchObject({ duplicate: false });
    expect(outcome).toMatchObject({ status: "processed" });

    const [email] = await getDb().select().from(emails);
    expect(email).toMatchObject({
      direction: "outbound",
      origin: "logged",
      status: "sent",
      messageId: "<plans-1@example.org>",
      subject: "Engine plans",
      fromEmail: "ada@example.org",
      userId: ada.id,
      accountId: account.id,
    });
    expect(email!.bodyHtml).toContain("<b>plans</b>");
    expect(email!.bodyHtml).not.toContain("script");
    expect(email!.bodyText).toContain("Here are the plans.");

    const created = await getDb().select().from(contacts).where(eq(contacts.email, "alan@partner.example"));
    expect(created[0]).toMatchObject({
      firstName: "Alan",
      lastName: "Brown",
      ownerId: ada.id,
      autoCreated: true,
      source: "email",
    });
    // The new contact is audited and announced like any other.
    const audited = await getDb().select().from(auditLog).where(eq(auditLog.entityId, created[0]!.id));
    expect(audited).toMatchObject([
      { action: "create", entityType: "contact", actorKind: "system", actorLabel: "Email logging" },
    ]);
    const announced = await getDb()
      .select()
      .from(webhookDeliveries)
      .where(eq(webhookDeliveries.topic, "contact.created"));
    expect(announced.map((delivery) => (delivery.payload as WebhookPayload).data)).toMatchObject([
      { id: created[0]!.id, email: "alan@partner.example" },
    ]);
    // Staff (grace@, the logging mailbox) are never contacts.
    expect(await getDb().select().from(contacts).where(eq(contacts.email, "grace@example.org"))).toEqual([]);
    const links = await getDb().select().from(emailContacts);
    expect(links.map((link) => [link.contactId, link.role]).sort()).toEqual(
      [
        [created[0]!.id, "to"],
        [known.id, "cc"],
      ].sort(),
    );
    const timeline = await getDb().select().from(activities).where(eq(activities.type, "email"));
    expect(timeline).toHaveLength(2);
    expect(timeline[0]).toMatchObject({ title: "Engine plans", relatedId: email!.id, actorId: ada.id });

    const [inbound] = await getDb().select().from(inboundMessages);
    expect(inbound).toMatchObject({ status: "processed", emailId: email!.id, raw: null, source: "webhook" });
  });

  it("logs a contact's message to a user as inbound and threads the reply", async () => {
    const { account, secret } = await insertAccount({ fromEmail: "log@example.org" });
    const grace = await createUser({ email: "grace@example.org" });
    const charles = await insertContact({ firstName: "Charles", email: "charles@partner.example" });
    await receive(
      account.id,
      secret,
      {
        from: "grace@example.org",
        to: ["charles@partner.example"],
        subject: "Visit",
        messageId: "<visit-1@example.org>",
      },
      staffKey,
    );
    const { outcome } = await receive(
      account.id,
      secret,
      {
        from: "Charles <charles@partner.example>",
        to: ["Grace <grace@example.org>"],
        subject: "Re: Visit",
        messageId: "<visit-2@partner.example>",
        inReplyTo: "<visit-1@example.org>",
        references: ["<visit-1@example.org>"],
      },
      partnerKey,
    );
    expect(outcome).toMatchObject({ status: "processed" });
    const rows = await getDb().select().from(emails).orderBy(emails.occurredAt);
    expect(rows.map((row) => [row.direction, row.status, row.userId])).toEqual([
      ["outbound", "sent", grace.id],
      ["inbound", "received", grace.id],
    ]);
    expect(rows[1]!.threadId).toBe(rows[0]!.threadId);
    const [thread] = await getDb().select().from(emailThreads);
    expect(thread).toMatchObject({ messageCount: 2, normalizedSubject: "visit" });
    const links = await getDb().select().from(emailContacts).where(eq(emailContacts.emailId, rows[1]!.id));
    expect(links).toEqual([{ emailId: rows[1]!.id, contactId: charles.id, role: "from" }]);
  });

  it("creates at most 100 contacts from one message", async () => {
    const { account, secret } = await insertAccount({ fromEmail: "log@example.org" });
    await createUser({ email: "grace@example.org" });
    const { outcome } = await receive(
      account.id,
      secret,
      {
        from: "mallory@partner.example",
        to: ["grace@example.org"],
        cc: Array.from({ length: 300 }, (_, index) => `p${index}@made-up.example`),
      },
      partnerKey,
    );
    expect(outcome).toMatchObject({ status: "processed" });
    expect(await getDb().$count(contacts)).toBe(MAX_PARTICIPANTS);
  });

  it("logs a message whose HTML is too deep to parse, without it", async () => {
    const { account, secret } = await insertAccount({ fromEmail: "log@example.org" });
    await createUser({ email: "grace@example.org" });
    const start = performance.now();
    const { outcome } = await receive(
      account.id,
      secret,
      {
        from: "mallory@partner.example",
        to: ["grace@example.org"],
        subject: "Zero\u0000 byte 😀",
        text: " ",
        html: `${"<b>".repeat(20)}\r\n`.repeat(100_000),
      },
      partnerKey,
    );
    expect(performance.now() - start).toBeLessThan(5000);
    expect(outcome).toMatchObject({ status: "processed" });
    const [email] = await getDb().select().from(emails);
    expect(email).toMatchObject({ subject: "Zero byte 😀", bodyHtml: null });
  });

  it("threads by subject when reply headers are missing", async () => {
    const { account, secret } = await insertAccount();
    await createUser({ email: "grace@example.org" });
    await insertContact({ email: "charles@partner.example" });
    await receive(
      account.id,
      secret,
      { from: "grace@example.org", to: ["charles@partner.example"], subject: "Budget 2027" },
      staffKey,
    );
    await receive(
      account.id,
      secret,
      { from: "charles@partner.example", to: ["grace@example.org"], subject: "AW: Budget 2027" },
      partnerKey,
    );
    await receive(
      account.id,
      secret,
      { from: "charles@partner.example", to: ["grace@example.org"], subject: "Budget 2027" },
      partnerKey,
    );
    const rows = await getDb().select({ threadId: emails.threadId }).from(emails).orderBy(emails.createdAt);
    expect(rows[1]!.threadId).toBe(rows[0]!.threadId);
    // Without a reply prefix the same subject starts a new thread.
    expect(rows[2]!.threadId).not.toBe(rows[0]!.threadId);
  });

  it("requires sender authentication", async () => {
    const { account, secret } = await insertAccount();
    await createUser({ email: "ada@example.org" });
    const message = { from: "ada@example.org", to: ["alan@partner.example"], subject: "Forged" };
    const unsigned = await receive(account.id, secret, message, null);
    expect(unsigned.outcome).toEqual({ status: "ignored", reason: "sender_not_authenticated" });
    // Signed by another domain than From.
    const misaligned = await receive(account.id, secret, { ...message, messageId: "<other@x>" }, partnerKey);
    expect(misaligned.outcome).toEqual({ status: "ignored", reason: "sender_not_authenticated" });
    expect(await getDb().select().from(emails)).toEqual([]);
    expect(await getDb().select().from(contacts)).toEqual([]);
    const [row] = await getDb()
      .select()
      .from(inboundMessages)
      .where(eq(inboundMessages.id, unsigned.response.json.id));
    expect(row).toMatchObject({ status: "ignored", reason: "sender_not_authenticated", raw: null });
  });

  it("trusts the configured server's Authentication-Results", async () => {
    const { account, secret } = await insertAccount({ trustedAuthservId: "mx.example.org" });
    await createUser({ email: "ada@example.org" });
    const { outcome } = await receive(
      account.id,
      secret,
      {
        from: "ada@example.org",
        to: ["alan@partner.example"],
        headers: [
          "Authentication-Results: mx.example.org; spf=pass smtp.mailfrom=bounce.example.org; dkim=none",
        ],
      },
      null,
    );
    expect(outcome).toMatchObject({ status: "processed" });
  });

  it("ignores duplicates, staff-only mail, mail without users and unknown people when creation is off", async () => {
    const { account, secret } = await insertAccount();
    await createUser({ email: "ada@example.org" });
    await createUser({ email: "grace@example.org" });
    const message = { from: "ada@example.org", to: ["alan@partner.example"], messageId: "<dup@example.org>" };
    await receive(account.id, secret, message, staffKey);
    const again = await post(account.id, secret, await signMessage(rawMessage(message), staffKey));
    expect(again.json).toEqual({ id: null, duplicate: true });
    // The same message through another account is stored, then recognized as logged already.
    const second = await insertAccount({ name: "Second", fromEmail: "log2@example.org", isDefault: false });
    expect((await receive(second.account.id, second.secret, message, staffKey)).outcome).toEqual({
      status: "ignored",
      reason: "duplicate",
    });

    expect(
      (
        await receive(
          account.id,
          secret,
          { from: "ada@example.org", to: ["grace@example.org", "info@example.org"] },
          staffKey,
        )
      ).outcome,
    ).toEqual({ status: "ignored", reason: "internal_only" });
    expect(
      (
        await receive(
          account.id,
          secret,
          { from: "charles@partner.example", to: ["someone@partner.example"] },
          partnerKey,
        )
      ).outcome,
    ).toEqual({ status: "ignored", reason: "no_user" });

    await getDb().insert(settings).values({ key: "createContactsFromEmail", value: false });
    expect(
      (await receive(account.id, secret, { from: "ada@example.org", to: ["new@partner.example"] }, staffKey))
        .outcome,
    ).toEqual({ status: "ignored", reason: "no_contact" });
    expect(
      (
        await receive(
          account.id,
          secret,
          { from: "ada@example.org", to: ["noreply@partner.example"] },
          staffKey,
        )
      ).outcome,
    ).toEqual({ status: "ignored", reason: "no_contact" });
    expect(await getDb().select().from(emails)).toHaveLength(1);
  });

  it("authenticates the webhook and limits the size", async () => {
    const { account, secret } = await insertAccount();
    const raw = rawMessage({ from: "ada@example.org", to: ["alan@partner.example"] });
    expect((await post(account.id, "wrong", raw)).status).toBe(401);
    expect((await post(crypto.randomUUID(), secret, raw)).status).toBe(401);
    expect(
      (
        await rawRequest("POST", `/api/v1/inbound-email/${account.id}`, {
          body: raw,
          headers: { "content-type": "message/rfc822" },
        })
      ).status,
    ).toBe(401);
    await getDb().update(emailAccounts).set({ isActive: false }).where(eq(emailAccounts.id, account.id));
    expect((await post(account.id, secret, raw)).status).toBe(401);
    await getDb().update(emailAccounts).set({ isActive: true }).where(eq(emailAccounts.id, account.id));
    const huge = Buffer.alloc(10 * 1024 * 1024 + 10, 97);
    expect((await post(account.id, secret, huge)).status).toBe(413);
    const ok = await post(account.id, secret, raw);
    expect(ok.status).toBe(202);
    expect((await jobsOf("email.process-inbound")).map((job) => job.payload)).toEqual([
      { inboundId: ok.json.id },
    ]);
  });

  it("retries when DNS fails and gives up on the last attempt", async () => {
    const { account, secret } = await insertAccount();
    await createUser({ email: "ada@example.org" });
    const raw = await signMessage(
      rawMessage({ from: "ada@example.org", to: ["alan@partner.example"] }),
      staffKey,
    );
    const { json } = await post(account.id, secret, raw);
    const failing = stubResolver([staffKey], { fail: true });
    await expect(processInbound(json.id, { resolver: failing })).rejects.toThrow(/DKIM/);
    expect(await processInbound(json.id, { resolver: failing, lastAttempt: true })).toEqual({
      status: "failed",
      reason: "authentication_unavailable",
    });
    const [row] = await getDb().select().from(inboundMessages);
    expect(row!.raw).not.toBeNull();
  });
});

describe("IMAP polling", () => {
  beforeEach(resetDatabase);

  function fakeMailbox(messages: Map<number, Buffer>, state: { uidValidity: string; seen: Set<number> }) {
    const calls: string[] = [];
    const connector = async (): Promise<ImapSession> => ({
      open: async (mailbox) => {
        calls.push(`open ${mailbox}`);
        const uids = [...messages.keys()];
        return { uidValidity: state.uidValidity, uidNext: Math.max(0, ...uids) + 1, exists: messages.size };
      },
      newUids: async (after) =>
        [...messages.keys()]
          .filter((uid) => (after === null ? !state.seen.has(uid) : uid > after))
          .sort((a, b) => a - b),
      size: async (uid) => messages.get(uid)?.length ?? null,
      source: async (uid) => messages.get(uid) ?? null,
      markSeen: async (uid) => {
        state.seen.add(uid);
      },
      close: async () => {
        calls.push("close");
      },
    });
    return { connector, calls };
  }

  it("stores new messages once, marks them seen and follows UIDVALIDITY", async () => {
    const { account } = await insertAccount({
      imapEnabled: true,
      imapHost: "imap.example.org",
      imapUser: "log",
    });
    const message = (n: number) =>
      Buffer.from(rawMessage({ from: "ada@example.org", messageId: `<m${n}@example.org>` }));
    const messages = new Map([
      [3, message(3)],
      [5, message(5)],
    ]);
    const state = { uidValidity: "100", seen: new Set([3]) };
    const { connector, calls } = fakeMailbox(messages, state);

    // First poll: only unseen messages.
    expect(await pollImapAccount(account.id, connector)).toEqual({ stored: 1 });
    expect(calls).toEqual(["open INBOX", "close"]);
    let [row] = await getDb().select().from(emailAccounts);
    expect(row).toMatchObject({ imapUidValidity: "100", imapLastUid: 5, lastInboundError: null });
    expect(state.seen.has(5)).toBe(true);

    // Next poll: only UIDs above the last one.
    messages.set(6, message(6));
    expect(await pollImapAccount(account.id, connector)).toEqual({ stored: 1 });
    expect(await pollImapAccount(account.id, connector)).toEqual({ stored: 0 });
    const stored = await getDb().select().from(inboundMessages);
    expect(stored.map((item) => item.source)).toEqual(["imap", "imap"]);
    expect(await jobsOf("email.process-inbound")).toHaveLength(2);

    // The server renumbered the mailbox: read unseen messages again (duplicates are skipped by Message-ID).
    state.uidValidity = "200";
    messages.clear();
    messages.set(1, message(6));
    messages.set(2, message(7));
    expect(await pollImapAccount(account.id, connector)).toEqual({ stored: 2 });
    [row] = await getDb().select().from(emailAccounts);
    expect(row).toMatchObject({ imapUidValidity: "200", imapLastUid: 2 });
    expect(await getDb().select().from(inboundMessages)).toHaveLength(3);
  });

  it("reads only unseen messages again when the first poll fails midway", async () => {
    const { account } = await insertAccount({
      imapEnabled: true,
      imapHost: "imap.example.org",
      imapUser: "log",
    });
    const message = (n: number) =>
      Buffer.from(rawMessage({ from: "ada@example.org", messageId: `<m${n}@example.org>` }));
    const messages = new Map([
      [3, message(3)],
      [4, message(4)],
      [5, message(5)],
    ]);
    const state = { uidValidity: "100", seen: new Set([4]) };
    const { connector } = fakeMailbox(messages, state);
    let fail = true;
    const failing = async (): Promise<ImapSession> => {
      const session = await connector();
      return {
        ...session,
        source: async (uid: number) => {
          if (uid === 5 && fail) throw new Error("Connection lost");
          return session.source(uid);
        },
      };
    };

    expect(await pollImapAccount(account.id, failing)).toEqual({ stored: 1, error: "Connection lost" });
    fail = false;
    expect(await pollImapAccount(account.id, failing)).toEqual({ stored: 1 });
    const stored = await getDb().select().from(inboundMessages);
    expect(stored).toHaveLength(2);
    const [row] = await getDb().select().from(emailAccounts);
    expect(row).toMatchObject({ imapLastUid: 5 });
  });

  it("records connection errors on the account and keeps progress", async () => {
    const { account } = await insertAccount({
      imapEnabled: true,
      imapHost: "imap.example.org",
      imapUser: "log",
    });
    const result = await pollImapAccount(account.id, async () => {
      throw new Error("Connection timed out");
    });
    expect(result).toEqual({ stored: 0, error: "Connection timed out" });
    const [row] = await getDb().select().from(emailAccounts);
    expect(row!.lastInboundError).toBe("Connection timed out");
    const disabled = await insertAccount({ name: "Off", fromEmail: "off@example.org", isDefault: false });
    expect(
      await pollImapAccount(disabled.account.id, async () => {
        throw new Error("never called");
      }),
    ).toEqual({ stored: 0, skipped: "disabled" });
  });
});
