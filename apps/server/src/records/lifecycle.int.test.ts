import { beforeEach, describe, expect, it } from "vitest";
import { and, asc, eq } from "drizzle-orm";
import { RECORD_PATHS, type RecordType } from "@crm/shared/entities";
import { getDb } from "../db/client";
import {
  auditLog,
  fieldPermissions,
  notifications,
  objectGrants,
  users,
  webhookDeliveries,
  webhookSubscriptions,
} from "../db/schema";
import { encryptSecret } from "../core/crypto";
import { createApiKey, createTeam, createUser, request, resetDatabase, signIn } from "../test/helpers";
import { pipelineFixture, type PipelineFixture } from "../modules/deals/test-support";
import { registeredTypes } from "./registry";

/**
 * Delete, restore and bulk actions (records/lifecycle.ts) for every
 * registered record type, through the REST API. Rules only one type has
 * (contact addresses, event addresses, meeting timeline entries) are tested
 * in that type's module.
 */

const PASSWORD = "long-enough-password";
const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();

async function session(options: Parameters<typeof createUser>[0] = {}) {
  const user = await createUser({ ...options, password: PASSWORD });
  return { user, cookie: await signIn(user.email, PASSWORD) };
}

let pipeline: PipelineFixture | undefined;

/** The smallest valid create body of each type, named `title`. */
async function createBody(type: RecordType, title: string): Promise<Record<string, unknown>> {
  switch (type) {
    case "contact":
      return { firstName: title };
    case "organization":
      return { name: title };
    case "deal":
      pipeline ??= await pipelineFixture();
      return { title, pipelineId: pipeline.id, stageId: pipeline.stage("Research") };
    case "event":
      return { title, startAt: inDays(10), timeZone: "Europe/Vienna" };
    case "meeting":
      return { title, startAt: inDays(1) };
  }
}

/** Creates a record as the signed-in person, who owns it. */
async function createRecord(type: RecordType, cookie: string, title: string) {
  const response = await request("POST", `/api/v1/${RECORD_PATHS[type]}`, {
    cookie,
    body: await createBody(type, title),
  });
  expect(response.status, JSON.stringify(response.body)).toBe(200);
  return response.body as { id: string; version: number };
}

async function subscribeAll() {
  await getDb()
    .insert(webhookSubscriptions)
    .values({
      name: "All",
      url: "https://hooks.example.org/in",
      secretEncrypted: encryptSecret("s"),
      topics: ["*"],
    });
}

async function webhooks() {
  const rows = await getDb()
    .select({ topic: webhookDeliveries.topic, payload: webhookDeliveries.payload })
    .from(webhookDeliveries)
    .orderBy(asc(webhookDeliveries.createdAt));
  return rows.map((row) => ({
    topic: row.topic,
    data: (row.payload as { data: Record<string, unknown> }).data,
  }));
}

async function webhookTopics(): Promise<string[]> {
  return (await webhooks()).map((webhook) => webhook.topic);
}

async function auditOf(entityId: string) {
  return getDb()
    .select({ action: auditLog.action, entityType: auditLog.entityType, changes: auditLog.changes })
    .from(auditLog)
    .where(eq(auditLog.entityId, entityId))
    .orderBy(asc(auditLog.createdAt));
}

