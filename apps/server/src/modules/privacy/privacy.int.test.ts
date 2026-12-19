import { beforeEach, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { getDb } from "../../db/client";
import {
  activities,
  anonymousActivityTotals,
  auditLog,
  contacts,
  crmEvents,
  eventParticipants,
  eventOccurrences,
  contactOrganizations,
  emailContacts,
  emails,
  emailThreads,
  inboundMessages,
  emailSuppressions,
  followUps,
  forms,
  formSubmissions,
  notifications,
  organizations,
  outboundMessages,
  webhookDeliveries,
  webhookSubscriptions,
} from "../../db/schema";
import { addressHash } from "../../core/crypto";
import {
  contextFor,
  createApiKey,
  createUser,
  request,
  resetDatabase,
  runTask,
  signIn,
} from "../../test/helpers";
import { insertAccount, runJobs } from "../../email/test-support";
import { sendEmail } from "../emails/service";
import type { PrivacyItem } from "@crm/shared/api/privacy";

beforeEach(resetDatabase);
const password = "example-long-password";
const old = new Date("2020-03-01T10:00:00Z");
async function setup() {
  const db = getDb();
  const user = await createUser({ role: "admin", password });
  const cookie = await signIn(user.email, password);
  const [a, b] = await db
    .insert(contacts)
    .values([
      { firstName: "Lee", email: "lee@example.org", notes: "Private note" },
      { firstName: "Bo", email: "bo@example.org" },
    ])
    .returning();
  const id = a!.id;
  const [org] = await db.insert(organizations).values({ name: "Club" }).returning();
  await db.insert(contactOrganizations).values([
    { contactId: id, organizationId: org!.id },
    { contactId: b!.id, organizationId: org!.id },
  ]);
  const [form] = await db.insert(forms).values({ title: "Feedback", slug: "feedback" }).returning();
  const [submission, unverified] = await db
    .insert(formSubmissions)
    .values([
      {
        formId: form!.id,
        contactId: id,
        contactOutcome: "created",
        answers: { name: "Lee" },
        locale: "en",
        createdAt: old,
      },
      {
        formId: form!.id,
        contactId: id,
        contactOutcome: "matched",
        answers: { name: "Someone else" },
        locale: "en",
      },
    ])
    .returning();
  await db.insert(activities).values([
    {
      entityType: "contact",
      entityId: id,
      actorKind: "system",
      type: "form_submission",
      metadata: { submissionId: submission!.id },
      body: "Lee",
    },
    {
      entityType: "contact",
      entityId: id,
      actorKind: "system",
      type: "note",
      body: "Private note",
      occurredAt: old,
    },
  ]);
  const msg = {
    direction: "outbound" as const,
    origin: "logged" as const,
    status: "sent" as const,
    fromEmail: "staff@example.org",
    occurredAt: old,
  };
  const [thread] = await db
    .insert(emailThreads)
    .values({
      subject: "Private subject",
      normalizedSubject: "private subject",
      lastMessageAt: old,
      messageCount: 2,
    })
    .returning();
  const [shared, personal] = await db
    .insert(emails)
    .values([
      {
        ...msg,
        threadId: thread!.id,
        subject: "Re: Club",
        to: [{ email: "lee@example.org" }, { email: "bo@example.org" }],
        bodyText: "For Bo",
      },
      {
        ...msg,
        threadId: thread!.id,
        subject: "Private subject",
        to: [{ email: "lee@example.org" }],
        bodyText: "For Lee",
      },
    ])
    .returning();
  await db
    .insert(inboundMessages)
    .values({ source: "imap", emailId: personal!.id, status: "processed", messageIdHash: "receipt" });
  await db.insert(emailContacts).values([
    { emailId: shared!.id, contactId: id, role: "to" },
    { emailId: shared!.id, contactId: b!.id, role: "to" },
    { emailId: personal!.id, contactId: id, role: "to" },
  ]);
  const [sub] = await db
    .insert(webhookSubscriptions)
    .values({ name: "Hook", url: "https://hook.example.org", secretEncrypted: "test" })
    .returning();
  await db.insert(webhookDeliveries).values({
    eventId: crypto.randomUUID(),
    subscriptionId: sub!.id,
    topic: "form.submission_created",
    payload: { data: { id: submission!.id, answers: { name: "Lee" } } },
  });
  await db
    .insert(emailSuppressions)
    .values({ addressHash: addressHash(a!.email!), email: a!.email, reason: "unsubscribed", source: "test" });
  await db.insert(auditLog).values({
    entityType: "contact",
    entityId: id,
    actorKind: "system",
    action: "create",
    changes: { firstName: "Lee" },
  });
  const path = "/api/v1/contacts/" + id + "/privacy/";
  const post = (route: string, body: unknown = {}) => request("POST", path + route, { cookie, body });
  return { db, id, user, other: b!.id, shared: shared!.id, unverified: unverified!.id, post, path, cookie };
}

it.each(["manual", "retention"])(
  "includes messages delivered after soft deletion in %s cleanup",
  async (mode) => {
    const { db, id, other, user, post, cookie } = await setup();
    await insertAccount();
    for (const shared of [false, true]) {
      await sendEmail(contextFor(user), {
        to: [{ contactId: id }, ...(shared ? [{ contactId: other }] : [])],
        subject: shared ? "Group update" : "Personal update",
        bodyHtml: "<p>Example message</p>",
      });
    }
    await db.update(contacts).set({ deletedAt: old }).where(eq(contacts.id, id));
    await runJobs(["email.send-outbound"]);
    const sent = () => db.select().from(emails).where(eq(emails.origin, "sent"));
    expect(await sent()).toHaveLength(2);
    const { body } = await post("preview");
    expect(body).toMatchObject({ privateEmails: 2, sharedEmails: 2, pendingMail: false });
    if (mode === "manual") {
      expect((await post("erase", { revision: body.revision, action: "delete", confirm: true })).status).toBe(
        200,
      );
    } else {
      expect(
        (await request("PUT", "/api/v1/settings", { cookie, body: { deletedContactDays: 30 } })).status,
      ).toBe(200);
      await runTask("privacy.retention", {});
    }
    expect(await sent()).toMatchObject([{ subject: "Group update" }]);
    expect(
      await db.select().from(emailThreads).where(eq(emailThreads.subject, "Personal update")),
    ).toHaveLength(0);
    expect(await db.select().from(outboundMessages)).toMatchObject([
      { contactLinks: [{ contactId: other }] },
    ]);
  },
);

it("invalidates a stale review and clears the current follow-up and reminder on erasure", async () => {
  const { db, id, user, post } = await setup();
  const { revision } = (await post("preview")).body;
  const [followUp] = await db
    .insert(followUps)
    .values({
      entityType: "contact",
      entityId: id,
      action: "Call Lee",
      dueDate: "2026-03-01",
      remind: true,
    })
    .returning();
  await db.insert(notifications).values({
    userId: user.id,
    entityType: "follow_up",
    entityId: followUp!.revision,
    type: "follow_up_due",
    title: "Call Lee",
  });
  const erase = (revision: string) => post("erase", { revision, action: "delete", confirm: true });
  expect((await erase(revision)).status).toBe(409);
  expect((await erase((await post("preview")).body.revision)).status).toBe(200);
  expect(await db.select().from(followUps)).toHaveLength(0);
  expect(await db.select().from(notifications)).toHaveLength(0);
});

it("exports only reviewed entries and protects a second recipient and the opt-out on erasure", async () => {
  const { db, id, other, shared, unverified, post } = await setup();
  const preview = await post("preview");
  expect(preview.body).toMatchObject({ sharedEmails: 1, privateEmails: 1, activities: 2, links: 1 });
  const { revision, items } = preview.body;
  const include = items.filter((i: PrivacyItem) => i.kind !== "unverified").map((i: PrivacyItem) => i.key);
  expect((await post("export", { revision, include: [shared] })).status).toBe(422);
  const report = await post("export", { revision, include });
  expect(report.status).toBe(200);
  expect(JSON.stringify(report.body)).toContain("lee@example.org");
  expect(JSON.stringify(report.body)).not.toMatch(/bo@example|For Bo|Someone else|actorKind|searchText/);
  expect((await post("erase", { revision, action: "anonymize", confirm: true })).status).toBe(200);
  expect(await db.select().from(contacts)).toMatchObject([{ id: other }]);
  expect(await db.select().from(contactOrganizations)).toMatchObject([{ contactId: other }]);
  expect(await db.select().from(emails)).toMatchObject([{ id: shared, bodyText: "For Bo" }]);
  expect(await db.select().from(emailThreads)).toMatchObject([
    { messageCount: 1, subject: "Re: Club", normalizedSubject: "club" },
  ]);
  expect(await db.select().from(inboundMessages)).toMatchObject([
    { messageIdHash: "receipt", emailId: null, raw: null },
  ]);
  expect(await db.select().from(emailContacts)).toMatchObject([{ contactId: other }]);
  expect(await db.select().from(formSubmissions)).toMatchObject([{ id: unverified, contactId: null }]);
  expect(await db.select().from(activities)).toHaveLength(0);
  expect(await db.select().from(webhookDeliveries)).toHaveLength(0);
  expect(await db.select().from(emailSuppressions)).toMatchObject([
    { email: null, addressHash: addressHash("lee@example.org") },
  ]);
  expect(
    (await db.select().from(auditLog).where(eq(auditLog.entityId, id))).map((r) => r.changes),
  ).not.toContainEqual({ firstName: "Lee" });
  expect(await db.select().from(anonymousActivityTotals)).toContainEqual({
    kind: "note",
    year: 2020,
    count: 1,
  });
  expect((await post("preview")).status).toBe(404);
});

it("erases reviewed answers on request without touching a new owner of the same address", async () => {
  const { db, id, post, unverified } = await setup();
  await db.update(contacts).set({ deletedAt: old }).where(eq(contacts.id, id));
  const [replacement] = await db
    .insert(contacts)
    .values({ firstName: "New", email: "lee@example.org" })
    .returning();
  const { revision } = (await post("preview")).body;
  expect(
    (await post("erase", { revision, action: "delete", confirm: true, verifiedSubmissions: [unverified] }))
      .status,
  ).toBe(200);
  expect(await db.select().from(formSubmissions)).toHaveLength(0);
  expect(await db.select().from(contacts).where(eq(contacts.id, replacement!.id))).toMatchObject([
    { email: "lee@example.org" },
  ]);
  expect(await db.select().from(emailSuppressions)).toMatchObject([{ email: "lee@example.org" }]);
  expect(await db.select().from(anonymousActivityTotals)).toHaveLength(0);
});

it("requires a signed-in admin, current preview, explicit confirmation and a clear outbox", async () => {
  const { id, path, post, db } = await setup();
  const { token } = await createApiKey({ role: "admin" });
  const member = await createUser({ role: "manager", password });
  const cookie = await signIn(member.email, password);
  for (const auth of [{ token }, { cookie }])
    expect((await request("POST", path + "preview", auth)).status).toBe(403);
  const { revision } = (await post("preview")).body;
  expect((await post("erase", { revision, action: "delete" })).status).toBe(422);
  await db.update(contacts).set({ version: 2 }).where(eq(contacts.id, id));
  expect((await post("erase", { revision, action: "delete", confirm: true })).status).toBe(409);
  await db.insert(outboundMessages).values({
    kind: "one",
    toEmail: "lee@example.org",
    contactLinks: [{ role: "to", contactId: id }],
    subject: "Wait",
    bodyText: "Wait",
    bodyHtml: "Wait",
  });
  const pending = await post("preview");
  expect(pending.body.pendingMail).toBe(true);
  expect(
    (await post("erase", { revision: pending.body.revision, action: "delete", confirm: true })).status,
  ).toBe(409);
  expect(await db.select().from(contacts)).toHaveLength(2);
});

it("keeps all by default, expires distinct categories independently and can safely retry", async () => {
  const { db, cookie, id, shared, other } = await setup();
  const save = (body: unknown) => request("PUT", "/api/v1/settings", { cookie, body });
  await db.update(contacts).set({ deletedAt: old }).where(eq(contacts.id, id));
  await runTask("privacy.retention", {});
  expect(await db.select().from(contacts)).toHaveLength(2);
  expect(await db.select().from(formSubmissions)).toHaveLength(2);
  expect(await db.select().from(emails)).toHaveLength(2);
  expect((await save({ deletedContactDays: -1 })).status).toBe(422);
  expect((await save({ submissionDays: 30, loggedEmailDays: 60 })).status).toBe(200);
  await runTask("privacy.retention", {});
  expect(await db.select().from(contacts)).toHaveLength(2);
  expect(await db.select().from(formSubmissions)).toHaveLength(1);
  expect(await db.select().from(activities)).toMatchObject([{ type: "note" }]);
  expect(await db.select().from(emails)).toMatchObject([{ id: shared }]);
  expect((await save({ deletedContactDays: 60 })).status).toBe(200);
  await runTask("privacy.retention", {});
  await runTask("privacy.retention", {});
  expect(await db.select().from(contacts)).toMatchObject([{ id: other }]);
  expect(await db.select().from(anonymousActivityTotals)).toHaveLength(0);
  expect(await db.select().from(auditLog).where(eq(auditLog.action, "privacy.delete"))).toHaveLength(1);
});

it("reviews only linked bookings and erases guest details without promoting an erased waiting guest", async () => {
  const { db, id, user, post } = await setup();
  const [event] = await db
    .insert(crmEvents)
    .values({
      owner: user.id,
      title: "Workshop",
      visibility: "public",
      fields: [{ id: "q", label: "Lunch" }],
    })
    .returning();
  const [session] = await db
    .insert(eventOccurrences)
    .values({
      eventId: event!.id,
      title: "Day one",
      starts: old,
      ends: new Date(),
      capacity: 1,
      meetingUrl: "https://private.example.org",
    })
    .returning();
  const [guest] = await db
    .insert(eventParticipants)
    .values({
      occurrenceId: session!.id,
      contactId: id,
      state: "waitlisted",
      email: "lee@example.org",
      name: "Lee",
      answers: { q: "Soup" },
    })
    .returning();
  const { body } = await post("preview");
  const entry = body.items.find((i: PrivacyItem) => i.kind === "event");
  expect(entry.values.answers).toEqual([{ question: "Lunch", value: "Soup" }]);
  expect(JSON.stringify(entry)).not.toContain(guest!.linkSecret);
  expect(JSON.stringify(entry)).not.toContain(session!.meetingUrl);
  expect((await post("erase", { revision: body.revision, action: "delete", confirm: true })).status).toBe(
    200,
  );
  const [erased] = await db.select().from(eventParticipants);
  expect(erased).toMatchObject({ contactId: null, email: null, name: "", answers: {}, state: "cancelled" });
  expect(erased!.linkSecret).not.toEqual(guest!.linkSecret);
});
