import { beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import pg from "pg";
import { getDb } from "../../db/client";
import {
  emailTemplates,
  eventEmailSchedules,
  eventInvitations,
  eventRegistrations,
  mailings,
  objectGrants,
  segments,
  users,
} from "../../db/schema";
import { knownMergeFields } from "../../email/merge";
import { createApiKey, request, resetDatabase, runTask } from "../../test/helpers";
import type { StartMailingInput } from "../mailings/start";
import { createEvent, inDays, insertContact, session } from "./test-support";

const started = vi.hoisted(
  () =>
    [] as {
      input: StartMailingInput;
      principalId: string | null;
      merge: Map<string, Record<string, string>>;
    }[],
);

vi.mock("../mailings/start", () => ({
  startMailing: vi.fn(async (db, ctx, input: StartMailingInput) => {
    const { mailings: table } = await import("../../db/schema");
    const ids = input.audience.kind === "event" ? await contactsOfEvent(db, input.audience.eventId) : [];
    const merge = input.recipientMergeData ? await input.recipientMergeData(db, ids) : new Map();
    started.push({ input, principalId: ctx.principal.id, merge });
    if (input.subject.includes("explode")) throw new Error("smtp down");
    const [row] = await db
      .insert(table)
      .values({ name: input.name, subject: input.subject, bodyHtml: input.bodyHtml, eventId: input.eventId })
      .returning();
    return { mailingId: row.id, recipientCount: ids.length };
  }),
}));

async function contactsOfEvent(db: ReturnType<typeof getDb>, eventId: string) {
  const { eventRegistrations: table } = await import("../../db/schema");
  const { eq: equals } = await import("drizzle-orm");
  const rows = await db.select({ id: table.contactId }).from(table).where(equals(table.eventId, eventId));
  return rows.map((row) => row.id);
}

const due = () => runTask("events.process-email-schedules", {});

describe("event email schedules", () => {
  beforeEach(async () => {
    await resetDatabase();
    started.length = 0;
  });

  it("registers the event merge fields for composers and previews", () => {
    const keys = knownMergeFields().map((field) => field.key);
    expect(keys).toEqual(expect.arrayContaining(["event.title", "event.date", "registration.manageUrl"]));
  });

  it("validates audience, merge fields and template access", async () => {
    const { cookie } = await session();
    const event = await createEvent(cookie);
    const base = { kind: "reminder", subject: "Soon", bodyHtml: "<p>See you</p>", scheduledAt: inDays(1) };
    const none = await request("POST", `/api/v1/events/${event.id}/emails`, { cookie, body: base });
    expect(none.status).toBe(422);
    const pending = await request("POST", `/api/v1/events/${event.id}/emails`, {
      cookie,
      body: { ...base, statuses: ["pending"] },
    });
    expect(pending.status).toBe(422);
    const typo = await request("POST", `/api/v1/events/${event.id}/emails`, {
      cookie,
      body: { ...base, statuses: ["registered"], bodyHtml: "<p>{{event.titel}}</p>" },
    });
    expect(typo.status).toBe(422);
    expect(typo.body.error.message).toContain("{{event.titel}}");
    const [template] = await getDb()
      .insert(emailTemplates)
      .values({ name: "Private", subject: "x", bodyHtml: "x" })
      .returning();
    const hidden = await request("POST", `/api/v1/events/${event.id}/emails`, {
      cookie,
      body: { ...base, statuses: ["registered"], templateId: template!.id },
    });
    expect(hidden.body.error.fields.templateId).toBeDefined();
    const [segment] = await getDb().insert(segments).values({ name: "Hidden", type: "static" }).returning();
    const both = await request("POST", `/api/v1/events/${event.id}/emails`, {
      cookie,
      body: { ...base, statuses: ["registered"], segmentId: segment!.id },
    });
    expect(both.status).toBe(422);
    const created = await request("POST", `/api/v1/events/${event.id}/emails`, {
      cookie,
      body: {
        ...base,
        statuses: ["registered", "waitlisted"],
        bodyHtml: "<p>Hi {{contact.firstName}}</p><script>x</script>",
      },
    });
    expect(created.status).toBe(200);
    expect(created.body).toMatchObject({
      status: "pending",
      statuses: ["registered", "waitlisted"],
      bodyHtml: "<p>Hi {{contact.firstName}}</p>",
    });
    const list = await request("GET", `/api/v1/events/${event.id}/emails`, { cookie });
    expect(list.body.items).toHaveLength(1);
  });

  it("prepares due schedules as mailings with event and registration merge data", async () => {
    const { user, cookie } = await session({ name: "Sam Sender" });
    const event = await createEvent(cookie, {
      title: "Garden day",
      startAt: "2030-06-12T12:00:00.000Z",
      timeZone: "Europe/Vienna",
      locale: "de",
      locationName: "Hall",
    });
    const ada = await insertContact({ email: "ada@example.org", ownerId: user.id });
    const registration = await request("POST", `/api/v1/events/${event.id}/registrations`, {
      cookie,
      body: { contactId: ada.id },
    });
    const later = await request("POST", `/api/v1/events/${event.id}/emails`, {
      cookie,
      body: {
        kind: "reminder",
        statuses: ["registered"],
        subject: "Later",
        bodyHtml: "<p>x</p>",
        scheduledAt: inDays(2),
      },
    });
    const now = await request("POST", `/api/v1/events/${event.id}/emails`, {
      cookie,
      body: {
        kind: "reminder",
        statuses: ["registered"],
        subject: "See you at {{event.title}}",
        bodyHtml: "<p>{{event.date}} {{registration.manageUrl}}</p>",
        scheduledAt: new Date(Date.now() - 1000).toISOString(),
      },
    });
    await due();
    const [prepared] = await getDb()
      .select()
      .from(eventEmailSchedules)
      .where(eq(eventEmailSchedules.id, now.body.id));
    expect(prepared).toMatchObject({ status: "prepared", lastError: null });
    expect(prepared!.mailingId).toEqual(expect.any(String));
    const [still] = await getDb()
      .select()
      .from(eventEmailSchedules)
      .where(eq(eventEmailSchedules.id, later.body.id));
    expect(still!.status).toBe("pending");
    expect(started).toHaveLength(1);
    const call = started[0]!;
    expect(call.principalId).toBe(user.id);
    expect(call.input).toMatchObject({
      name: "Garden day: Reminder",
      audience: { kind: "event", eventId: event.id, statuses: ["registered"] },
      eventId: event.id,
      ownerId: user.id,
    });
    const merge = call.merge.get(ada.id)!;
    expect(merge["event.title"]).toBe("Garden day");
    expect(merge["event.date"]).toBe("Mittwoch, 12. Juni 2030");
    expect(merge["event.startTime"]).toBe("14:00");
    expect(merge["event.location"]).toBe("Hall");
    expect(merge["registration.status"]).toBe("Angemeldet");
    expect(merge["registration.manageUrl"]).toMatch(
      /^http:\/\/localhost:3000\/public\/events\/manage\?token=.+&lang=de$/,
    );
    expect(registration.body.status).toBe("registered");

    // Prepared schedules can't be cancelled or edited; the list links the mailing.
    const cancel = await request("POST", `/api/v1/event-emails/${now.body.id}/cancel`, { cookie });
    expect(cancel.status).toBe(409);
    const list = await request("GET", `/api/v1/events/${event.id}/emails`, { cookie });
    expect(list.body.items.find((item: { id: string }) => item.id === now.body.id).mailingId).toBe(
      prepared!.mailingId,
    );
    // Running again prepares nothing twice.
    await due();
    expect(started).toHaveLength(1);
    expect(await getDb().select().from(mailings)).toHaveLength(1);
  });

  it("fails with a reason when the creator was deactivated or the mailing can't start", async () => {
    const { user, cookie } = await session();
    const event = await createEvent(cookie);
    const past = new Date(Date.now() - 1000).toISOString();
    const deactivated = await request("POST", `/api/v1/events/${event.id}/emails`, {
      cookie,
      body: {
        kind: "followup",
        statuses: ["attended"],
        subject: "Thanks",
        bodyHtml: "<p>x</p>",
        scheduledAt: past,
      },
    });
    await due();
    expect(started).toHaveLength(1);
    const broken = await request("POST", `/api/v1/events/${event.id}/emails`, {
      cookie,
      body: {
        kind: "followup",
        statuses: ["attended"],
        subject: "explode",
        bodyHtml: "<p>x</p>",
        scheduledAt: past,
      },
    });
    await getDb().update(users).set({ isActive: false }).where(eq(users.id, user.id));
    await getDb()
      .update(eventEmailSchedules)
      .set({ status: "pending", mailingId: null })
      .where(eq(eventEmailSchedules.id, deactivated.body.id));
    await due();
    const rows = await getDb().select().from(eventEmailSchedules);
    const byId = new Map(rows.map((row) => [row.id, row]));
    expect(byId.get(deactivated.body.id)).toMatchObject({
      status: "failed",
      lastError: "The person who set this up was deactivated or removed",
    });
    expect(byId.get(broken.body.id)!.status).toBe("failed");

    await getDb().update(users).set({ isActive: true }).where(eq(users.id, user.id));
    const errored = await request("POST", `/api/v1/events/${event.id}/emails`, {
      cookie,
      body: {
        kind: "followup",
        statuses: ["attended"],
        subject: "explode now",
        bodyHtml: "<p>x</p>",
        scheduledAt: past,
      },
    });
    await due();
    const [failed] = await getDb()
      .select()
      .from(eventEmailSchedules)
      .where(eq(eventEmailSchedules.id, errored.body.id));
    expect(failed).toMatchObject({
      status: "failed",
      lastError: "Preparing the mailing failed. Edit the email to try again.",
    });
    // Editing a failed schedule schedules it again.
    const retried = await request("PATCH", `/api/v1/event-emails/${errored.body.id}`, {
      cookie,
      body: { subject: "Fine now" },
    });
    expect(retried.body).toMatchObject({ status: "pending", lastError: null, subject: "Fine now" });
  });

  it("cancels and deletes pending schedules; waits for invitation runs", async () => {
    const { user, cookie } = await session({ role: "manager" });
    const event = await createEvent(cookie);
    const created = await request("POST", `/api/v1/events/${event.id}/emails`, {
      cookie,
      body: {
        kind: "reminder",
        statuses: ["registered"],
        subject: "Soon",
        bodyHtml: "<p>x</p>",
        scheduledAt: inDays(1),
      },
    });
    const cancelled = await request("POST", `/api/v1/event-emails/${created.body.id}/cancel`, { cookie });
    expect(cancelled.body.status).toBe("cancelled");
    expect(
      (await request("PATCH", `/api/v1/event-emails/${created.body.id}`, { cookie, body: { subject: "x" } }))
        .status,
    ).toBe(409);
    expect((await request("DELETE", `/api/v1/event-emails/${created.body.id}`, { cookie })).status).toBe(200);

    const [segment] = await getDb()
      .insert(segments)
      .values({ name: "S", type: "static", ownerId: user.id })
      .returning();
    const invite = await request("POST", `/api/v1/events/${event.id}/invite`, {
      cookie,
      body: {
        segmentId: segment!.id,
        email: { subject: "Come", bodyHtml: "<p>{{registration.manageUrl}}</p>" },
      },
    });
    await due();
    expect(started).toHaveLength(0);
    await getDb()
      .update(eventInvitations)
      .set({ status: "done" })
      .where(eq(eventInvitations.id, invite.body.id));
    await due();
    expect(started).toHaveLength(1);
    expect(started[0]!.input.audience).toEqual({ kind: "segment", segmentId: segment!.id });
  });

  it("answers writes without running queries in parallel on the transaction's connection", async () => {
    const { user, cookie } = await session({ role: "manager" });
    const event = await createEvent(cookie);
    const [segment] = await getDb()
      .insert(segments)
      .values({ name: "Neighbours", type: "static", ownerId: user.id })
      .returning();
    // pg queues a query sent while its connection is busy (and pg 9 refuses it).
    const query = pg.Client.prototype.query;
    let overlapping = 0;
    const spy = vi.spyOn(pg.Client.prototype, "query").mockImplementation(function (
      this: pg.Client & { _queryQueue: unknown[] },
      ...args: unknown[]
    ) {
      if (this._queryQueue.length > 0) overlapping += 1;
      return (query as (...rest: unknown[]) => unknown).apply(this, args);
    } as typeof query);
    try {
      const created = await request("POST", `/api/v1/events/${event.id}/emails`, {
        cookie,
        body: {
          kind: "followup",
          segmentId: segment!.id,
          subject: "Thanks",
          bodyHtml: "<p>x</p>",
          scheduledAt: inDays(1),
        },
      });
      expect(created.status).toBe(200);
      expect(created.body.segment).toEqual({ id: segment!.id, label: "Neighbours" });
      const cancelled = await request("POST", `/api/v1/event-emails/${created.body.id}/cancel`, { cookie });
      expect(cancelled.body.status).toBe("cancelled");
    } finally {
      spy.mockRestore();
    }
    expect(overlapping).toBe(0);
  });

  it("runs API key schedules with the key's access and refuses viewers", async () => {
    const { cookie } = await session();
    const event = await createEvent(cookie);
    const viewer = await session({ role: "viewer" });
    const refused = await request("POST", `/api/v1/events/${event.id}/emails`, {
      cookie: viewer.cookie,
      body: {
        kind: "reminder",
        statuses: ["registered"],
        subject: "x",
        bodyHtml: "<p>x</p>",
        scheduledAt: inDays(1),
      },
    });
    expect(refused.status).toBe(403);
    const key = await createApiKey({ role: "admin", scopes: ["events:read", "events:write"] });
    const created = await request("POST", `/api/v1/events/${event.id}/emails`, {
      token: key.token,
      body: {
        kind: "reminder",
        statuses: ["registered"],
        subject: "x",
        bodyHtml: "<p>x</p>",
        scheduledAt: new Date(Date.now() - 1000).toISOString(),
      },
    });
    expect(created.status).toBe(200);
    await due();
    expect(started[0]!.principalId).toBe(key.principal.id);
    expect(await getDb().select().from(eventRegistrations)).toHaveLength(0);
  });

  it("emails a segment only with the permission to send mailings (managers)", async () => {
    const member = await session();
    const manager = await session({ role: "manager" });
    const event = await createEvent(manager.cookie);
    // The member may change the event.
    await getDb().insert(objectGrants).values({
      entityType: "event",
      entityId: event.id,
      principalType: "user",
      principalId: member.user.id,
      level: "write",
    });
    const [segment] = await getDb().insert(segments).values({ name: "Everyone", type: "static" }).returning();
    for (const user of [member.user, manager.user]) {
      await getDb().insert(objectGrants).values({
        entityType: "segment",
        entityId: segment!.id,
        principalType: "user",
        principalId: user.id,
        level: "read",
      });
    }
    const email = { kind: "invitation", subject: "Come", bodyHtml: "<p>Hi</p>", scheduledAt: inDays(1) };
    const toSegment = { ...email, segmentId: segment!.id };

    // A member with write access to the event can email its registrations, not a segment.
    const refused = await request("POST", `/api/v1/events/${event.id}/emails`, {
      cookie: member.cookie,
      body: toSegment,
    });
    expect(refused.status).toBe(403);
    const toRegistrations = await request("POST", `/api/v1/events/${event.id}/emails`, {
      cookie: member.cookie,
      body: { ...email, statuses: ["registered"] },
    });
    expect(toRegistrations.status).toBe(200);
    const switched = await request("PATCH", `/api/v1/event-emails/${toRegistrations.body.id}`, {
      cookie: member.cookie,
      body: { segmentId: segment!.id },
    });
    expect(switched.status).toBe(403);
    const invitedWithEmail = await request("POST", `/api/v1/events/${event.id}/invite`, {
      cookie: member.cookie,
      body: { segmentId: segment!.id, email: { subject: "Come", bodyHtml: "<p>Hi</p>" } },
    });
    expect(invitedWithEmail.status).toBe(403);
    const invited = await request("POST", `/api/v1/events/${event.id}/invite`, {
      cookie: member.cookie,
      body: { segmentId: segment!.id },
    });
    expect(invited.status).toBe(200);

    // A manager can; a member can't take the manager's email over by editing it.
    const scheduled = await request("POST", `/api/v1/events/${event.id}/emails`, {
      cookie: manager.cookie,
      body: toSegment,
    });
    expect(scheduled.status).toBe(200);
    const takeover = await request("PATCH", `/api/v1/event-emails/${scheduled.body.id}`, {
      cookie: member.cookie,
      body: { subject: "Mine now" },
    });
    expect(takeover.status).toBe(403);
    const cancelled = await request("POST", `/api/v1/event-emails/${toRegistrations.body.id}/cancel`, {
      cookie: member.cookie,
    });
    expect(cancelled.status).toBe(200);

    // A manager who is no longer one when the email is due: it fails with the reason.
    await getDb()
      .update(eventEmailSchedules)
      .set({ scheduledAt: new Date(Date.now() - 1000) })
      .where(eq(eventEmailSchedules.id, scheduled.body.id));
    await getDb().update(users).set({ role: "member" }).where(eq(users.id, manager.user.id));
    await due();
    expect(started).toHaveLength(0);
    const [failed] = await getDb()
      .select()
      .from(eventEmailSchedules)
      .where(eq(eventEmailSchedules.id, scheduled.body.id));
    expect(failed).toMatchObject({
      status: "failed",
      lastError: "The person who scheduled this email may no longer send mailings to a segment",
    });

    // API keys: the manager role and the scopes of sending a mailing.
    const keyScopes = ["events:read", "events:write", "segments:read"] as const;
    const asKey = async (role: "member" | "manager", scopes: string[]) => {
      const key = await createApiKey({ role, scopes: scopes as never });
      await getDb()
        .insert(objectGrants)
        .values([
          {
            entityType: "event",
            entityId: event.id,
            principalType: "api_key",
            principalId: key.principal.id,
            level: "write",
          },
          {
            entityType: "segment",
            entityId: segment!.id,
            principalType: "api_key",
            principalId: key.principal.id,
            level: "read",
          },
        ]);
      return request("POST", `/api/v1/events/${event.id}/emails`, { token: key.token, body: toSegment });
    };
    const memberKey = await asKey("member", [...keyScopes, "mailings:write", "contacts:read"]);
    expect(memberKey.status).toBe(403);
    const noMailings = await asKey("manager", [...keyScopes, "contacts:read"]);
    expect(noMailings.status).toBe(403);
    expect(noMailings.body.error.message).toContain("mailings:write");
    const managerKey = await asKey("manager", [...keyScopes, "mailings:write", "contacts:read"]);
    expect(managerKey.status).toBe(200);
  });
});
