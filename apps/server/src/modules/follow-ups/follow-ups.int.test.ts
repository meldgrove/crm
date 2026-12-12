import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { getDb } from "../../db/client";
import {
  contacts,
  deals,
  organizations,
  pipelines,
  pipelineStages,
  users,
  notifications,
} from "../../db/schema";
import { createUser, contextFor, createApiKey, request, resetDatabase, signIn } from "../../test/helpers";
import { listNotifications, markRead, unreadCount } from "../notifications/service";
import { myFollowUps, saveFollowUp } from "./service";
import { remindDue } from "./tasks";

const value = { action: "Send proposal", dueDate: "2026-03-29", remind: true };
const after = new Date("2026-03-29T07:00:00Z");
describe("next action", () => {
  beforeEach(resetDatabase);
  it("binds one editable action to each record, with stale-write and access checks", async () => {
    const db = getDb();
    const password = "long-enough-password";
    const owner = await createUser({ password });
    const cookie = await signIn(owner.email, password);
    const [contact] = await db.insert(contacts).values({ lastName: "Brook", ownerId: owner.id }).returning();
    const [org] = await db.insert(organizations).values({ name: "Garden", ownerId: owner.id }).returning();
    const [pipeline] = await db.insert(pipelines).values({ name: "Grants" }).returning();
    const [stage] = await db
      .insert(pipelineStages)
      .values({ name: "Open", kind: "open", pipelineId: pipeline!.id })
      .returning();
    const [deal] = await db
      .insert(deals)
      .values({
        title: "Planting",
        currency: "EUR",
        stageId: stage!.id,
        pipelineId: pipeline!.id,
        ownerId: owner.id,
      })
      .returning();
    const base = "/api/v1/follow-ups";
    const path = base + "/contact/" + contact!.id;
    for (const record of ["contact/" + contact!.id, "organization/" + org!.id, "deal/" + deal!.id]) {
      const responses = await Promise.all(
        [1, 2].map(() => request("PUT", base + "/" + record, { cookie, body: { revision: null, value } })),
      );
      expect(responses.map((r) => r.status).sort()).toEqual([200, 409]);
    }
    expect((await request("GET", base, { cookie })).body.items).toHaveLength(3);
    const key = await createApiKey({ role: "admin", scopes: ["contacts:read"] });
    expect((await request("PUT", path, { token: key.token, body: { revision: null, value } })).status).toBe(
      403,
    );
    const other = await createUser({ password });
    expect((await request("GET", path, { cookie: await signIn(other.email, password) })).status).toBe(404);
    const { revision } = (await request("GET", path, { cookie })).body.followUp;
    expect(
      (await request("PUT", path, { cookie, body: { revision, value: { ...value, dueDate: "2026-04-04" } } }))
        .status,
    ).toBe(200);
    expect((await request("PUT", path, { cookie, body: { revision, value: null } })).status).toBe(409);
    expect((await request("GET", path, { cookie })).body.followUp.dueDate).toBe("2026-04-04");
  });
  it("checks the current owner at 09:00 local across DST, deduplicates and removes stale bells and counts", async () => {
    const db = getDb();
    const owner = await createUser();
    const next = await createUser();
    await db.update(users).set({ preferences: { timeZone: "Europe/Berlin" } });
    const [org] = await db.insert(organizations).values({ name: "Garden", ownerId: owner.id }).returning();
    const record = { entityType: "organization" as const, entityId: org!.id };
    const ctx = contextFor(owner);
    await saveFollowUp(ctx, record, { revision: null, value });
    await remindDue(new Date("2026-03-29T06:59:00Z"));
    expect((await unreadCount(ctx)).unreadCount).toBe(0);
    await Promise.all([remindDue(after), remindDue(after)]);
    const list = await listNotifications(ctx, {});
    expect(list.items).toMatchObject([
      { title: value.action, entity: { id: org!.id, type: "organization" } },
    ]);
    expect(list.unreadCount).toBe(1);
    await db.update(organizations).set({ ownerId: next.id });
    expect((await myFollowUps(ctx)).items).toHaveLength(0);
    expect((await listNotifications(ctx, {})).items).toEqual([]);
    expect(await markRead(ctx, { all: true })).toEqual({ updated: 0, unreadCount: 0 });
    await remindDue(after);
    const other = contextFor(next);
    expect((await unreadCount(other)).unreadCount).toBe(1);
    const item = (await myFollowUps(other)).items[0]!;
    await saveFollowUp(other, record, { revision: item.revision, value: null });
    await remindDue(after);
    expect((await unreadCount(other)).unreadCount).toBe(0);
    expect(await db.select().from(notifications)).toHaveLength(2);
  });
  it("skips completed, deleted, unowned and opted-out records", async () => {
    const db = getDb();
    const owner = await createUser();
    await db.update(users).set({ preferences: { timeZone: "Europe/Berlin" } });
    const ctx = contextFor(owner);
    for (const name of ["done", "deleted", "unowned", "silent"]) {
      const [contact] = await db.insert(contacts).values({ lastName: name, ownerId: owner.id }).returning();
      const record = { entityType: "contact" as const, entityId: contact!.id };
      await saveFollowUp(ctx, record, { revision: null, value: { ...value, remind: name !== "silent" } });
      if (name === "done")
        await saveFollowUp(ctx, record, {
          revision: (await myFollowUps(ctx)).items[0]!.revision,
          value: null,
        });
      if (name === "deleted")
        await db.update(contacts).set({ deletedAt: new Date() }).where(eq(contacts.id, record.entityId));
      if (name === "unowned")
        await db.update(contacts).set({ ownerId: null }).where(eq(contacts.id, record.entityId));
    }
    await remindDue(after);
    expect(await db.select().from(notifications)).toEqual([]);
    expect((await myFollowUps(ctx)).items.map((item) => item.label)).toEqual(["silent"]);
  });
});
