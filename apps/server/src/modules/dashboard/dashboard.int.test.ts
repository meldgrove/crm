import { beforeEach, describe, expect, it } from "vitest";
import { getDb } from "../../db/client";
import {
  activities,
  contacts,
  deals,
  eventRegistrations,
  events,
  meetingParticipants,
  meetings,
  organizations,
  pipelineStages,
  pipelines,
} from "../../db/schema";
import { createApiKey, createTeam, createUser, request, resetDatabase, signIn } from "../../test/helpers";

const PASSWORD = "long-enough-password";
const DAY = 24 * 60 * 60 * 1000;

async function session(options: Parameters<typeof createUser>[0] = {}) {
  const user = await createUser({ ...options, password: PASSWORD });
  return { user, cookie: await signIn(user.email, PASSWORD) };
}

const later = (days: number) => new Date(Date.now() + days * DAY);

describe("dashboard API", () => {
  beforeEach(resetDatabase);

  it("is empty for a new organization", async () => {
    const { cookie } = await session({ role: "admin" });
    const response = await request("GET", "/api/v1/dashboard", { cookie });
    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      counts: { contacts: 0, organizations: 0, openDeals: 0 },
      myDeals: { count: 0, totals: [], next: [] },
      pipeline: null,
      upcomingMeetings: [],
      upcomingEvents: [],
      recentActivity: [],
      myRecords: [],
    });
  });

  it("shows only what the person can read", async () => {
    const db = getDb();
    const team = await createTeam("Field Team");
    const { user: ada, cookie } = await session({
      name: "Ada",
      email: "ada@example.org",
      teams: [{ id: team.id }],
    });
    const bob = await createUser({ name: "Bob" });
    const admin = await session({ role: "admin" });

    const [adaContact, , , bobContact] = await db
      .insert(contacts)
      .values([
        { firstName: "Ada", lastName: "Self", email: "ada@example.org", ownerId: bob.id, teamId: team.id },
        { lastName: "Mine", ownerId: ada.id, updatedAt: new Date(Date.now() - DAY) },
        { lastName: "Team", ownerId: bob.id, teamId: team.id },
        { lastName: "Hidden", ownerId: bob.id },
        { lastName: "Deleted", ownerId: ada.id, deletedAt: new Date() },
      ])
      .returning();
    const [, bobOrg] = await db
      .insert(organizations)
      .values([
        { name: "Ada Org", ownerId: ada.id },
        { name: "Bob Org", ownerId: bob.id },
      ])
      .returning();

    await db.insert(pipelines).values({ name: "Old", displayOrder: 0, isActive: false });
    const [pipeline] = await db.insert(pipelines).values({ name: "Grants", displayOrder: 1 }).returning();
    const [open, won] = await db
      .insert(pipelineStages)
      .values([
        { pipelineId: pipeline!.id, name: "Applied", displayOrder: 0, kind: "open", probability: 20 },
        { pipelineId: pipeline!.id, name: "Won", displayOrder: 1, kind: "won" },
      ])
      .returning();
    const deal = (values: Partial<typeof deals.$inferInsert>) => ({
      pipelineId: pipeline!.id,
      stageId: open!.id,
      currency: "EUR",
      title: "Deal",
      ...values,
    });
    await db.insert(deals).values([
      deal({
        title: "Big grant",
        ownerId: ada.id,
        amount: "1000",
        probability: 50,
        expectedCloseDate: "2026-12-01",
        organizationId: bobOrg!.id,
      }),
      deal({ title: "Small gift", ownerId: ada.id, amount: "200", currency: "USD" }),
      deal({ title: "Done", ownerId: ada.id, stageId: won!.id }),
      deal({ title: "Bob's deal", ownerId: bob.id, amount: "500" }),
      deal({ title: "Deleted deal", ownerId: ada.id, amount: "999", deletedAt: new Date() }),
    ]);

    const [own, , participating, hidden] = await db
      .insert(meetings)
      .values([
        { title: "Own meeting", ownerId: ada.id, startAt: later(2) },
        { title: "Past meeting", ownerId: ada.id, startAt: later(-2) },
        { title: "Team meeting", ownerId: bob.id, teamId: team.id, startAt: later(1) },
        { title: "Private meeting", ownerId: bob.id, startAt: later(1) },
        { title: "Cancelled", ownerId: ada.id, startAt: later(3), status: "cancelled" },
        { title: "Not mine", ownerId: bob.id, teamId: team.id, startAt: later(4) },
      ])
      .returning();
    await db.insert(meetingParticipants).values([
      { meetingId: participating!.id, contactId: adaContact!.id },
      { meetingId: hidden!.id, contactId: adaContact!.id },
    ]);

    const [fair] = await db
      .insert(events)
      .values([
        {
          title: "Spring fair",
          slug: "fair",
          status: "published",
          startAt: later(10),
          timeZone: "UTC",
          ownerId: ada.id,
          capacity: 50,
        },
        {
          title: "Draft",
          slug: "draft",
          status: "draft",
          startAt: later(5),
          timeZone: "UTC",
          ownerId: ada.id,
        },
        {
          title: "Bob's event",
          slug: "bob",
          status: "published",
          startAt: later(5),
          timeZone: "UTC",
          ownerId: bob.id,
        },
        {
          title: "Over",
          slug: "over",
          status: "published",
          startAt: later(-5),
          timeZone: "UTC",
          ownerId: ada.id,
        },
      ])
      .returning();
    const registrants = await db
      .insert(contacts)
      .values([{ lastName: "R1" }, { lastName: "R2" }, { lastName: "R3" }])
      .returning();
    await db.insert(eventRegistrations).values([
      { eventId: fair!.id, contactId: registrants[0]!.id, status: "registered" },
      { eventId: fair!.id, contactId: registrants[1]!.id, status: "attended" },
      { eventId: fair!.id, contactId: registrants[2]!.id, status: "waitlisted" },
    ]);

    const actor = { actorKind: "user", actorId: bob.id, actorLabel: "Bob" };
    await db.insert(activities).values([
      { entityType: "contact", entityId: adaContact!.id, type: "note", title: "Visible note", ...actor },
      { entityType: "contact", entityId: bobContact!.id, type: "note", title: "Hidden note", ...actor },
      {
        entityType: "contact",
        entityId: adaContact!.id,
        type: "meeting",
        title: "Hidden meeting copy",
        relatedType: "meeting",
        relatedId: hidden!.id,
        ...actor,
      },
      {
        entityType: "contact",
        entityId: adaContact!.id,
        type: "note",
        title: "Deleted",
        deletedAt: new Date(),
        ...actor,
      },
    ]);

    const response = await request("GET", "/api/v1/dashboard", { cookie });
    expect(response.status).toBe(200);
    const body = response.body;
    // Ada reads her own contact, the team contacts and not Bob's private one.
    expect(body.counts).toEqual({ contacts: 3, organizations: 1, openDeals: 2 });
    expect(body.myDeals).toEqual({
      count: 2,
      totals: [
        { currency: "EUR", total: 1000, weighted: 500 },
        { currency: "USD", total: 200, weighted: 0 },
      ],
      next: [
        {
          id: expect.any(String),
          title: "Big grant",
          amount: 1000,
          currency: "EUR",
          probability: 50,
          expectedCloseDate: "2026-12-01",
          stage: { id: open!.id, name: "Applied" },
          // Bob's organization is not readable for Ada.
          organization: null,
        },
        expect.objectContaining({ title: "Small gift", expectedCloseDate: null, organization: null }),
      ],
    });
    expect(body.pipeline).toEqual({
      id: pipeline!.id,
      name: "Grants",
      stages: [
        {
          id: open!.id,
          name: "Applied",
          kind: "open",
          color: "gray",
          count: 2,
          totals: [
            { currency: "EUR", total: 1000 },
            { currency: "USD", total: 200 },
          ],
        },
        expect.objectContaining({ id: won!.id, kind: "won", count: 1 }),
      ],
    });
    expect(body.upcomingMeetings).toEqual([
      expect.objectContaining({ id: participating!.id, title: "Team meeting", isOwner: false }),
      expect.objectContaining({ id: own!.id, title: "Own meeting", isOwner: true, endAt: null }),
    ]);
    expect(body.upcomingEvents).toEqual([
      {
        id: fair!.id,
        title: "Spring fair",
        startAt: expect.any(String),
        timeZone: "UTC",
        capacity: 50,
        registered: 2,
        waitlisted: 1,
      },
    ]);
    expect(body.recentActivity).toEqual([
      expect.objectContaining({
        title: "Visible note",
        actor: { kind: "user", id: bob.id, label: "Bob" },
        record: { type: "contact", id: adaContact!.id, label: "Ada Self" },
      }),
    ]);
    const records = body.myRecords as { type: string; label: string; updatedAt: string }[];
    // Ada's records, last changed first, at most eight; never deleted ones or someone else's.
    expect(records).toHaveLength(8);
    const adas = new Set([
      "contact:Mine",
      "organization:Ada Org",
      "deal:Big grant",
      "deal:Small gift",
      "deal:Done",
      "meeting:Own meeting",
      "meeting:Past meeting",
      "meeting:Cancelled",
      "event:Spring fair",
      "event:Draft",
      "event:Over",
    ]);
    for (const record of records) expect(adas.has(`${record.type}:${record.label}`)).toBe(true);
    const times = records.map((record) => record.updatedAt);
    expect(times).toEqual([...times].sort().reverse());
    expect(records.map((record) => record.label)).not.toContain("Mine");

    // Administrators read everything.
    const all = await request("GET", "/api/v1/dashboard", { cookie: admin.cookie });
    expect(all.body.counts).toEqual({ contacts: 7, organizations: 2, openDeals: 3 });
    expect(all.body.myDeals.count).toBe(0);
    expect(all.body.recentActivity.map((entry: { title: string }) => entry.title).sort()).toEqual([
      "Hidden meeting copy",
      "Hidden note",
      "Visible note",
    ]);
  });

  it("is for signed-in people", async () => {
    const { token } = await createApiKey({ role: "admin" });
    expect((await request("GET", "/api/v1/dashboard", { token })).status).toBe(403);
    expect((await request("GET", "/api/v1/dashboard")).status).toBe(401);
  });
});
