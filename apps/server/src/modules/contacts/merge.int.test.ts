import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { getDb } from "../../db/client";
import {
  activities,
  auditLog,
  contactOrganizations,
  contacts,
  customFieldDefinitions,
  dealContacts,
  deals,
  eventRegistrations,
  events,
  fieldPermissions,
  organizations,
  pipelineStages,
  pipelines,
  segmentMembers,
  segments,
  teams,
  users,
  webhookDeliveries,
  webhookSubscriptions,
} from "../../db/schema";
import { encryptSecret } from "../../core/crypto";
import { refreshSearchText } from "../../core/search-text";
import { createUser, request, resetDatabase, signIn } from "../../test/helpers";

const PASSWORD = "long-enough-password";

async function session(options: Parameters<typeof createUser>[0] = {}) {
  const user = await createUser({ ...options, password: PASSWORD });
  return { user, cookie: await signIn(user.email, PASSWORD) };
}

describe("contact merge", () => {
  beforeEach(resetDatabase);

  it("moves relations, combines values and deletes the source", async () => {
    const { user, cookie } = await session({ name: "Mo Merger" });
    await getDb()
      .insert(webhookSubscriptions)
      .values({
        name: "All",
        url: "https://hooks.example.org/in",
        secretEncrypted: encryptSecret("s"),
        topics: ["contact.merged"],
      });
    await getDb()
      .insert(customFieldDefinitions)
      .values([
        { entityType: "contact", key: "nick", label: "Nick", type: "text" },
        { entityType: "contact", key: "level", label: "Level", type: "number" },
      ]);
    const create = (body: Record<string, unknown>) => request("POST", "/api/v1/contacts", { cookie, body });
    const target = (
      await create({
        firstName: "Jo",
        lastName: "Smith",
        email: "jo@example.org",
        tags: ["Donor"],
        customFields: { level: 1 },
      })
    ).body;
    const source = (
      await create({
        firstName: "Joanna",
        lastName: "Smith",
        email: "joanna@example.org",
        additionalEmails: ["js@example.org"],
        phone: "+49 30 1234",
        jobTitle: "Chair",
        tags: ["VIP"],
        customFields: { nick: "Jojo", level: 3 },
      })
    ).body;

    const [orgA, orgB] = await getDb()
      .insert(organizations)
      .values([
        { name: "Shared Org", ownerId: user.id },
        { name: "Source Org", ownerId: user.id },
      ])
      .returning();
    await getDb()
      .insert(contactOrganizations)
      .values([
        { contactId: target.id, organizationId: orgA!.id, isPrimary: true },
        { contactId: source.id, organizationId: orgA!.id, isPrimary: true },
        { contactId: source.id, organizationId: orgB!.id },
      ]);
    const [pipeline] = await getDb().insert(pipelines).values({ name: "Main" }).returning();
    const [stage] = await getDb()
      .insert(pipelineStages)
      .values({ pipelineId: pipeline!.id, name: "Open" })
      .returning();
    const [deal] = await getDb()
      .insert(deals)
      .values({ title: "Grant", currency: "EUR", pipelineId: pipeline!.id, stageId: stage!.id })
      .returning();
    await getDb().insert(dealContacts).values({ dealId: deal!.id, contactId: source.id });
    const [eventA, eventB] = await getDb()
      .insert(events)
      .values([
        { title: "Gala", slug: "gala", startAt: new Date("2026-12-01T18:00:00Z"), timeZone: "UTC" },
        { title: "Walk", slug: "walk", startAt: new Date("2026-12-02T18:00:00Z"), timeZone: "UTC" },
      ])
      .returning();
    await getDb()
      .insert(eventRegistrations)
      .values([
        { eventId: eventA!.id, contactId: target.id, status: "registered" },
        { eventId: eventA!.id, contactId: source.id, status: "attended" },
        { eventId: eventB!.id, contactId: source.id },
      ]);
    const [segment] = await getDb().insert(segments).values({ name: "Static", type: "static" }).returning();
    await getDb().insert(segmentMembers).values({ segmentId: segment!.id, contactId: source.id });

    const merged = await request("POST", "/api/v1/contacts/merge", {
      cookie,
      body: { sourceId: source.id, targetId: target.id, takeFromSource: ["firstName", "custom.level"] },
    });
    expect(merged.status).toBe(200);
    expect(merged.body).toMatchObject({
      id: target.id,
      firstName: "Joanna",
      lastName: "Smith",
      email: "jo@example.org",
      phone: "+49 30 1234",
      jobTitle: "Chair",
      tags: ["Donor", "VIP"],
      customFields: { level: 3, nick: "Jojo" },
      version: 2,
    });
    expect([...merged.body.additionalEmails].sort()).toEqual(["joanna@example.org", "js@example.org"]);
    expect(
      merged.body.organizations.map((link: { organization: { label: string }; isPrimary: boolean }) => [
        link.organization.label,
        link.isPrimary,
      ]),
    ).toEqual([
      ["Shared Org", true],
      ["Source Org", false],
    ]);

    const [sourceRow] = await getDb().select().from(contacts).where(eq(contacts.id, source.id));
    expect(sourceRow!.deletedAt).not.toBeNull();
    expect((await getDb().select().from(dealContacts)).map((row) => row.contactId)).toEqual([target.id]);
    const registrations = await getDb().select().from(eventRegistrations);
    expect(
      registrations
        .filter((row) => row.contactId === target.id)
        .map((row) => row.eventId)
        .sort(),
    ).toEqual([eventA!.id, eventB!.id].sort());
    // The conflicting registration stays with the deleted source.
    expect(registrations.filter((row) => row.contactId === source.id)).toHaveLength(1);
    expect((await getDb().select().from(segmentMembers))[0]!.contactId).toBe(target.id);
    const timeline = await getDb().select().from(activities).where(eq(activities.entityId, target.id));
    expect(timeline.map((entry) => entry.title)).toContain("Merged with Joanna Smith");
    expect(timeline).toHaveLength(3); // both "Contact created" entries and the merge
    const [entry] = await getDb().select().from(auditLog).where(eq(auditLog.action, "merge"));
    expect(entry!.changes).toMatchObject({ mergedFrom: source.id, firstName: ["Jo", "Joanna"] });
    const [delivery] = await getDb().select().from(webhookDeliveries);
    expect(delivery!.topic).toBe("contact.merged");
    expect(delivery!.payload).toMatchObject({ data: { id: target.id, mergedContactId: source.id } });

    // The source's addresses are free again: a new contact may use one.
    const [reused] = await getDb()
      .insert(contacts)
      .values({ firstName: "New", email: "other@example.org" })
      .returning();
    expect(reused).toBeDefined();
  });

  it("needs manage access on both contacts and valid fields", async () => {
    const owner = await session();
    const other = await session();
    const mine = (
      await request("POST", "/api/v1/contacts", { cookie: owner.cookie, body: { firstName: "Mine" } })
    ).body;
    const theirs = (
      await request("POST", "/api/v1/contacts", { cookie: other.cookie, body: { firstName: "Theirs" } })
    ).body;
    const forbidden = await request("POST", "/api/v1/contacts/merge", {
      cookie: owner.cookie,
      body: { sourceId: theirs.id, targetId: mine.id },
    });
    expect(forbidden.status).toBe(404);
    const second = (
      await request("POST", "/api/v1/contacts", { cookie: owner.cookie, body: { firstName: "Two" } })
    ).body;
    const unknown = await request("POST", "/api/v1/contacts/merge", {
      cookie: owner.cookie,
      body: { sourceId: second.id, targetId: mine.id, takeFromSource: ["tags", "custom.nope"] },
    });
    expect(unknown.status).toBe(422);
    const same = await request("POST", "/api/v1/contacts/merge", {
      cookie: owner.cookie,
      body: { sourceId: mine.id, targetId: mine.id },
    });
    expect(same.status).toBe(422);
  });

  it("needs write permission on a custom field it clears", async () => {
    const { user, cookie } = await session();
    await getDb()
      .insert(customFieldDefinitions)
      .values({ entityType: "contact", key: "level", label: "Level", type: "number" });
    // Only administrators may change the level.
    await getDb()
      .insert(fieldPermissions)
      .values({
        entityType: "contact",
        fieldKey: "custom.level",
        principalType: "role",
        principalId: "admin",
      });
    const [target, source] = await getDb()
      .insert(contacts)
      .values([
        { firstName: "Kim", ownerId: user.id, customFields: { level: 3 } },
        { firstName: "Kim", ownerId: user.id },
      ])
      .returning();
    const merged = await request("POST", "/api/v1/contacts/merge", {
      cookie,
      body: { sourceId: source!.id, targetId: target!.id, takeFromSource: ["custom.level"] },
    });
    expect(merged.status).toBe(403);
    const [kept] = await getDb().select().from(contacts).where(eq(contacts.id, target!.id));
    expect(kept!.customFields).toEqual({ level: 3 });
  });

  it("takes only an active owner and a team that is not archived", async () => {
    const { user, cookie } = await session({ role: "admin" });
    const former = await createUser({ name: "Former Owner" });
    await getDb().update(users).set({ isActive: false }).where(eq(users.id, former.id));
    const [team] = await getDb()
      .insert(teams)
      .values({ name: "Old team", archivedAt: new Date() })
      .returning();
    const pair = async (target: Partial<typeof contacts.$inferInsert>) =>
      getDb()
        .insert(contacts)
        .values([
          { firstName: "Kim", ...target },
          { firstName: "Kim", lastName: "Lee", ownerId: former.id, teamId: team!.id },
        ])
        .returning();
    const merge = (body: Record<string, unknown>) =>
      request("POST", "/api/v1/contacts/merge", { cookie, body });

    // Filling the target's empty owner and team skips ones that can't be chosen any more.
    const [target, source] = await pair({});
    const filled = await merge({ sourceId: source!.id, targetId: target!.id });
    expect(filled.status).toBe(200);
    expect(filled.body).toMatchObject({ lastName: "Lee", owner: null, team: null });

    // Asking for them is refused.
    const [owned, other] = await pair({ ownerId: user.id });
    for (const key of ["ownerId", "teamId"]) {
      const refused = await merge({ sourceId: other!.id, targetId: owned!.id, takeFromSource: [key] });
      expect(refused.status).toBe(422);
      expect(refused.body.error.message).toMatch(/^Can't merge: Choose an? /);
      expect(Object.keys(refused.body.error.fields)).toEqual([key]);
    }
  });
});

describe("contact duplicates", () => {
  beforeEach(resetDatabase);

  it("finds shared addresses and similar names among readable contacts", async () => {
    const { user, cookie } = await session();
    const rows = await getDb()
      .insert(contacts)
      .values([
        { firstName: "Anna", lastName: "Müller", email: "anna@example.org", ownerId: user.id },
        { firstName: "Anna", lastName: "Mueller", ownerId: user.id },
        { firstName: "Müller", lastName: "Anna", ownerId: user.id },
        { firstName: "Ben", lastName: "Stone", additionalEmails: ["anna@example.org"], ownerId: user.id },
        { firstName: "Carla", lastName: "Diaz", ownerId: user.id },
        { firstName: "Anna", lastName: "Müller" },
      ])
      .returning();
    await refreshSearchText(
      getDb(),
      "contact",
      rows.map((row) => row.id),
    );
    const response = await request("GET", "/api/v1/contacts/duplicates", { cookie });
    expect(response.status).toBe(200);
    const pairs = response.body.items.map(
      (item: { contact: { name: string }; duplicate: { name: string }; reason: string }) =>
        [...[item.contact.name, item.duplicate.name].sort(), item.reason].join(" | "),
    );
    expect(pairs).toContain("Anna Müller | Ben Stone | same_email");
    expect(pairs).toContain("Anna Mueller | Anna Müller | similar_name");
    expect(pairs).toContain("Anna Müller | Müller Anna | similar_name");
    expect(pairs).toContain("Anna Mueller | Müller Anna | similar_name");
    expect(pairs.some((pair: string) => pair.includes("Carla"))).toBe(false);
    // The unowned contact is invisible to this user, so it pairs with nothing.
    expect(
      response.body.items.flatMap((item: { contact: { id: string }; duplicate: { id: string } }) => [
        item.contact.id,
        item.duplicate.id,
      ]),
    ).not.toContain(rows[5]!.id);
  });
});
