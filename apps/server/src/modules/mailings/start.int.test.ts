import { beforeEach, describe, expect, it } from "vitest";
import { asc, eq } from "drizzle-orm";
import type { FilterState } from "@crm/shared/filters";
import { getDb } from "../../db/client";
import {
  mailingRecipients,
  mailings,
  objectGrants,
  segmentMembers,
  segments,
  webhookDeliveries,
  webhookSubscriptions,
} from "../../db/schema";
import {
  contextFor,
  createApiKey,
  createUser,
  pendingJobs,
  resetDatabase,
  systemContext,
} from "../../test/helpers";
import { insertAccount, insertContact } from "../../email/test-support";
import { suppress } from "../../email/suppression";
import { encryptSecret } from "../../core/crypto";
import { startMailing, type StartMailingInput } from "./start";
import { insertEventWithRegistrations } from "./test-support";

const content = {
  name: "Newsletter",
  subject: "Hello {{contact.firstName}}",
  bodyHtml: "<p>Hi {{contact.name}}</p>",
};

const recipients = (mailingId: string) =>
  getDb()
    .select()
    .from(mailingRecipients)
    .where(eq(mailingRecipients.mailingId, mailingId))
    .orderBy(asc(mailingRecipients.email));

const start = (
  ctx: ReturnType<typeof contextFor>,
  input: Partial<StartMailingInput> & Pick<StartMailingInput, "audience">,
) => getDb().transaction((tx) => startMailing(tx, ctx, { ...content, ...input }));

