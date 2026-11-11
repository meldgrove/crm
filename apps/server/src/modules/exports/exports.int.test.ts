import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { getDb } from "../../db/client";
import {
  accounts,
  apiKeys,
  auditLog,
  contactOrganizations,
  contacts,
  customFieldDefinitions,
  eventRegistrations,
  events,
  organizations,
  pipelines,
  pipelineStages,
  tags,
} from "../../db/schema";
import { createApiKey, createTeam, createUser, request, resetDatabase, signIn } from "../../test/helpers";
import { FULL_EXPORT_FORMAT, SECTIONS, sectionColumns } from "./service";

const PASSWORD = "long-enough-password";

async function session(options: Parameters<typeof createUser>[0] = {}) {
  const user = await createUser({ ...options, password: PASSWORD });
  return { user, cookie: await signIn(user.email, PASSWORD) };
}

describe("full export", () => {
  beforeEach(resetDatabase);

  it("exports every section as JSON without secrets, and audits it", async () => {
    const team = await createTeam("Garden Team");
    const { user, cookie } = await session({ role: "admin", name: "Avery Admin", teams: [{ id: team.id }] });
    await createApiKey({ role: "admin" });
    const db = getDb();
    await db
      .insert(customFieldDefinitions)
      .values({ entityType: "contact", key: "region", label: "Region", type: "text" });
    await db.insert(tags).values({ name: "Donor" });
    const [organization] = await db.insert(organizations).values({ name: "Green Garden Club" }).returning();
    const [contact] = await db
      .insert(contacts)
      .values({
        firstName: "Ada",
        lastName: "Moreno",
        email: "ada@example.org",
        searchText: "ada moreno",
      })
      .returning();
    await db.insert(contacts).values({ lastName: "Deleted", deletedAt: new Date() });
    await db
      .insert(contactOrganizations)
      .values({ contactId: contact!.id, organizationId: organization!.id });
    const [pipeline] = await db.insert(pipelines).values({ name: "Grants" }).returning();
    await db.insert(pipelineStages).values({ pipelineId: pipeline!.id, name: "Applied" });
    const [event] = await db
      .insert(events)
      .values({ title: "Spring fair", slug: "spring-fair", startAt: new Date(), timeZone: "UTC" })
      .returning();
    await db.insert(eventRegistrations).values({
      eventId: event!.id,
      contactId: contact!.id,
      confirmationTokenHash: "secret-confirmation-hash",
      manageTokenHash: "secret-manage-hash",
    });

    const response = await request("POST", "/api/v1/exports/full", { cookie });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(response.headers.get("content-disposition")).toMatch(
      /attachment; filename="crm-export-\d{4}-\d{2}-\d{2}\.json"/,
    );
    const file = response.body;
    expect(file).toMatchObject({
      format: FULL_EXPORT_FORMAT,
      version: 1,
      exportedBy: { id: user.id, name: "Avery Admin" },
    });
    expect(Object.keys(file.data)).toEqual(SECTIONS.map((section) => section.name));
    expect(file.counts).toMatchObject({ contacts: 2, organizations: 1, users: 1, teams: 1, teamMembers: 1 });
    expect(file.data.contacts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: contact!.id, email: "ada@example.org", deletedAt: null }),
        expect.objectContaining({ lastName: "Deleted", deletedAt: expect.any(String) }),
      ]),
    );
    expect(file.data.contactOrganizations).toEqual([
      expect.objectContaining({ contactId: contact!.id, organizationId: organization!.id }),
    ]);
    expect(file.data.customFieldDefinitions[0]).toMatchObject({ key: "region" });
    expect(file.data.tags[0]).toMatchObject({ name: "Donor" });
    expect(file.data.pipelineStages[0]).toMatchObject({ name: "Applied", pipelineId: pipeline!.id });
    expect(file.data.events[0]).toMatchObject({ slug: "spring-fair" });
    expect(file.data.users).toEqual([
      {
        id: user.id,
        name: "Avery Admin",
        email: user.email,
        role: "admin",
        isActive: true,
        createdAt: expect.any(String),
        updatedAt: expect.any(String),
        lastLoginAt: expect.anything(),
      },
    ]);

    // No secrets or internal columns anywhere in the file.
    const text = JSON.stringify(file);
    const [account] = await db.select().from(accounts).where(eq(accounts.userId, user.id));
    expect(text).not.toContain(account!.password!);
    const [key] = await db.select().from(apiKeys);
    expect(text).not.toContain(key!.keyHash);
    expect(text).not.toContain("secret-confirmation-hash");
    expect(text).not.toContain("secret-manage-hash");
    expect(text).not.toContain("searchText");
    expect(text).not.toContain("ada moreno");
    expect(file.data.eventRegistrations[0]).not.toHaveProperty("manageTokenHash");

    const [entry] = await db.select().from(auditLog).where(eq(auditLog.action, "export.full"));
    expect(entry).toMatchObject({ category: "security", actorId: user.id, entityType: "system" });
  });

  it("pages through large sections in key order", async () => {
    const { cookie } = await session({ role: "admin" });
    const values = Array.from({ length: 2345 }, (_, index) => ({ lastName: `Person ${index}` }));
    await getDb().insert(contacts).values(values);
    const response = await request("POST", "/api/v1/exports/full", { cookie });
    const exported = response.body.data.contacts as { id: string }[];
    expect(exported).toHaveLength(2345);
    expect(new Set(exported.map((row) => row.id)).size).toBe(2345);
    const ids = exported.map((row) => row.id);
    expect(ids).toEqual([...ids].sort());
  });

  it("is for signed-in administrators only", async () => {
    const { cookie } = await session({ role: "manager" });
    expect((await request("POST", "/api/v1/exports/full", { cookie })).status).toBe(403);
    const { token } = await createApiKey({ role: "admin" });
    expect((await request("POST", "/api/v1/exports/full", { token })).status).toBe(403);
    expect((await request("GET", "/api/v1/exports/full", { cookie })).status).toBe(404);
    const audits = await getDb().select().from(auditLog).where(eq(auditLog.action, "export.full"));
    expect(audits).toHaveLength(0);
  });

  it("leaves secret and internal columns out of every section", () => {
    const forbidden = ["password", "searchText", "keyHash", "tokenHash", "secret", "Encrypted"];
    for (const section of SECTIONS) {
      for (const name of Object.keys(sectionColumns(section))) {
        expect(forbidden.some((word) => name.toLowerCase().includes(word.toLowerCase()))).toBe(false);
      }
    }
  });
});
