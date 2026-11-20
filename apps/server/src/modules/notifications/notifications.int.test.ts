import { beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { getDb } from "../../db/client";
import { notifications, users } from "../../db/schema";
import { contextFor, createApiKey, createUser, request, resetDatabase, signIn } from "../../test/helpers";
import { notify, notifyOwnerChange } from "../../core/notify";
import { listNotifications, markRead, unreadCount } from "./service";

const entity = (id = crypto.randomUUID()) => ({ type: "contact", id });

describe("notify", () => {
  beforeEach(resetDatabase);

  it("skips deactivated people and duplicates within a minute", async () => {
    const ada = await createUser();
    const gone = await createUser();
    await getDb().update(users).set({ isActive: false }).where(eq(users.id, gone.id));
    const record = entity();

    expect(
      await notify(getDb(), { userId: gone.id, type: "owner_assigned", title: "X", entity: record }),
    ).toBeNull();
    expect(
      await notify(getDb(), {
        userId: crypto.randomUUID(),
        type: "owner_assigned",
        title: "X",
        entity: record,
      }),
    ).toBeNull();
    const first = await notify(getDb(), {
      userId: ada.id,
      type: "owner_assigned",
      title: "Grace",
      entity: record,
    });
    expect(first).toEqual(expect.any(String));
    expect(
      await notify(getDb(), { userId: ada.id, type: "owner_assigned", title: "Grace", entity: record }),
    ).toBeNull();
    // Another record, another type, or a minute later: new notifications.
    expect(
      await notify(getDb(), { userId: ada.id, type: "owner_assigned", title: "Bob", entity: entity() }),
    ).not.toBeNull();
    expect(
      await notify(getDb(), { userId: ada.id, type: "mention", title: "Grace", entity: record }),
    ).not.toBeNull();
    await getDb()
      .update(notifications)
      .set({ createdAt: sql`now() - interval '2 minutes'` })
      .where(eq(notifications.id, first!));
    expect(
      await notify(getDb(), { userId: ada.id, type: "owner_assigned", title: "Grace", entity: record }),
    ).not.toBeNull();
    // Without an entity, the duplicate check compares type and person.
    expect(await notify(getDb(), { userId: ada.id, type: "export_ready", title: "Export" })).not.toBeNull();
    expect(await notify(getDb(), { userId: ada.id, type: "export_ready", title: "Export" })).toBeNull();
  });

  it("notifies the new owner when someone else assigns a record", async () => {
    const ada = await createUser();
    const bob = await createUser();
    const record = entity();
    const change = { entityType: record.type, entityId: record.id, title: "Grace Example" };

    expect(
      await notifyOwnerChange(getDb(), contextFor(ada), {
        ...change,
        previousOwnerId: bob.id,
        newOwnerId: bob.id,
      }),
    ).toBeNull();
    expect(
      await notifyOwnerChange(getDb(), contextFor(ada), {
        ...change,
        previousOwnerId: bob.id,
        newOwnerId: null,
      }),
    ).toBeNull();
    expect(
      await notifyOwnerChange(getDb(), contextFor(ada), {
        ...change,
        previousOwnerId: bob.id,
        newOwnerId: ada.id,
      }),
    ).toBeNull();
    const id = await notifyOwnerChange(getDb(), contextFor(ada), {
      ...change,
      previousOwnerId: null,
      newOwnerId: bob.id,
    });
    expect(id).toEqual(expect.any(String));
    const list = await listNotifications(contextFor(bob), {});
    expect(list.items).toEqual([
      expect.objectContaining({
        type: "owner_assigned",
        title: "Grace Example",
        entity: { type: "contact", id: record.id },
        readAt: null,
      }),
    ]);
  });
});

describe("notification endpoints", () => {
  beforeEach(resetDatabase);

  it("lists my notifications newest first in pages and marks them read", async () => {
    const ada = await createUser();
    const bob = await createUser();
    for (let index = 0; index < 25; index++) {
      await getDb()
        .insert(notifications)
        .values({
          userId: ada.id,
          type: "owner_assigned",
          title: `Record ${index}`,
          createdAt: new Date(Date.now() - (25 - index) * 1000),
        });
    }
    const [foreign] = await getDb()
      .insert(notifications)
      .values({ userId: bob.id, type: "owner_assigned", title: "Bob's" })
      .returning();

    const ctx = contextFor(ada);
    const first = await listNotifications(ctx, {});
    expect(first.items).toHaveLength(20);
    expect(first.items[0]!.title).toBe("Record 24");
    expect(first.unreadCount).toBe(25);
    const second = await listNotifications(ctx, { cursor: first.nextCursor! });
    expect(second.items.map((item) => item.title)).toEqual([
      "Record 4",
      "Record 3",
      "Record 2",
      "Record 1",
      "Record 0",
    ]);
    expect(second.nextCursor).toBeNull();

    const marked = await markRead(ctx, { ids: [first.items[0]!.id, first.items[1]!.id, foreign!.id] });
    expect(marked).toEqual({ updated: 2, unreadCount: 23 });
    const unread = await listNotifications(ctx, { unread: "true", limit: 100 });
    expect(unread.items).toHaveLength(23);
    expect(unread.items.some((item) => item.id === first.items[0]!.id)).toBe(false);
    expect(await markRead(ctx, { all: true })).toEqual({ updated: 23, unreadCount: 0 });
    expect(await unreadCount(contextFor(bob))).toEqual({ unreadCount: 1 });
  });

  it("serves the signed-in person over HTTP and refuses API keys", async () => {
    const ada = await createUser({ password: "correct horse battery staple" });
    await notify(getDb(), { userId: ada.id, type: "owner_assigned", title: "Grace", entity: entity() });
    const cookie = await signIn(ada.email, "correct horse battery staple");

    const count = await request("GET", "/api/v1/notifications/unread-count", { cookie });
    expect(count.status).toBe(200);
    expect(count.body).toEqual({ unreadCount: 1 });
    const list = await request("GET", "/api/v1/notifications?unread=true", { cookie });
    expect(list.body.items).toHaveLength(1);
    const read = await request("POST", "/api/v1/notifications/read", { cookie, body: { all: true } });
    expect(read.body).toEqual({ updated: 1, unreadCount: 0 });
    const empty = await request("POST", "/api/v1/notifications/read", { cookie, body: { ids: [] } });
    expect(empty.status).toBe(422);

    const key = await createApiKey();
    expect((await request("GET", "/api/v1/notifications", { token: key.token })).status).toBe(403);
  });
});
