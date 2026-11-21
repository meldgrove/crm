import { beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import type { Actor } from "@crm/shared/attribution";
import { getDb } from "../../db/client";
import {
  activities,
  auditLog,
  contactOrganizations,
  contacts,
  events,
  objectGrants,
  organizations,
  webhookDeliveries,
  webhookSubscriptions,
} from "../../db/schema";
import { addActivity } from "../../core/activities";
import { contextFor, createApiKey, createTeam, createUser, request, resetDatabase } from "../../test/helpers";
import { createActivity, deleteActivity, listTimeline, updateActivity } from "./service";

const system: Actor = { kind: "system", id: null, label: "Test" };

async function contact(values: Partial<typeof contacts.$inferInsert> = {}) {
  const [row] = await getDb()
    .insert(contacts)
    .values({ firstName: "Ada", lastName: "Example", ...values })
    .returning();
  return row!;
}

async function organization(values: Partial<typeof organizations.$inferInsert> = {}) {
  const [row] = await getDb()
    .insert(organizations)
    .values({ name: "Example Association", ...values })
    .returning();
  return row!;
}

async function grant(
  entityType: string,
  entityId: string,
  principalType: "user" | "team" | "api_key",
  principalId: string | null,
  level: "read" | "write" | "manage",
) {
  await getDb().insert(objectGrants).values({ entityType, entityId, principalType, principalId, level });
}

function minutesAgo(minutes: number) {
  return new Date(Date.now() - minutes * 60_000);
}

describe("activity timeline", () => {
  beforeEach(resetDatabase);

  it("answers 404 without read access and lists entries newest first with it", async () => {
    const owner = await createUser();
    const outsider = await createUser();
    const record = await contact({ ownerId: owner.id });
    await addActivity(getDb(), {
      entityType: "contact",
      entityId: record.id,
      type: "system",
      title: "Older",
      occurredAt: minutesAgo(10),
      actor: system,
    });
    await addActivity(getDb(), {
      entityType: "contact",
      entityId: record.id,
      type: "email",
      title: "Newer",
      related: { type: "email", id: crypto.randomUUID() },
      occurredAt: minutesAgo(1),
      actor: system,
    });

    const query = { entityType: "contact" as const, entityId: record.id };
    await expect(listTimeline(contextFor(outsider), query)).rejects.toMatchObject({ status: 404 });
    const page = await listTimeline(contextFor(owner), query);
    expect(page.items.map((item) => item.title)).toEqual(["Newer", "Older"]);
    expect(page.items[0]).toMatchObject({ type: "email", related: { type: "email" }, canEdit: false });
    expect(page.nextCursor).toBeNull();

    const key = await createApiKey();
    const path = `/api/v1/activities?entityType=contact&entityId=${record.id}`;
    expect((await request("GET", path, { token: key.token })).status).toBe(404);
    await grant("contact", record.id, "api_key", key.principal.id, "read");
    const response = await request("GET", path, { token: key.token });
    expect(response.status).toBe(200);
    expect(response.body.items).toHaveLength(2);

    const unscoped = await createApiKey({ scopes: ["contacts:read"] });
    await grant("contact", record.id, "api_key", unscoped.principal.id, "read");
    expect((await request("GET", path, { token: unscoped.token })).status).toBe(403);
    // Deleted records have no timeline.
    await getDb().update(contacts).set({ deletedAt: new Date() }).where(eq(contacts.id, record.id));
    await expect(listTimeline(contextFor(owner), query)).rejects.toMatchObject({ status: 404 });
  });

  it("pages with a keyset cursor and filters by type", async () => {
    const owner = await createUser();
    const record = await contact({ ownerId: owner.id });
    const same = minutesAgo(500);
    for (let index = 0; index < 35; index++) {
      await addActivity(getDb(), {
        entityType: "contact",
        entityId: record.id,
        type: index % 5 === 0 ? "call" : "note",
        title: `Entry ${index}`,
        // Five entries share one timestamp: the id breaks the tie.
        occurredAt: index < 5 ? same : minutesAgo(index),
        actor: system,
      });
    }
    const ctx = contextFor(owner);
    const query = { entityType: "contact" as const, entityId: record.id };
    const first = await listTimeline(ctx, query);
    expect(first.items).toHaveLength(30);
    expect(first.nextCursor).toEqual(expect.any(String));
    const second = await listTimeline(ctx, { ...query, cursor: first.nextCursor! });
    expect(second.items).toHaveLength(5);
    expect(second.nextCursor).toBeNull();
    const all = [...first.items, ...second.items];
    expect(new Set(all.map((item) => item.id)).size).toBe(35);
    const times = all.map((item) => new Date(item.occurredAt).getTime());
    expect([...times].sort((a, b) => b - a)).toEqual(times);

    const calls = await listTimeline(ctx, { ...query, types: "call,unknown" });
    expect(calls.items).toHaveLength(7);
    expect(calls.items.every((item) => item.type === "call")).toBe(true);

    const key = await createApiKey();
    await grant("contact", record.id, "api_key", key.principal.id, "read");
    const invalid = await request(
      "GET",
      `/api/v1/activities?entityType=contact&entityId=${record.id}&cursor=nonsense`,
      { token: key.token },
    );
    expect(invalid.status).toBe(422);
    const viaHttp = await request(
      "GET",
      `/api/v1/activities?entityType=contact&entityId=${record.id}&cursor=${encodeURIComponent(first.nextCursor!)}`,
      { token: key.token },
    );
    expect(viaHttp.body.items.map((item: { id: string }) => item.id)).toEqual(
      second.items.map((item) => item.id),
    );
  });

  it("adds entries of linked contacts the principal can read to an organization's timeline", async () => {
    const ada = await createUser();
    const bob = await createUser();
    const org = await organization({ ownerId: ada.id });
    const readable = await contact({ firstName: "Grace", lastName: "Linked", ownerId: ada.id });
    const hidden = await contact({ firstName: "Hidden", lastName: "Person", ownerId: bob.id });
    const unlinked = await contact({ firstName: "Not", lastName: "Linked", ownerId: ada.id });
    await getDb()
      .insert(contactOrganizations)
      .values([
        { contactId: readable.id, organizationId: org.id },
        { contactId: hidden.id, organizationId: org.id },
      ]);
    const add = (entityType: string, entityId: string, title: string, minutes: number) =>
      addActivity(getDb(), {
        entityType,
        entityId,
        type: "note",
        title,
        occurredAt: minutesAgo(minutes),
        actor: { kind: "user", id: ada.id, label: ada.name },
      });
    await add("organization", org.id, "Org note", 3);
    await add("contact", readable.id, "Readable note", 2);
    await add("contact", hidden.id, "Hidden note", 1);
    await add("contact", unlinked.id, "Unlinked note", 1);

    const ctx = contextFor(ada);
    const plain = await listTimeline(ctx, { entityType: "organization", entityId: org.id });
    expect(plain.items.map((item) => item.title)).toEqual(["Org note"]);
    const merged = await listTimeline(ctx, {
      entityType: "organization",
      entityId: org.id,
      include: "contacts",
    });
    expect(merged.items.map((item) => item.title)).toEqual(["Readable note", "Org note"]);
    expect(merged.items[0]).toMatchObject({
      entityType: "contact",
      entityId: readable.id,
      entityLabel: "Grace Linked",
      canEdit: true,
    });
    expect(merged.items[1]).toMatchObject({ entityLabel: null, canEdit: true });

    // An administrator reads every linked contact.
    const admin = await createUser({ role: "admin" });
    const everything = await listTimeline(contextFor(admin), {
      entityType: "organization",
      entityId: org.id,
      include: "contacts",
    });
    expect(everything.items.map((item) => item.title)).toEqual(["Hidden note", "Readable note", "Org note"]);

    // An API key sees the linked contacts only with contacts:read.
    for (const [scopes, titles] of [
      [["activities:read"], ["Org note"]],
      [
        ["activities:read", "contacts:read"],
        ["Readable note", "Org note"],
      ],
    ] as const) {
      const key = await createApiKey({ scopes: [...scopes] });
      await grant("organization", org.id, "api_key", key.principal.id, "read");
      await grant("contact", readable.id, "api_key", key.principal.id, "read");
      const listed = await listTimeline(contextFor(key.principal), {
        entityType: "organization",
        entityId: org.id,
        include: "contacts",
      });
      expect(listed.items.map((item) => item.title)).toEqual(titles);
    }
  });

  it("hides entries whose related record the principal cannot read", async () => {
    const ada = await createUser();
    const bob = await createUser();
    const record = await contact({ ownerId: ada.id });
    const [event] = await getDb()
      .insert(events)
      .values({
        title: "Private workshop",
        slug: "private-workshop",
        startAt: new Date(),
        timeZone: "UTC",
        ownerId: bob.id,
      })
      .returning();
    await addActivity(getDb(), {
      entityType: "contact",
      entityId: record.id,
      type: "registration",
      title: "Private workshop",
      related: { type: "event", id: event!.id },
      actor: system,
    });
    const query = { entityType: "contact" as const, entityId: record.id };
    expect((await listTimeline(contextFor(ada), query)).items).toHaveLength(0);
    await grant("event", event!.id, "user", ada.id, "read");
    expect((await listTimeline(contextFor(ada), query)).items).toHaveLength(1);
  });
});

describe("activities API description", () => {
  it("documents the activity and notification endpoints in OpenAPI", async () => {
    const response = await request("GET", "/api/v1/openapi.json");
    expect(response.status).toBe(200);
    expect(Object.keys(response.body.paths)).toEqual(
      expect.arrayContaining([
        "/activities",
        "/activities/{id}",
        "/notifications",
        "/notifications/unread-count",
        "/notifications/read",
      ]),
    );
  });
});

describe("manual activities", () => {
  beforeEach(resetDatabase);

  it("adds notes with write access, audits them and emits activity.created", async () => {
    const owner = await createUser();
    const viewer = await createUser({ role: "viewer" });
    const outsider = await createUser();
    const record = await contact({ ownerId: owner.id });
    await grant("contact", record.id, "user", viewer.id, "write");
    const [subscription] = await getDb()
      .insert(webhookSubscriptions)
      .values({
        name: "Automation",
        url: "https://hooks.example.org/crm",
        secretEncrypted: "x",
        topics: ["activity.created"],
      })
      .returning();

    const input = {
      entityType: "contact" as const,
      entityId: record.id,
      type: "call" as const,
      title: "  Called about the newsletter  ",
      body: "Wants the German edition.",
      occurredAt: "2026-11-02T09:30:00+01:00",
    };
    const created = await createActivity(contextFor(owner), input);
    expect(created).toMatchObject({
      type: "call",
      title: "Called about the newsletter",
      occurredAt: "2026-11-02T08:30:00.000Z",
      actor: { kind: "user", id: owner.id },
      canEdit: true,
    });
    const [entry] = await getDb()
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.entityType, "activity"), eq(auditLog.entityId, created.id)));
    expect(entry).toMatchObject({ action: "create", actorId: owner.id });
    const deliveries = await getDb()
      .select()
      .from(webhookDeliveries)
      .where(eq(webhookDeliveries.subscriptionId, subscription!.id));
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]!.topic).toBe("activity.created");
    expect(deliveries[0]!.payload).toMatchObject({ data: { id: created.id, type: "call" } });
    expect((deliveries[0]!.payload as { data: Record<string, unknown> }).data).not.toHaveProperty("canEdit");

    await expect(createActivity(contextFor(viewer), input)).rejects.toMatchObject({ status: 403 });
    await expect(createActivity(contextFor(outsider), input)).rejects.toMatchObject({ status: 404 });
    await expect(
      createActivity(contextFor(owner), { ...input, title: " ", body: null }),
    ).rejects.toMatchObject({ status: 422 });

    const readOnlyKey = await createApiKey({ scopes: ["activities:read"] });
    await grant("contact", record.id, "api_key", readOnlyKey.principal.id, "write");
    const denied = await request("POST", "/api/v1/activities", { token: readOnlyKey.token, body: input });
    expect(denied.status).toBe(403);
    const invalid = await request("POST", "/api/v1/activities", {
      token: readOnlyKey.token,
      body: { ...input, type: "email" },
    });
    expect(invalid.status).toBe(422);
  });

  it("lets the author or a manager of the record change and delete an entry", async () => {
    const team = await createTeam();
    const author = await createUser({ teams: [{ id: team.id }] });
    const colleague = await createUser({ teams: [{ id: team.id }] });
    const lead = await createUser({ teams: [{ id: team.id, role: "lead" }] });
    const record = await contact({ teamId: team.id });
    const note = await createActivity(contextFor(author), {
      entityType: "contact",
      entityId: record.id,
      type: "note",
      body: "First draft",
    });

    const query = { entityType: "contact" as const, entityId: record.id };
    expect((await listTimeline(contextFor(colleague), query)).items[0]!.canEdit).toBe(false);
    expect((await listTimeline(contextFor(lead), query)).items[0]!.canEdit).toBe(true);

    await expect(updateActivity(contextFor(colleague), note.id, { body: "Mine now" })).rejects.toMatchObject({
      status: 403,
    });
    expect(await updateActivity(contextFor(author), note.id, { body: "Second draft" })).toMatchObject({
      body: "Second draft",
    });
    expect(await updateActivity(contextFor(lead), note.id, { title: "Checked" })).toMatchObject({
      title: "Checked",
      body: "Second draft",
    });
    await expect(
      updateActivity(contextFor(author), note.id, { title: null, body: "" }),
    ).rejects.toMatchObject({
      status: 422,
    });
    const updates = await getDb()
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.entityId, note.id), eq(auditLog.action, "update")));
    expect(updates).toHaveLength(2);

    // System entries can't be changed, not even by a manager of the record.
    const systemId = await addActivity(getDb(), {
      entityType: "contact",
      entityId: record.id,
      type: "system",
      title: "Contact created",
      actor: system,
    });
    await expect(updateActivity(contextFor(lead), systemId, { title: "x" })).rejects.toMatchObject({
      status: 403,
    });

    await expect(deleteActivity(contextFor(colleague), note.id)).rejects.toMatchObject({ status: 403 });
    expect(await deleteActivity(contextFor(author), note.id)).toEqual({ ok: true });
    const [row] = await getDb().select().from(activities).where(eq(activities.id, note.id));
    expect(row!.deletedAt).not.toBeNull();
    expect((await listTimeline(contextFor(author), query)).items.map((item) => item.id)).toEqual([systemId]);
    await expect(updateActivity(contextFor(author), note.id, { body: "Back" })).rejects.toMatchObject({
      status: 404,
    });
  });

  it("serves create, change and delete over HTTP for API keys", async () => {
    const record = await contact();
    const key = await createApiKey();
    await grant("contact", record.id, "api_key", key.principal.id, "write");
    const created = await request("POST", "/api/v1/activities", {
      token: key.token,
      body: { entityType: "contact", entityId: record.id, type: "note", title: "From the integration" },
    });
    expect(created.status).toBe(200);
    expect(created.body).toMatchObject({ actor: { kind: "api_key", id: key.principal.id }, canEdit: true });
    const patched = await request("PATCH", `/api/v1/activities/${created.body.id}`, {
      token: key.token,
      body: { body: "With details" },
    });
    expect(patched.status).toBe(200);
    expect(patched.body).toMatchObject({ title: "From the integration", body: "With details" });

    const other = await createApiKey();
    await grant("contact", record.id, "api_key", other.principal.id, "write");
    expect(
      (await request("DELETE", `/api/v1/activities/${created.body.id}`, { token: other.token })).status,
    ).toBe(403);
    expect(
      (await request("DELETE", `/api/v1/activities/${created.body.id}`, { token: key.token })).status,
    ).toBe(200);
    expect(
      (await request("DELETE", `/api/v1/activities/${created.body.id}`, { token: key.token })).status,
    ).toBe(404);
  });
});