describe.each(registeredTypes().map((definition) => [definition.type, definition] as const))(
  "%s lifecycle",
  (type, definition) => {
    const path = `/api/v1/${RECORD_PATHS[type]}`;
    const hasTags = definition.fields.some((field) => field.key === "tags");

    beforeEach(async () => {
      await resetDatabase();
      pipeline = undefined;
    });

    it("deletes and restores with manage access, version, audit and webhooks", async () => {
      await subscribeAll();
      const { cookie } = await session();
      const record = await createRecord(type, cookie, "Garden");

      const deleted = await request("DELETE", `${path}/${record.id}`, { cookie });
      expect(deleted.status).toBe(200);
      expect(deleted.body).toEqual({ ok: true });
      expect((await request("GET", `${path}/${record.id}`, { cookie })).status).toBe(404);
      expect((await request("DELETE", `${path}/${record.id}`, { cookie })).status).toBe(404);

      const restored = await request("POST", `${path}/${record.id}/restore`, { cookie });
      expect(restored.status).toBe(200);
      expect(restored.body).toMatchObject({
        id: record.id,
        version: record.version + 2,
        access: "manage",
        deletedAt: null,
      });
      // Restoring an active record changes nothing.
      const again = await request("POST", `${path}/${record.id}/restore`, { cookie });
      expect(again.status).toBe(200);
      expect(again.body.version).toBe(record.version + 2);
      expect((await request("GET", `${path}/${record.id}`, { cookie })).status).toBe(200);

      const entries = await auditOf(record.id);
      expect(entries.map((entry) => entry.action)).toEqual(["create", "delete", "restore"]);
      expect(entries.every((entry) => entry.entityType === type)).toBe(true);
      expect(entries.slice(1).map((entry) => entry.changes)).toEqual([{}, {}]);
      const [, deletedEvent, restoredEvent] = await webhooks();
      expect(deletedEvent).toMatchObject({
        topic: `${type}.deleted`,
        data: { id: record.id, version: record.version + 1, deletedAt: expect.any(String) },
      });
      expect(restoredEvent).toMatchObject({
        topic: `${type}.updated`,
        data: { id: record.id, version: record.version + 2, deletedAt: null },
      });
      expect(await webhooks()).toHaveLength(3);
    });

    it("refuses delete, restore and bulk without access, to viewers and to keys without the write scope", async () => {
      const owner = await session();
      const record = await createRecord(type, owner.cookie, "Garden");
      const stranger = await session();
      const viewer = await session({ role: "viewer" });
      const readKey = await createApiKey({ role: "admin", scopes: [definition.scopes.read] });
      const bulk = { ids: [record.id], action: { type: "delete" } };

      // Invisible records answer 404, so nobody learns that they exist.
      expect((await request("DELETE", `${path}/${record.id}`, { cookie: stranger.cookie })).status).toBe(404);
      const skipped = await request("POST", `${path}/bulk`, { cookie: stranger.cookie, body: bulk });
      expect(skipped.body).toEqual({ updated: 0, skipped: [record.id] });

      // Write access is not enough to delete.
      await getDb().insert(objectGrants).values({
        entityType: type,
        entityId: record.id,
        principalType: "user",
        principalId: stranger.user.id,
        level: "write",
      });
      expect((await request("DELETE", `${path}/${record.id}`, { cookie: stranger.cookie })).status).toBe(403);

      for (const [method, url, body] of [
        ["DELETE", `${path}/${record.id}`, undefined],
        ["POST", `${path}/${record.id}/restore`, undefined],
        ["POST", `${path}/bulk`, bulk],
      ] as const) {
        const byViewer = await request(method, url, { cookie: viewer.cookie, body });
        expect(byViewer.status).toBe(403);
        expect(byViewer.body.error.message).toBe("Viewers can't change records");
        const byKey = await request(method, url, { token: readKey.token, body });
        expect(byKey.status).toBe(403);
        expect(byKey.body.error.message).toBe(`This API key lacks the ${definition.scopes.write} scope`);
      }

      expect((await request("DELETE", `${path}/${record.id}`, { cookie: owner.cookie })).status).toBe(200);
      // Only people who manage the deleted record can restore it.
      const outsider = await session();
      expect(
        (await request("POST", `${path}/${record.id}/restore`, { cookie: outsider.cookie })).status,
      ).toBe(404);
      expect(
        (await request("POST", `${path}/${record.id}/restore`, { cookie: stranger.cookie })).status,
      ).toBe(403);
    });

    it("runs bulk actions on the records the principal may change", async () => {
      await subscribeAll();
      const { user, cookie } = await session();
      const admin = await session({ role: "admin" });
      const own = await createRecord(type, cookie, "Garden");
      const foreign = await createRecord(type, (await session()).cookie, "Foreign");

      if (hasTags) {
        const added = await request("POST", `${path}/bulk`, {
          cookie,
          body: { ids: [own.id, foreign.id, own.id], action: { type: "add_tags", tags: ["Spring", "Fall"] } },
        });
        expect(added.body).toEqual({ updated: 1, skipped: [foreign.id] });
        // Tags compare without case; an unchanged record counts but writes nothing.
        const same = await request("POST", `${path}/bulk`, {
          cookie,
          body: { ids: [own.id], action: { type: "add_tags", tags: ["spring"] } },
        });
        expect(same.body).toEqual({ updated: 1, skipped: [] });
        const removed = await request("POST", `${path}/bulk`, {
          cookie,
          body: { ids: [own.id], action: { type: "remove_tags", tags: [" SPRING "] } },
        });
        expect(removed.body).toEqual({ updated: 1, skipped: [] });
        expect((await request("GET", `${path}/${own.id}`, { cookie })).body.tags).toEqual(["Fall"]);
      } else {
        expect(type).toBe("meeting");
        for (const action of ["add_tags", "remove_tags"]) {
          const refused = await request("POST", `${path}/bulk`, {
            cookie,
            body: { ids: [own.id], action: { type: action, tags: ["Spring"] } },
          });
          expect(refused.status).toBe(422);
          expect(refused.body.error.message).toBe("Meetings have no tags");
          expect(refused.body.error.fields).toEqual({ action: ["Meetings have no tags"] });
        }
      }

      const team = await createTeam();
      const teamSet = await request("POST", `${path}/bulk`, {
        cookie,
        body: { ids: [own.id], action: { type: "set_team", teamId: team.id } },
      });
      expect(teamSet.body).toEqual({ updated: 1, skipped: [] });

      const inactive = await createUser();
      await getDb().update(users).set({ isActive: false }).where(eq(users.id, inactive.id));
      const invalid = await request("POST", `${path}/bulk`, {
        cookie,
        body: { ids: [own.id], action: { type: "set_owner", ownerId: inactive.id } },
      });
      expect(invalid.status).toBe(422);
      expect(invalid.body.error.fields).toEqual({ ownerId: ["Choose an active user"] });

      const colleague = await createUser({ name: "Cleo Colleague" });
      const ownerSet = await request("POST", `${path}/bulk`, {
        cookie,
        body: { ids: [own.id], action: { type: "set_owner", ownerId: colleague.id } },
      });
      expect(ownerSet.body).toEqual({ updated: 1, skipped: [] });
      const changed = await request("GET", `${path}/${own.id}`, { cookie: admin.cookie });
      expect(changed.body).toMatchObject({ team: { id: team.id }, owner: { id: colleague.id } });
      const notes = await getDb()
        .select()
        .from(notifications)
        .where(and(eq(notifications.userId, colleague.id), eq(notifications.entityId, own.id)));
      expect(notes).toMatchObject([{ type: "owner_assigned", entityType: type, title: "Garden" }]);
      expect(await getDb().select().from(notifications).where(eq(notifications.userId, user.id))).toEqual([]);

      const updates = (await auditOf(own.id)).filter((entry) => entry.action === "update");
      expect(updates).toHaveLength(hasTags ? 4 : 2);
      expect(updates.every((entry) => (entry.changes as { bulk?: boolean }).bulk === true)).toBe(true);

      // The previous owner has no access left.
      const notManaged = await request("POST", `${path}/bulk`, {
        cookie,
        body: { ids: [own.id], action: { type: "delete" } },
      });
      expect(notManaged.body).toEqual({ updated: 0, skipped: [own.id] });
      const deleted = await request("POST", `${path}/bulk`, {
        cookie: admin.cookie,
        body: { ids: [own.id, foreign.id], action: { type: "delete" } },
      });
      expect(deleted.body).toEqual({ updated: 2, skipped: [] });
      const gone = await request("GET", `${path}/${own.id}`, { cookie: admin.cookie });
      expect(gone.body.deletedAt).toEqual(expect.any(String));

      const topics = await webhookTopics();
      expect(topics.filter((topic) => topic === `${type}.updated`)).toHaveLength(hasTags ? 4 : 2);
      expect(topics.filter((topic) => topic === `${type}.deleted`)).toHaveLength(2);
    });

    it("lets write access change tags but not owner or team, and applies field permissions", async () => {
      const owner = await session();
      const record = await createRecord(type, owner.cookie, "Garden");
      const writer = await session();
      await getDb().insert(objectGrants).values({
        entityType: type,
        entityId: record.id,
        principalType: "user",
        principalId: writer.user.id,
        level: "write",
      });
      const team = await createTeam();
      const teamSet = await request("POST", `${path}/bulk`, {
        cookie: writer.cookie,
        body: { ids: [record.id], action: { type: "set_team", teamId: team.id } },
      });
      expect(teamSet.body).toEqual({ updated: 0, skipped: [record.id] });
      if (hasTags) {
        const tagged = await request("POST", `${path}/bulk`, {
          cookie: writer.cookie,
          body: { ids: [record.id], action: { type: "add_tags", tags: ["Spring"] } },
        });
        expect(tagged.body).toEqual({ updated: 1, skipped: [] });
        // Read access is not enough for tags.
        const reader = await session();
        await getDb().insert(objectGrants).values({
          entityType: type,
          entityId: record.id,
          principalType: "user",
          principalId: reader.user.id,
          level: "read",
        });
        const readOnly = await request("POST", `${path}/bulk`, {
          cookie: reader.cookie,
          body: { ids: [record.id], action: { type: "remove_tags", tags: ["Spring"] } },
        });
        expect(readOnly.body).toEqual({ updated: 0, skipped: [record.id] });
      }

      await getDb()
        .insert(fieldPermissions)
        .values({ entityType: type, fieldKey: "teamId", principalType: "role", principalId: "manager" });
      const restricted = await request("POST", `${path}/bulk`, {
        cookie: owner.cookie,
        body: { ids: [record.id], action: { type: "set_team", teamId: team.id } },
      });
      expect(restricted.status).toBe(403);
      expect(restricted.body.error.message).toBe("You can't change the field teamId");
    });
  },
);
