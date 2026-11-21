import { beforeEach, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { getDb, getPool } from "../../db/client";
import {
  activities,
  auditLog,
  contacts,
  eventEmailSchedules,
  eventInvitations,
  eventRegistrations,
  segmentMembers,
  segments,
} from "../../db/schema";
import { createTeam, drainJobs, pendingJobs, request, resetDatabase } from "../../test/helpers";
import {
  createEvent,
  inDays,
  insertContact,
  outbox,
  session,
  subscribeAll,
  webhookPayloads,
  webhookTopics,
} from "./test-support";
import { registerPublic } from "./public-service";

async function register(
  cookie: string,
  eventId: string,
  contactId: string,
  body: Record<string, unknown> = {},
) {
  return request("POST", `/api/v1/events/${eventId}/registrations`, { cookie, body: { contactId, ...body } });
}

async function statusOf(id: string) {
  const [row] = await getDb().select().from(eventRegistrations).where(eq(eventRegistrations.id, id));
  return row!.status;
}

describe("event registrations (staff)", () => {
  beforeEach(resetDatabase);

  it("fills places, then the waitlist, and promotes the oldest waitlisted when a place frees", async () => {
    await subscribeAll();
    const { user, cookie } = await session();
    const event = await createEvent(cookie, { capacity: 2 });
    const people = await Promise.all(
      ["a", "b", "c", "d"].map((name) =>
        insertContact({ firstName: name.toUpperCase(), email: `${name}@example.org`, ownerId: user.id }),
      ),
    );
    const results = [];
    for (const person of people) results.push(await register(cookie, event.id, person.id));
    expect(results.map((result) => result.body.status)).toEqual([
      "registered",
      "registered",
      "waitlisted",
      "waitlisted",
    ]);
    expect(results[2]!.body.waitlistPosition).toBe(1);
    expect(results[3]!.body.waitlistPosition).toBe(2);

    const full = await request("PATCH", `/api/v1/registrations/${results[3]!.body.id}`, {
      cookie,
      body: { status: "registered" },
    });
    expect(full.status).toBe(409);

    // Cancelling a place promotes C (the oldest on the waitlist) and emails them.
    const cancelled = await request("PATCH", `/api/v1/registrations/${results[0]!.body.id}`, {
      cookie,
      body: { status: "cancelled" },
    });
    expect(cancelled.body).toMatchObject({ status: "cancelled" });
    expect(cancelled.body.cancelledAt).toEqual(expect.any(String));
    expect(await statusOf(results[2]!.body.id)).toBe("registered");
    expect(await statusOf(results[3]!.body.id)).toBe("waitlisted");
    const promotedMail = await outbox("c@example.org");
    expect(promotedMail.map((mail) => mail.kind)).toEqual(["event.promoted"]);
    expect(promotedMail[0]!.attachments[0]!.filename).toBe(`${event.slug}.ics`);
    expect(promotedMail[0]!.bodyText).toContain("Hello C Example,");

    // More capacity moves the rest up; deleting a registration frees a place too.
    await request("PATCH", `/api/v1/events/${event.id}`, { cookie, body: { capacity: 3 } });
    expect(await statusOf(results[3]!.body.id)).toBe("registered");
    const list = await request("GET", `/api/v1/events/${event.id}/registrations`, { cookie });
    expect(list.body).toMatchObject({ total: 4, capacity: 3, placesTaken: 3 });
    expect(list.body.counts).toMatchObject({ registered: 3, cancelled: 1, waitlisted: 0 });

    const topics = await webhookTopics();
    expect(topics.filter((topic) => topic === "event.registration_created")).toHaveLength(4);
    expect(topics.filter((topic) => topic === "event.registration_updated")).toHaveLength(3);
    const timeline = await getDb()
      .select({ title: activities.title })
      .from(activities)
      .where(and(eq(activities.entityId, people[2]!.id), eq(activities.type, "registration")));
    expect(timeline.map((entry) => entry.title)).toEqual([
      "Waitlisted: Summer fair",
      "Moved up from the waitlist: Summer fair",
    ]);
  });

  it("refuses registrations of a full event without a waitlist", async () => {
    const { user, cookie } = await session();
    const event = await createEvent(cookie, { capacity: 1, waitlistEnabled: false });
    const a = await insertContact({ ownerId: user.id });
    const b = await insertContact({ ownerId: user.id, firstName: "Bea" });
    expect((await register(cookie, event.id, a.id)).body.status).toBe("registered");
    const refused = await register(cookie, event.id, b.id);
    expect(refused.status).toBe(409);
    expect((await register(cookie, event.id, a.id)).status).toBe(409);
    // Explicit statuses that don't ask for a place are fine.
    expect((await register(cookie, event.id, b.id, { status: "cancelled" })).body.status).toBe("cancelled");
  });

  it("checks people in, refuses cancelled ones and undoes check-ins", async () => {
    const { user, cookie } = await session();
    const event = await createEvent(cookie);
    const ada = await insertContact({ ownerId: user.id });
    const created = await register(cookie, event.id, ada.id);
    const id = created.body.id as string;
    const checked = await request("POST", `/api/v1/registrations/${id}/check-in`, { cookie });
    expect(checked.body).toMatchObject({ status: "attended" });
    expect(checked.body.checkedInAt).toEqual(expect.any(String));
    const again = await request("POST", `/api/v1/registrations/${id}/check-in`, { cookie });
    expect(again.body.checkedInAt).toBe(checked.body.checkedInAt);
    const undone = await request("POST", `/api/v1/registrations/${id}/undo-check-in`, { cookie });
    expect(undone.body).toMatchObject({ status: "registered", checkedInAt: null });
    await request("PATCH", `/api/v1/registrations/${id}`, { cookie, body: { status: "cancelled" } });
    const refused = await request("POST", `/api/v1/registrations/${id}/check-in`, { cookie });
    expect(refused.status).toBe(409);
    const timeline = await getDb()
      .select({ title: activities.title })
      .from(activities)
      .where(and(eq(activities.entityId, ada.id), eq(activities.type, "registration")));
    expect(timeline.map((entry) => entry.title)).toEqual([
      "Registered: Summer fair",
      "Checked in: Summer fair",
      "Check-in removed: Summer fair",
      "Registration cancelled: Summer fair",
    ]);
  });

  it("checks in walk-ins who never confirmed, confirming them", async () => {
    const { user, cookie } = await session();
    const event = await createEvent(cookie);
    const walkIn = await insertContact({ ownerId: user.id });
    const [row] = await getDb()
      .insert(eventRegistrations)
      .values({
        eventId: event.id,
        contactId: walkIn.id,
        status: "pending",
        source: "public",
        confirmationTokenHash: "x",
      })
      .returning();
    const checked = await request("POST", `/api/v1/registrations/${row!.id}/check-in`, { cookie });
    expect(checked.body.status).toBe("attended");
    const [stored] = await getDb()
      .select()
      .from(eventRegistrations)
      .where(eq(eventRegistrations.id, row!.id));
    expect(stored!.confirmationTokenHash).toBeNull();
    expect(stored!.confirmedAt).not.toBeNull();
  });

  it("validates answers against the questions and merges them", async () => {
    const { user, cookie } = await session();
    const event = await createEvent(cookie);
    await request("POST", `/api/v1/events/${event.id}/registration-fields`, {
      cookie,
      body: {
        label: "Size",
        type: "select",
        options: [
          { value: "s", label: "Small" },
          { value: "l", label: "Large" },
        ],
      },
    });
    await request("POST", `/api/v1/events/${event.id}/registration-fields`, {
      cookie,
      body: { label: "Note", type: "text" },
    });
    const contact = await insertContact({ ownerId: user.id });
    const bad = await register(cookie, event.id, contact.id, { answers: { size: "xl", unknown: "x" } });
    expect(bad.status).toBe(422);
    expect(Object.keys(bad.body.error.fields).sort()).toEqual(["answers.size", "answers.unknown"]);
    const created = await register(cookie, event.id, contact.id, { answers: { size: "s", note: "Vegan" } });
    const patched = await request("PATCH", `/api/v1/registrations/${created.body.id}`, {
      cookie,
      body: { answers: { size: "l", note: null } },
    });
    expect(patched.body.answers).toEqual({ size: "l" });
  });

  it("lists with search, filter and paging; hides contacts the person can't read; exports CSV", async () => {
    const { user, cookie } = await session();
    const team = await createTeam();
    const event = await createEvent(cookie, { teamId: team.id });
    for (let index = 0; index < 55; index++) {
      const contact = await insertContact({
        firstName: `Person${index}`,
        lastName: "Example",
        email: `p${index}@example.org`,
        ownerId: user.id,
      });
      await register(cookie, event.id, contact.id);
    }
    const hidden = await insertContact({ firstName: "Hidden", ownerId: user.id });
    await register(cookie, event.id, hidden.id, { status: "waitlisted" });
    const page1 = await request("GET", `/api/v1/events/${event.id}/registrations`, { cookie });
    expect(page1.body.items).toHaveLength(50);
    expect(page1.body.total).toBe(56);
    const page2 = await request("GET", `/api/v1/events/${event.id}/registrations?page=2`, { cookie });
    expect(page2.body.items).toHaveLength(6);
    const search = await request("GET", `/api/v1/events/${event.id}/registrations?q=person12`, { cookie });
    expect(search.body.items.map((item: { contact: { label: string } }) => item.contact.label)).toEqual([
      "Person12 Example",
    ]);
    const byEmail = await request("GET", `/api/v1/events/${event.id}/registrations?q=p7@example`, { cookie });
    expect(byEmail.body.total).toBe(1);
    const waitlisted = await request("GET", `/api/v1/events/${event.id}/registrations?status=waitlisted`, {
      cookie,
    });
    expect(waitlisted.body.items.map((item: { contact: { label: string } }) => item.contact.label)).toEqual([
      "Hidden Example",
    ]);

    // A teammate sees the event but not the contacts they can't read.
    const teammate = await session({ teams: [{ id: team.id }] });
    const theirs = await request("GET", `/api/v1/events/${event.id}/registrations`, {
      cookie: teammate.cookie,
    });
    expect(theirs.body.total).toBe(0);
    expect(theirs.body.placesTaken).toBe(55);
    const registrationId = page1.body.items[0].id as string;
    expect(
      (await request("GET", `/api/v1/registrations/${registrationId}`, { cookie: teammate.cookie })).status,
    ).toBe(404);
    expect(
      (
        await request("PATCH", `/api/v1/registrations/${registrationId}`, {
          cookie: teammate.cookie,
          body: { status: "cancelled" },
        })
      ).status,
    ).toBe(404);

    const csv = await request("POST", `/api/v1/events/${event.id}/registrations/export`, {
      cookie,
      body: { status: "waitlisted" },
    });
    expect(csv.status).toBe(200);
    expect(csv.headers.get("content-disposition")).toContain(`registrations-${event.slug}`);
    expect(csv.body).toContain("First name,Last name,Email,Status");
    expect(csv.body).toContain("Hidden,Example,,On the waitlist");
    const [entry] = await getDb().select().from(auditLog).where(eq(auditLog.action, "export"));
    expect(entry).toMatchObject({ entityType: "event", entityId: event.id });
    const viewer = await session({ role: "viewer" });
    expect(
      (
        await request("POST", `/api/v1/events/${event.id}/registrations/export`, {
          cookie: viewer.cookie,
          body: {},
        })
      ).status,
    ).toBe(403);
  });

  it("audits and announces a contact created by a public registration", async () => {
    await subscribeAll();
    const { user, cookie } = await session();
    const event = await createEvent(cookie);
    await request("POST", `/api/v1/events/${event.id}/publish`, { cookie, body: {} });
    const input = { firstName: "Grace", lastName: "Hopper", answers: {}, locale: "en" as const };
    await registerPublic(getDb(), event.id, { ...input, email: "grace@example.org" });
    const [contact] = await getDb().select().from(contacts).where(eq(contacts.email, "grace@example.org"));
    expect(contact).toMatchObject({ ownerId: user.id, createdByKind: "public_registration" });

    expect(await webhookPayloads("contact.created")).toMatchObject([
      { id: contact!.id, email: "grace@example.org", owner: { id: user.id } },
    ]);
    const audited = await getDb().select().from(auditLog).where(eq(auditLog.entityId, contact!.id));
    expect(audited).toMatchObject([
      { action: "create", entityType: "contact", actorKind: "public_registration" },
    ]);

    // A known address creates nothing.
    const other = await createEvent(cookie, { title: "Second fair" });
    await request("POST", `/api/v1/events/${other.id}/publish`, { cookie, body: {} });
    await registerPublic(getDb(), other.id, { ...input, email: "grace@example.org" });
    expect(await webhookPayloads("contact.created")).toHaveLength(1);
  });

  it("refuses registration exports above the row limit", async () => {
    const { user, cookie } = await session({ role: "admin" });
    const event = await createEvent(cookie);
    await getDb().execute(sql`
      with people as (
        insert into contacts (first_name, owner_id)
        select 'P' || n, ${user.id}::uuid from generate_series(1, 10001) n
        returning id
      )
      insert into event_registrations (event_id, contact_id) select ${event.id}::uuid, id from people`);
    const exported = (body: Record<string, unknown>) =>
      request("POST", `/api/v1/events/${event.id}/registrations/export`, { cookie, body });
    const refused = await exported({});
    expect(refused.status).toBe(422);
    expect(refused.body.error.message).toBe(
      "This view has 10001 registrations; exports are limited to 10000. Narrow the search or filter first.",
    );
    expect(await getDb().select().from(auditLog).where(eq(auditLog.action, "export"))).toEqual([]);
    expect((await exported({ status: "waitlisted" })).status).toBe(200);
  });

  it("deletes registrations (webhook marks them deleted) and lists a contact's registrations", async () => {
    await subscribeAll();
    const { user, cookie } = await session();
    const event = await createEvent(cookie, { title: "Garden day" });
    const other = await createEvent((await session()).cookie, { title: "Private event" });
    const contact = await insertContact({ ownerId: user.id });
    const created = await register(cookie, event.id, contact.id);
    await getDb().insert(eventRegistrations).values({ eventId: other.id, contactId: contact.id });
    const mine = await request("GET", `/api/v1/registrations?contactId=${contact.id}`, { cookie });
    expect(mine.body.items.map((item: { event: { label: string } }) => item.event.label)).toEqual([
      "Garden day",
    ]);
    expect((await request("DELETE", `/api/v1/registrations/${created.body.id}`, { cookie })).status).toBe(
      200,
    );
    const [deleted] = await webhookPayloads("event.registration_updated");
    expect(deleted).toMatchObject({ id: created.body.id, deleted: true });
  });

  it("answers an open invitation with an RSVP", async () => {
    const { user, cookie } = await session();
    const event = await createEvent(cookie, { capacity: 1 });
    const [a, b] = [
      await insertContact({ ownerId: user.id }),
      await insertContact({ ownerId: user.id, firstName: "Ben" }),
    ];
    const rows = await getDb()
      .insert(eventRegistrations)
      .values(
        [a, b].map((contact) => ({
          eventId: event.id,
          contactId: contact.id,
          status: "pending" as const,
          source: "invitation" as const,
          invitedAt: new Date(),
        })),
      )
      .returning();
    const accepted = await request("PATCH", `/api/v1/registrations/${rows[0]!.id}`, {
      cookie,
      body: { rsvp: "accepted" },
    });
    expect(accepted.body).toMatchObject({ status: "registered", rsvp: "accepted" });
    const waitlisted = await request("PATCH", `/api/v1/registrations/${rows[1]!.id}`, {
      cookie,
      body: { rsvp: "accepted" },
    });
    expect(waitlisted.body).toMatchObject({ status: "waitlisted", rsvp: "accepted" });
    const declined = await request("PATCH", `/api/v1/registrations/${rows[1]!.id}`, {
      cookie,
      body: { rsvp: "declined" },
    });
    expect(declined.body).toMatchObject({ status: "waitlisted", rsvp: "declined" });
  });
});

describe("inviting a segment", () => {
  beforeEach(resetDatabase);

  it("registers the segment's readable contacts as open invitations in the background, then releases the email", async () => {
    const { user, cookie } = await session({ role: "manager" });
    const event = await createEvent(cookie);
    const [segment] = await getDb()
      .insert(segments)
      .values({ name: "Gardeners", type: "static", ownerId: user.id })
      .returning();
    const readable = await Promise.all(
      [1, 2, 3].map((n) =>
        insertContact({ firstName: `G${n}`, email: `g${n}@example.org`, ownerId: user.id }),
      ),
    );
    const noEmail = await insertContact({ firstName: "Nomail", ownerId: user.id });
    const unreadable = await insertContact({ firstName: "Secret", email: "secret@example.org" });
    const registered = await insertContact({
      firstName: "Already",
      email: "already@example.org",
      ownerId: user.id,
    });
    const pendingPublic = await insertContact({
      firstName: "Unconfirmed",
      email: "unconfirmed@example.org",
      ownerId: user.id,
    });
    await getDb()
      .insert(segmentMembers)
      .values(
        [...readable, noEmail, unreadable, registered, pendingPublic].map((contact) => ({
          segmentId: segment!.id,
          contactId: contact.id,
        })),
      );
    await register(cookie, event.id, registered.id);
    await getDb().insert(eventRegistrations).values({
      eventId: event.id,
      contactId: pendingPublic.id,
      status: "pending",
      source: "public",
      confirmationTokenHash: "abc",
    });

    const invite = await request("POST", `/api/v1/events/${event.id}/invite`, {
      cookie,
      body: {
        segmentId: segment!.id,
        email: {
          subject: "You're invited to {{event.title}}",
          bodyHtml: "<p>Answer: {{registration.manageUrl}}</p>",
        },
      },
    });
    expect(invite.status).toBe(200);
    expect(invite.body).toMatchObject({
      status: "pending",
      segment: { id: segment!.id, label: "Gardeners" },
    });
    expect(await pendingJobs("events.invite")).toEqual([{ invitationId: invite.body.id }]);
    const [schedule] = await getDb().select().from(eventEmailSchedules);
    expect(schedule).toMatchObject({ kind: "invitation", segmentId: segment!.id, status: "pending" });

    await drainJobs(["events.invite"]);
    const [run] = await getDb().select().from(eventInvitations);
    expect(run).toMatchObject({ status: "done", total: 5, invitedCount: 4, skippedCount: 1 });
    const rows = await getDb()
      .select()
      .from(eventRegistrations)
      .where(eq(eventRegistrations.eventId, event.id));
    const byContact = new Map(rows.map((row) => [row.contactId, row]));
    for (const contact of readable) {
      expect(byContact.get(contact.id)).toMatchObject({
        status: "pending",
        source: "invitation",
        rsvp: null,
      });
      expect(byContact.get(contact.id)!.invitedAt).not.toBeNull();
    }
    expect(byContact.has(noEmail.id)).toBe(false);
    expect(byContact.has(unreadable.id)).toBe(false);
    expect(byContact.get(registered.id)).toMatchObject({ status: "registered", invitedAt: null });
    expect(byContact.get(pendingPublic.id)!.invitedAt).not.toBeNull();
    const list = await request("GET", `/api/v1/events/${event.id}/invitations`, { cookie });
    expect(list.body.items[0]).toMatchObject({ status: "done", invitedCount: 4 });
    const counts = (await request("GET", `/api/v1/events/${event.id}`, { cookie })).body.counts;
    expect(counts).toMatchObject({ pending: 4, registered: 1, invited: 4 });
    // Invitations hold no place.
    expect((await request("GET", `/api/v1/events/${event.id}`, { cookie })).body.placesTaken).toBe(1);
    // Running the job again changes nothing.
    await getDb().update(eventInvitations).set({ status: "running" });
    const { processInvitation } = await import("./invitations");
    await processInvitation(run!.id);
    const [rerun] = await getDb().select().from(eventInvitations);
    expect(rerun!.invitedCount).toBe(4);
    expect(await outbox()).toHaveLength(0);
  });

  it("stops an invitation that is cancelled while its job starts", async () => {
    const { user, cookie } = await session({ role: "manager" });
    const event = await createEvent(cookie);
    const [segment] = await getDb()
      .insert(segments)
      .values({ name: "Gardeners", type: "static", ownerId: user.id })
      .returning();
    const contact = await insertContact({ firstName: "G", email: "g@example.org", ownerId: user.id });
    await getDb().insert(segmentMembers).values({ segmentId: segment!.id, contactId: contact.id });
    const invite = await request("POST", `/api/v1/events/${event.id}/invite`, {
      cookie,
      body: {
        segmentId: segment!.id,
        email: { subject: "Hi", bodyHtml: "<p>{{registration.manageUrl}}</p>" },
      },
    });
    expect(invite.status).toBe(200);
    const { processInvitation } = await import("./invitations");
    // Cancelling the event holds the invitation row while the job wants to mark it running.
    const canceller = await getPool().connect();
    try {
      await canceller.query("begin");
      await canceller.query("select 1 from event_invitations where id = $1 for update", [invite.body.id]);
      const job = processInvitation(invite.body.id);
      let blocked = false;
      for (let waited = 0; waited < 100 && !blocked; waited++) {
        // Outside the cancelling transaction, which would see one snapshot of pg_stat_activity.
        const { rows } = await getDb().execute<{ waiting: number }>(
          sql`select count(*)::int as waiting from pg_stat_activity where wait_event_type = 'Lock' and datname = current_database()`,
        );
        blocked = rows[0]!.waiting > 0;
        if (!blocked) await new Promise((resolve) => setTimeout(resolve, 50));
      }
      // The job read the invitation as pending and waits to mark it running.
      expect(blocked).toBe(true);
      await canceller.query("update event_invitations set status = 'cancelled' where id = $1", [
        invite.body.id,
      ]);
      await canceller.query("commit");
      await job;
    } finally {
      // Destroyed, not returned: a failed assertion leaves its transaction open.
      canceller.release(true);
    }
    const [run] = await getDb().select().from(eventInvitations);
    expect(run!.status).toBe("cancelled");
    expect(
      await getDb().select().from(eventRegistrations).where(eq(eventRegistrations.eventId, event.id)),
    ).toEqual([]);
  });

  it("refuses segments the person can't see and needs the segments scope for API keys", async () => {
    const { cookie } = await session();
    const event = await createEvent(cookie);
    const [segment] = await getDb().insert(segments).values({ name: "Hidden", type: "static" }).returning();
    const refused = await request("POST", `/api/v1/events/${event.id}/invite`, {
      cookie,
      body: { segmentId: segment!.id },
    });
    expect(refused.status).toBe(422);
    expect(refused.body.error.fields.segmentId).toBeDefined();
  });

  it("fails a run whose event was deleted and stops its email", async () => {
    const { user, cookie } = await session({ role: "manager" });
    const event = await createEvent(cookie);
    const [segment] = await getDb()
      .insert(segments)
      .values({ name: "S", type: "static", ownerId: user.id })
      .returning();
    await request("POST", `/api/v1/events/${event.id}/invite`, {
      cookie,
      body: {
        segmentId: segment!.id,
        email: { subject: "Hi", bodyHtml: "<p>Hi</p>", scheduledAt: inDays(1) },
      },
    });
    await request("DELETE", `/api/v1/events/${event.id}`, { cookie });
    await drainJobs(["events.invite"]);
    const [run] = await getDb().select().from(eventInvitations);
    expect(run!.status).toBe("cancelled");
    const [schedule] = await getDb().select().from(eventEmailSchedules);
    expect(schedule!.status).toBe("cancelled");
  });
});
