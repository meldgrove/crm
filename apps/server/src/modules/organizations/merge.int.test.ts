import { beforeEach, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { getDb } from "../../db/client";
import {
  activities,
  contacts,
  contactOrganizations,
  organizations,
  deals,
  pipelines,
  pipelineStages,
  objectGrants,
  fieldPermissions,
  followUps,
  auditLog,
  webhookDeliveries,
  webhookSubscriptions,
} from "../../db/schema";
import { encryptSecret } from "../../core/crypto";
import { createUser, request, resetDatabase, signIn } from "../../test/helpers";

beforeEach(resetDatabase);

it("rechecks field permissions before taking a value from the other organization", async () => {
  const { db, pair, preview, merge } = await setup();
  const { revision } = (await preview()).body;
  await db.insert(fieldPermissions).values({
    entityType: "organization",
    fieldKey: "website",
    principalType: "role",
    principalId: "admin",
  });
  expect((await merge(revision)).status).toBe(403);
  expect(await db.select().from(organizations).where(eq(organizations.id, pair.sourceId))).toMatchObject([
    { deletedAt: null },
  ]);
});
async function setup() {
  const password = "long-enough-password";
  const user = await createUser({ password });
  const cookie = await signIn(user.email, password);
  const db = getDb();
  const [source, target] = await db
    .insert(organizations)
    .values([
      { name: "Garden Club", website: "https://garden.example.org", ownerId: user.id, tags: ["Spring"] },
      { name: "Garden Club Inc", ownerId: user.id, tags: ["Autumn"] },
      { name: "Garden Club" },
    ])
    .returning();
  const pair = { sourceId: source!.id, targetId: target!.id };
  const preview = () => request("POST", "/api/v1/organizations/merge/preview", { cookie, body: pair });
  const merge = (revision: string) =>
    request("POST", "/api/v1/organizations/merge", {
      cookie,
      body: { ...pair, revision, takeFromSource: ["website"] },
    });
  return { cookie, user, db, pair, preview, merge };
}

it("moves a pending follow-up, and blocks competing actions or a stale review", async () => {
  const { db, pair, preview, merge } = await setup();
  const { revision } = (await preview()).body;
  const followUp = {
    entityType: "organization" as const,
    action: "Check in",
    dueDate: "2026-03-01",
    remind: true,
  };
  await db.insert(followUps).values({ ...followUp, entityId: pair.sourceId });
  expect((await merge(revision)).status).toBe(409);
  await db.insert(followUps).values({ ...followUp, entityId: pair.targetId });
  expect((await preview()).status).toBe(409);
  await db.delete(followUps).where(eq(followUps.entityId, pair.targetId));
  expect((await merge((await preview()).body.revision)).status).toBe(200);
  expect(await db.select().from(followUps)).toMatchObject([{ ...followUp, entityId: pair.targetId }]);
});

it("lists readable pairs, previews and moves shared links once without losing primary status", async () => {
  const { cookie, user, db, pair, preview, merge } = await setup();
  const list = await request("GET", "/api/v1/organizations/duplicates", { cookie });
  expect(list.body.items).toHaveLength(1);
  const [contact] = await db.insert(contacts).values({ firstName: "Lee", ownerId: user.id }).returning();
  await db.insert(contactOrganizations).values([
    { contactId: contact!.id, organizationId: pair.sourceId, isPrimary: true, role: "Chair" },
    { contactId: contact!.id, organizationId: pair.targetId },
  ]);
  const [child] = await db
    .insert(organizations)
    .values({ name: "Branch", ownerId: user.id, parentId: pair.sourceId })
    .returning();
  const [pipeline] = await db.insert(pipelines).values({ name: "Main" }).returning();
  const [stage] = await db
    .insert(pipelineStages)
    .values({ pipelineId: pipeline!.id, name: "Open" })
    .returning();
  await db.insert(deals).values({
    title: "Grant",
    ownerId: user.id,
    currency: "EUR",
    pipelineId: pipeline!.id,
    stageId: stage!.id,
    organizationId: pair.sourceId,
  });
  await db.insert(activities).values({
    entityType: "organization",
    entityId: pair.sourceId,
    type: "note",
    actorKind: "system",
    title: "Hello",
  });
  const review = await preview();
  expect(review.body).toMatchObject({ contacts: 1, deals: 1, children: 1, activities: 1 });
  expect((await merge(review.body.revision)).body).toMatchObject({
    name: "Garden Club Inc",
    tags: ["Autumn", "Spring"],
    website: "https://garden.example.org",
    version: 2,
  });
  expect(await db.select().from(contactOrganizations)).toMatchObject([
    { organizationId: pair.targetId, isPrimary: true, role: "Chair" },
  ]);
  expect((await db.select().from(organizations).where(eq(organizations.id, child!.id)))[0]?.parentId).toBe(
    pair.targetId,
  );
  expect((await db.select().from(deals))[0]?.organizationId).toBe(pair.targetId);
  expect((await db.select().from(activities).where(eq(activities.title, "Hello")))[0]?.entityId).toBe(
    pair.targetId,
  );
  expect(await db.select().from(auditLog).where(eq(auditLog.action, "merge"))).toHaveLength(1);
  expect((await preview()).status).toBe(404);
});

it("rejects stale previews, different sharing, hidden links and ancestor merges atomically", async () => {
  const { pair, db, preview, merge } = await setup();
  const { revision } = (await preview()).body;
  await db.update(organizations).set({ version: 2 }).where(eq(organizations.id, pair.targetId));
  expect((await merge(revision)).status).toBe(409);
  await db
    .insert(objectGrants)
    .values({ entityType: "organization", entityId: pair.targetId, principalType: "team", level: "read" });
  expect((await preview()).status).toBe(409);
  await db.delete(objectGrants);
  await db.update(organizations).set({ parentId: pair.sourceId }).where(eq(organizations.id, pair.targetId));
  expect((await preview()).status).toBe(409);
  await db.update(organizations).set({ parentId: null });
  await db.insert(organizations).values({ name: "Private branch", parentId: pair.sourceId });
  expect((await preview()).status).toBe(404);
  expect(await db.select().from(auditLog).where(eq(auditLog.action, "merge"))).toHaveLength(0);
});

it("merges an organization whose links include deleted records, and moves them without update events", async () => {
  const { user, db, pair, preview, merge } = await setup();
  const [pipeline] = await db.insert(pipelines).values({ name: "Main" }).returning();
  const [stage] = await db
    .insert(pipelineStages)
    .values({ pipelineId: pipeline!.id, name: "Open" })
    .returning();
  const deletedAt = new Date();
  const [contact] = await db
    .insert(contacts)
    .values({ firstName: "Gone", ownerId: user.id, deletedAt })
    .returning();
  const [child] = await db
    .insert(organizations)
    .values({ name: "Old branch", ownerId: user.id, parentId: pair.sourceId, deletedAt })
    .returning();
  const [deal] = await db
    .insert(deals)
    .values({
      title: "Old grant",
      currency: "EUR",
      pipelineId: pipeline!.id,
      stageId: stage!.id,
      ownerId: user.id,
      organizationId: pair.sourceId,
      deletedAt,
    })
    .returning();
  await db.insert(contactOrganizations).values({ contactId: contact!.id, organizationId: pair.sourceId });
  await db.insert(webhookSubscriptions).values({
    name: "All",
    url: "https://hooks.example.org/in",
    secretEncrypted: encryptSecret("s"),
    topics: ["*"],
  });

  const review = await preview();
  expect(review.status).toBe(200);
  expect((await merge(review.body.revision)).status).toBe(200);
  // Restoring them later finds the kept organization.
  expect(
    await db.select().from(contactOrganizations).where(eq(contactOrganizations.contactId, contact!.id)),
  ).toMatchObject([{ organizationId: pair.targetId }]);
  expect(await db.select().from(organizations).where(eq(organizations.id, child!.id))).toMatchObject([
    { parentId: pair.targetId },
  ]);
  expect(await db.select().from(deals).where(eq(deals.id, deal!.id))).toMatchObject([
    { organizationId: pair.targetId },
  ]);
  const sent = (await db.select().from(webhookDeliveries)).map(
    (delivery) => (delivery.payload as { data: { id: string } }).data.id,
  );
  // The merge itself is announced; the deleted records are not.
  expect(sent).toContain(pair.targetId);
  expect(sent).not.toContain(contact!.id);
  expect(sent).not.toContain(child!.id);
  expect(sent).not.toContain(deal!.id);
});
