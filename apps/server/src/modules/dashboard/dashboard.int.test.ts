import { beforeEach, describe, expect, it } from "vitest";
import { getDb } from "../../db/client";
import { activities, contacts, deals, organizations, pipelineStages, pipelines } from "../../db/schema";
import { createApiKey, createTeam, createUser, request, resetDatabase, signIn } from "../../test/helpers";

const PASSWORD = "long-enough-password";
const DAY = 24 * 60 * 60 * 1000;

async function session(options: Parameters<typeof createUser>[0] = {}) {
  const user = await createUser({ ...options, password: PASSWORD });
  return { user, cookie: await signIn(user.email, PASSWORD) };
}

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
      recentActivity: [],
      myRecords: [],
    });
  });

  it("finds older activity behind many newer entries of others", async () => {
    const db = getDb();
    const { user, cookie } = await session();
    const other = await createUser();
    const [mine, hidden] = await db
      .insert(contacts)
      .values([
        { lastName: "Mine", ownerId: user.id },
        { lastName: "Hidden", ownerId: other.id },
      ])
      .returning();
    const entry = (entityId: string, title: string, minutesAgo: number) => ({
      entityType: "contact" as const,
      entityId,
      type: "note" as const,
      title,
      actorKind: "user" as const,
      occurredAt: new Date(Date.now() - minutesAgo * 60_000),
    });
    await db
      .insert(activities)
      .values([
        entry(mine!.id, "Newest", 1),
        ...Array.from({ length: 150 }, (_, i) => entry(hidden!.id, "Secret", 2 + i)),
        entry(mine!.id, "Older", 1000),
        entry(mine!.id, "Oldest", 2000),
      ]);
    const response = await request("GET", "/api/v1/dashboard", { cookie });
    expect(response.body.recentActivity.map((item: { title: string }) => item.title)).toEqual([
      "Newest",
      "Older",
      "Oldest",
    ]);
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
        { lastName: "Recent", ownerId: ada.id },
        { lastName: "Deleted", ownerId: ada.id, deletedAt: new Date() },
      ])
      .returning();
    const [, bobOrg] = await db
      .insert(organizations)
      .values([
        { name: "Ada Org", ownerId: ada.id },
        { name: "Bob Org", ownerId: bob.id },
        { name: "First", ownerId: ada.id },
        { name: "Second", ownerId: ada.id },
        { name: "Third", ownerId: ada.id },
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

    const actor = { actorKind: "user", actorId: bob.id, actorLabel: "Bob" };
    await db.insert(activities).values([
      { entityType: "contact", entityId: adaContact!.id, type: "note", title: "Visible note", ...actor },
      { entityType: "contact", entityId: bobContact!.id, type: "note", title: "Hidden note", ...actor },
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
    expect(body.counts).toEqual({ contacts: 4, organizations: 4, openDeals: 2 });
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
    expect(body).not.toHaveProperty("upcomingMeetings");
    expect(body).not.toHaveProperty("upcomingEvents");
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
      "contact:Recent",
      "organization:Ada Org",
      "organization:First",
      "organization:Second",
      "organization:Third",
      "deal:Big grant",
      "deal:Small gift",
      "deal:Done",
    ]);
    for (const record of records) expect(adas.has(`${record.type}:${record.label}`)).toBe(true);
    const times = records.map((record) => record.updatedAt);
    expect(times).toEqual([...times].sort().reverse());

    // Administrators read everything.
    const all = await request("GET", "/api/v1/dashboard", { cookie: admin.cookie });
    expect(all.body.counts).toEqual({ contacts: 5, organizations: 5, openDeals: 3 });
    expect(all.body.myDeals.count).toBe(0);
    expect(all.body.recentActivity.map((entry: { title: string }) => entry.title).sort()).toEqual([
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