describe("startMailing", () => {
  beforeEach(async () => {
    await resetDatabase();
    await insertAccount();
  });

  it("snapshots readable contacts with an address, once per address, and queues delivery", async () => {
    const member = await createUser({ name: "Grace Sender", email: "grace@example.org" });
    const other = await createUser();
    const ada = await insertContact({
      firstName: "Ada",
      lastName: "One",
      email: "ada@example.org",
      ownerId: member.id,
      salutation: "Dr.",
    });
    const twin = await insertContact({
      firstName: "Twin",
      lastName: "One",
      email: "ADA@example.org",
      ownerId: member.id,
    });
    const noEmail = await insertContact({ firstName: "Nomail", ownerId: member.id });
    const hidden = await insertContact({
      firstName: "Hidden",
      email: "hidden@example.org",
      ownerId: other.id,
    });
    const blocked = await insertContact({
      firstName: "Blocked",
      email: "blocked@example.org",
      ownerId: member.id,
    });
    await suppress(getDb(), { email: "blocked@example.org", reason: "unsubscribed", source: "test" });

    const result = await start(contextFor(member), {
      audience: { kind: "contacts", contactIds: [ada.id, twin.id, noEmail.id, hidden.id, blocked.id] },
    });
    expect(result).toMatchObject({ recipientCount: 2, suppressedCount: 1 });

    const rows = await recipients(result.mailingId);
    expect(rows.map((row) => [row.email, row.status, row.contactId])).toEqual([
      ["ada@example.org", "pending", ada.id],
      ["blocked@example.org", "suppressed", blocked.id],
    ]);
    expect(rows[0]!.mergeData).toMatchObject({
      "contact.firstName": "Ada",
      "contact.name": "Ada One",
      "contact.salutation": "Dr.",
      "contact.email": "ada@example.org",
      "sender.name": "Grace Sender",
      "sender.email": "grace@example.org",
    });
    expect(rows[1]!.lastError).toBe("unsubscribed");

    const [mailing] = await getDb().select().from(mailings).where(eq(mailings.id, result.mailingId));
    expect(mailing).toMatchObject({
      status: "sending",
      recipientCount: 2,
      suppressedCount: 1,
      ownerId: member.id,
      sentByKind: "user",
      sentById: member.id,
    });
    expect(mailing!.accountId).not.toBeNull();
    const jobs = await pendingJobs("mailings.deliver");
    expect(jobs).toEqual([
      { mailingId: result.mailingId, recipientIds: [rows[0]!.id], batch: "0", round: 1 },
    ]);
  });

  it("resolves segments, filters and event registrants, and stores extra merge data", async () => {
    const admin = await createUser({ role: "admin" });
    const a = await insertContact({ firstName: "Ann", email: "ann@example.org", addressCity: "Springfield" });
    const b = await insertContact({ firstName: "Ben", email: "ben@example.org", addressCity: "Shelbyville" });
    const c = await insertContact({ firstName: "Cat", email: "cat@example.org", addressCity: "Springfield" });
    const ctx = contextFor(admin);

    const [staticSegment] = await getDb()
      .insert(segments)
      .values({ name: "Static", type: "static" })
      .returning();
    await getDb()
      .insert(segmentMembers)
      .values([
        { segmentId: staticSegment!.id, contactId: a.id },
        { segmentId: staticSegment!.id, contactId: b.id },
      ]);
    const filters: FilterState = {
      connector: "and",
      groups: [
        { connector: "and", rules: [{ field: "addressCity", operator: "equals", value: "Springfield" }] },
      ],
    };
    const [dynamicSegment] = await getDb()
      .insert(segments)
      .values({ name: "Dyn", type: "dynamic", filters })
      .returning();

    const emailsOf = async (mailingId: string) => (await recipients(mailingId)).map((row) => row.email);
    expect(
      await emailsOf(
        (await start(ctx, { audience: { kind: "segment", segmentId: staticSegment!.id } })).mailingId,
      ),
    ).toEqual(["ann@example.org", "ben@example.org"]);
    expect(
      await emailsOf(
        (await start(ctx, { audience: { kind: "segment", segmentId: dynamicSegment!.id } })).mailingId,
      ),
    ).toEqual(["ann@example.org", "cat@example.org"]);
    expect(await emailsOf((await start(ctx, { audience: { kind: "filter", filters } })).mailingId)).toEqual([
      "ann@example.org",
      "cat@example.org",
    ]);

    const event = await insertEventWithRegistrations([
      { contactId: a.id, status: "registered" },
      { contactId: b.id, status: "waitlisted" },
      { contactId: c.id, status: "cancelled" },
    ]);
    const result = await start(ctx, {
      bodyHtml: "<p>{{gift.code}} for {{contact.firstName}}</p>",
      audience: { kind: "event", eventId: event.id, statuses: ["registered", "waitlisted"] },
      eventId: event.id,
      recipientMergeData: async (_db, contactIds) =>
        new Map(contactIds.map((id) => [id, { "gift.code": id === a.id ? "A-1" : "B-2" }])),
    });
    const rows = await recipients(result.mailingId);
    expect(rows.map((row) => [row.email, row.mergeData["gift.code"]])).toEqual([
      ["ann@example.org", "A-1"],
      ["ben@example.org", "B-2"],
    ]);
    const [mailing] = await getDb().select().from(mailings).where(eq(mailings.id, result.mailingId));
    expect(mailing!.eventId).toBe(event.id);
  });

  it("checks access to the segment and the event", async () => {
    const owner = await createUser();
    const member = await createUser();
    const [segment] = await getDb()
      .insert(segments)
      .values({ name: "Private", type: "static", ownerId: owner.id })
      .returning();
    await expect(
      start(contextFor(member), { audience: { kind: "segment", segmentId: segment!.id } }),
    ).rejects.toMatchObject({
      status: 422,
      fields: { audience: [expect.stringContaining("segment")] },
    });
    const event = await insertEventWithRegistrations([], { ownerId: owner.id });
    await expect(
      start(contextFor(member), { audience: { kind: "event", eventId: event.id, statuses: ["registered"] } }),
    ).rejects.toMatchObject({ status: 422, fields: { audience: [expect.stringContaining("event")] } });
    await expect(
      start(contextFor(owner), { audience: { kind: "event", eventId: event.id, statuses: ["sleeping"] } }),
    ).rejects.toMatchObject({ status: 422 });
    expect(await getDb().select().from(mailings)).toEqual([]);
  });

  it("refuses unknown merge fields and completes an empty audience at once", async () => {
    const admin = await createUser({ role: "admin" });
    await expect(
      start(contextFor(admin), {
        subject: "Hi {{first_name}}",
        audience: { kind: "contacts", contactIds: [] },
      }),
    ).rejects.toMatchObject({
      status: 422,
      fields: { subject: [expect.stringContaining("{{first_name}}")] },
    });

    await getDb()
      .insert(webhookSubscriptions)
      .values({
        name: "All",
        url: "https://hooks.example.org/crm",
        secretEncrypted: encryptSecret("secret"),
        topics: ["mailing.sent"],
      });
    const result = await start(contextFor(admin), { audience: { kind: "contacts", contactIds: [] } });
    expect(result).toMatchObject({ recipientCount: 0, suppressedCount: 0 });
    const [mailing] = await getDb().select().from(mailings).where(eq(mailings.id, result.mailingId));
    expect(mailing!.status).toBe("sent");
    expect(mailing!.completedAt).not.toBeNull();
    expect(await pendingJobs("mailings.deliver")).toEqual([]);
    const [delivery] = await getDb().select().from(webhookDeliveries);
    expect(delivery).toMatchObject({ topic: "mailing.sent" });
    expect((delivery!.payload as { data: { id: string; status: string } }).data).toMatchObject({
      id: result.mailingId,
      status: "sent",
    });
  });

  it("runs as the system or an API key and splits large audiences into batches", async () => {
    const created = await Promise.all(
      Array.from({ length: 60 }, (_, index) =>
        insertContact({
          firstName: `P${index}`,
          email: `person${String(index).padStart(2, "0")}@example.org`,
        }),
      ),
    );
    const owner = await createUser({ name: "Owner Person", email: "owner@example.org" });
    const result = await start(systemContext(), {
      ownerId: owner.id,
      audience: { kind: "contacts", contactIds: created.map((contact) => contact.id) },
    });
    expect(result.recipientCount).toBe(60);
    const jobs = await pendingJobs("mailings.deliver");
    expect(jobs.map((job) => job.recipientIds.length)).toEqual([50, 10]);
    const [first] = await recipients(result.mailingId);
    expect(first!.mergeData["sender.name"]).toBe("Owner Person");

    const { principal } = await createApiKey({ role: "manager" });
    const byKey = await start(contextFor(principal), {
      audience: { kind: "contacts", contactIds: [created[0]!.id] },
    });
    const grants = await getDb()
      .select()
      .from(objectGrants)
      .where(eq(objectGrants.entityId, byKey.mailingId));
    expect(grants).toMatchObject([{ principalType: "api_key", principalId: principal.id, level: "manage" }]);
  });
});
