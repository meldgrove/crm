import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { getDb } from "../../db/client";
import {
  activities,
  auditLog,
  customFieldDefinitions,
  eventEmailSchedules,
  teams,
  users,
} from "../../db/schema";
import { createApiKey, createTeam, request, resetDatabase } from "../../test/helpers";
import { createEvent, inDays, session, subscribeAll, webhookTopics } from "./test-support";

describe("events API", () => {
  beforeEach(resetDatabase);

  it("creates, reads, changes and deletes an event with audit, timeline and webhooks", async () => {
    await subscribeAll();
    const { user, cookie } = await session({ name: "Mia Member" });
    const created = await request("POST", "/api/v1/events", {
      cookie,
      body: {
        title: "  Sommerfest: Gärten & Höfe ",
        startAt: "2027-06-12T12:00:00.000Z",
        endAt: "2027-06-12T16:00:00.000Z",
        timeZone: "Europe/Vienna",
        description:
          '<p>Bring <strong>food</strong></p><script>alert(1)</script><a href="javascript:x">x</a>',
        capacity: 30,
        tags: ["Garden"],
      },
    });
    expect(created.status).toBe(200);
    expect(created.body).toMatchObject({
      title: "Sommerfest: Gärten & Höfe",
      slug: "sommerfest-garten-hofe",
      status: "draft",
      timeZone: "Europe/Vienna",
      locale: "en",
      capacity: 30,
      placesTaken: 0,
      placesLeft: 30,
      registrationState: "draft",
      owner: { id: user.id, label: "Mia Member" },
      access: "manage",
      tags: ["Garden"],
      sessions: [],
      registrationFields: [],
    });
    expect(created.body.description).toBe("<p>Bring <strong>food</strong></p><a>x</a>");
    expect(created.body.publicUrl).toBe("http://localhost:3000/public/events/sommerfest-garten-hofe");
    const id = created.body.id as string;

    const changed = await request("PATCH", `/api/v1/events/${id}`, {
      cookie,
      body: { version: 1, locationName: "Community hall", capacity: 40 },
    });
    expect(changed.status).toBe(200);
    expect(changed.body).toMatchObject({ version: 2, locationName: "Community hall", capacity: 40 });

    const stale = await request("PATCH", `/api/v1/events/${id}`, {
      cookie,
      body: { version: 1, capacity: 5 },
    });
    expect(stale.status).toBe(409);

    const list = await request("GET", "/api/v1/events?q=sommerfest&columns=title,placesTaken,capacity", {
      cookie,
    });
    expect(list.body.total).toBe(1);
    expect(list.body.items[0].values).toMatchObject({
      title: "Sommerfest: Gärten & Höfe",
      placesTaken: 0,
      capacity: 40,
    });

    const removed = await request("DELETE", `/api/v1/events/${id}`, { cookie });
    expect(removed.status).toBe(200);
    expect((await request("GET", `/api/v1/events/${id}`, { cookie })).status).toBe(404);
    expect(await webhookTopics()).toEqual(["event.created", "event.updated", "event.deleted"]);

    const audits = await getDb().select().from(auditLog).where(eq(auditLog.entityId, id));
    expect(audits.map((entry) => entry.action).sort()).toEqual(["create", "delete", "update"]);
    const timeline = await getDb().select().from(activities).where(eq(activities.entityId, id));
    expect(timeline.map((entry) => entry.title)).toContain("Event created");
  });

  it("derives unique slugs, validates given ones and keeps them unique among active events", async () => {
    const { cookie } = await session();
    const first = await createEvent(cookie, { title: "Repair café" });
    const second = await createEvent(cookie, { title: "Repair Café!" });
    const third = await createEvent(cookie, { title: "Repair cafe" });
    expect([first.slug, second.slug, third.slug]).toEqual(["repair-cafe", "repair-cafe-2", "repair-cafe-3"]);

    const taken = await request("POST", "/api/v1/events", {
      cookie,
      body: { title: "Other", slug: "repair-cafe", startAt: inDays(3) },
    });
    expect(taken.status).toBe(409);
    expect(taken.body.error.fields.slug).toEqual(["Another event uses this address"]);
    for (const slug of ["Has Spaces", "trailing-", "confirm", "a--b"]) {
      const invalid = await request("POST", "/api/v1/events", {
        cookie,
        body: { title: "Other", slug, startAt: inDays(3) },
      });
      expect(invalid.status, slug).toBe(422);
    }
    const renamed = await request("PATCH", `/api/v1/events/${third.id}`, {
      cookie,
      body: { slug: "repair-cafe-2" },
    });
    expect(renamed.status).toBe(409);

    // A deleted event frees its slug; restoring it picks a free variant.
    await request("DELETE", `/api/v1/events/${first.id}`, { cookie });
    const reuse = await createEvent(cookie, { title: "Repair café" });
    expect(reuse.slug).toBe("repair-cafe");
    const admin = await session({ role: "admin" });
    const restored = await request("POST", `/api/v1/events/${first.id}/restore`, { cookie: admin.cookie });
    expect(restored.status).toBe(200);
    expect(restored.body.slug).toBe("repair-cafe-4");
  });

  it("checks dates, time zones and URLs", async () => {
    const { cookie } = await session();
    const backwards = await request("POST", "/api/v1/events", {
      cookie,
      body: { title: "Late", startAt: "2027-01-02T10:00:00Z", endAt: "2027-01-02T09:00:00Z" },
    });
    expect(backwards.status).toBe(422);
    expect(backwards.body.error.fields.endAt).toBeDefined();
    const zone = await request("POST", "/api/v1/events", {
      cookie,
      body: { title: "Zone", startAt: inDays(1), timeZone: "Mars/Olympus" },
    });
    expect(zone.body.error.fields.timeZone).toBeDefined();
    const url = await request("POST", "/api/v1/events", {
      cookie,
      body: { title: "Online", startAt: inDays(1), onlineUrl: "ftp://example.org/x" },
    });
    expect(url.status).toBe(422);
  });

  it("publishes, cancels (stopping pending reminders) and completes", async () => {
    const { cookie } = await session();
    const event = await createEvent(cookie);
    const published = await request("POST", `/api/v1/events/${event.id}/publish`, { cookie, body: {} });
    expect(published.body).toMatchObject({ status: "published", registrationState: "open" });
    await getDb()
      .insert(eventEmailSchedules)
      .values([
        {
          eventId: event.id,
          kind: "reminder",
          subject: "Soon",
          bodyHtml: "<p>x</p>",
          scheduledAt: new Date(inDays(5)),
          audience: { statuses: ["registered"] },
        },
        {
          eventId: event.id,
          kind: "followup",
          subject: "Thanks",
          bodyHtml: "<p>x</p>",
          scheduledAt: new Date(inDays(12)),
          audience: { statuses: ["attended"] },
        },
      ]);
    const cancelled = await request("POST", `/api/v1/events/${event.id}/cancel`, { cookie, body: {} });
    expect(cancelled.body).toMatchObject({ status: "cancelled", registrationState: "cancelled" });
    const schedules = await getDb()
      .select()
      .from(eventEmailSchedules)
      .where(eq(eventEmailSchedules.eventId, event.id));
    expect(Object.fromEntries(schedules.map((row) => [row.kind, row.status]))).toEqual({
      reminder: "cancelled",
      followup: "pending",
    });
    const completed = await request("POST", `/api/v1/events/${event.id}/complete`, { cookie, body: {} });
    expect(completed.body.status).toBe("completed");
    const draft = await request("POST", `/api/v1/events/${event.id}/unpublish`, {
      cookie,
      body: { version: 1 },
    });
    expect(draft.status).toBe(409);
  });

  it("clones an event with sessions and questions as a new draft, moved to a new date", async () => {
    const { user, cookie } = await session();
    const event = await createEvent(cookie, {
      title: "Workshop",
      startAt: "2027-03-01T09:00:00.000Z",
      registrationDeadline: "2027-02-25T09:00:00.000Z",
    });
    await request("POST", `/api/v1/events/${event.id}/publish`, { cookie, body: {} });
    await request("POST", `/api/v1/events/${event.id}/sessions`, {
      cookie,
      body: { title: "Welcome", startAt: "2027-03-01T09:30:00.000Z" },
    });
    await request("POST", `/api/v1/events/${event.id}/registration-fields`, {
      cookie,
      body: { label: "Dietary needs", type: "text" },
    });
    const copy = await request("POST", `/api/v1/events/${event.id}/clone`, {
      cookie,
      body: { startAt: "2027-04-01T09:00:00.000Z" },
    });
    expect(copy.status).toBe(200);
    expect(copy.body).toMatchObject({
      title: "Workshop (copy)",
      slug: "workshop-copy",
      status: "draft",
      startAt: "2027-04-01T09:00:00.000Z",
      registrationDeadline: "2027-03-28T09:00:00.000Z",
      owner: { id: user.id },
    });
    expect(copy.body.sessions[0]).toMatchObject({ title: "Welcome", startAt: "2027-04-01T09:30:00.000Z" });
    expect(copy.body.registrationFields[0]).toMatchObject({ key: "dietary_needs", label: "Dietary needs" });
  });

  it("checks a copy's owner, team and custom values as on create", async () => {
    const team = await createTeam("Volunteers");
    const { user, cookie } = await session({ teams: [{ id: team.id }] });
    await getDb()
      .insert(customFieldDefinitions)
      .values([
        { entityType: "event", key: "budget", label: "Budget", type: "number" },
        {
          entityType: "event",
          key: "series",
          label: "Series",
          type: "select",
          options: [
            { value: "spring", label: "Spring", color: "green", archived: false },
            { value: "autumn", label: "Autumn", color: "amber", archived: false },
          ],
        },
        { entityType: "event", key: "legacy", label: "Legacy", type: "text" },
      ]);
    const event = await createEvent(cookie, {
      teamId: team.id,
      customFields: { budget: 500, series: "spring", legacy: "kept" },
    });
    const clone = (token?: string) =>
      request("POST", `/api/v1/events/${event.id}/clone`, token ? { token, body: {} } : { cookie, body: {} });

    // Values the event holds of an archived field or option are copied.
    await getDb()
      .update(customFieldDefinitions)
      .set({ isArchived: true })
      .where(eq(customFieldDefinitions.key, "legacy"));
    await getDb()
      .update(customFieldDefinitions)
      .set({
        options: [
          { value: "spring", label: "Spring", color: "green", archived: true },
          { value: "autumn", label: "Autumn", color: "amber", archived: false },
        ],
      })
      .where(eq(customFieldDefinitions.key, "series"));
    const copy = await clone();
    expect(copy.status).toBe(200);
    expect(copy.body.customFields).toEqual({ budget: 500, series: "spring", legacy: "kept" });

    // A field that became required, or a value that no longer passes its rules, stops the copy.
    await getDb()
      .update(customFieldDefinitions)
      .set({ validation: { max: 100 } })
      .where(eq(customFieldDefinitions.key, "budget"));
    const invalid = await clone();
    expect(invalid.status).toBe(422);
    expect(invalid.body.error).toMatchObject({
      message: "Can't copy the event: Budget: At most 100",
      fields: { "customFields.budget": ["At most 100"] },
    });
    await getDb().insert(customFieldDefinitions).values({
      entityType: "event",
      key: "venue_code",
      label: "Venue code",
      type: "text",
      isRequired: true,
    });
    await getDb()
      .update(customFieldDefinitions)
      .set({ validation: {} })
      .where(eq(customFieldDefinitions.key, "budget"));
    const missing = await clone();
    expect(missing.status).toBe(422);
    expect(missing.body.error).toMatchObject({
      message: "Can't copy the event: Venue code is required",
      fields: { "customFields.venue_code": ["Venue code is required"] },
    });
    await getDb().delete(customFieldDefinitions).where(eq(customFieldDefinitions.key, "venue_code"));

    // An archived team is not copied onto a new event.
    await getDb().update(teams).set({ archivedAt: new Date() }).where(eq(teams.id, team.id));
    const archived = await clone();
    expect(archived.status).toBe(422);
    expect(archived.body.error).toMatchObject({
      message: "Can't copy the event: Choose a team that is not archived",
      fields: { teamId: ["Choose a team that is not archived"] },
    });
    await getDb().update(teams).set({ archivedAt: null }).where(eq(teams.id, team.id));

    // An API key's copy keeps the owner, who must still be active.
    const { token } = await createApiKey({ role: "admin", scopes: ["events:read", "events:write"] });
    expect((await clone(token)).body.owner).toMatchObject({ id: user.id });
    await getDb().update(users).set({ isActive: false }).where(eq(users.id, user.id));
    const inactive = await clone(token);
    expect(inactive.status).toBe(422);
    expect(inactive.body.error.fields).toEqual({ ownerId: ["Choose an active user"] });
  });

  it("counts session and question changes as event edits (version)", async () => {
    const { cookie } = await session();
    const event = await createEvent(cookie);
    const base = `/api/v1/events/${event.id}`;
    const version = async () => (await request("GET", base, { cookie })).body.version as number;
    const staleEdit = (from: number) =>
      request("PATCH", base, { cookie, body: { version: from, capacity: 10 } });

    const added = await request("POST", `${base}/sessions`, {
      cookie,
      body: { title: "Welcome", startAt: inDays(10) },
    });
    expect(added.status).toBe(200);
    expect(await version()).toBe(2);
    expect((await staleEdit(1)).status).toBe(409);
    await request("PATCH", `${base}/sessions/${added.body.id}`, { cookie, body: { title: "Hello" } });
    await request("POST", `${base}/registration-fields`, { cookie, body: { label: "Diet", type: "text" } });
    expect(await version()).toBe(4);
    expect((await staleEdit(3)).status).toBe(409);
    expect((await staleEdit(4)).status).toBe(200);
  });

  it("manages sessions and questions with permanent keys and ordering", async () => {
    const { cookie } = await session();
    const event = await createEvent(cookie);
    const base = `/api/v1/events/${event.id}`;
    const a = await request("POST", `${base}/sessions`, {
      cookie,
      body: { title: "A", startAt: inDays(10) },
    });
    const b = await request("POST", `${base}/sessions`, {
      cookie,
      body: { title: "B", startAt: inDays(10) },
    });
    const reordered = await request("POST", `${base}/sessions/order`, {
      cookie,
      body: { ids: [b.body.id, a.body.id] },
    });
    expect(reordered.body.items.map((item: { title: string }) => item.title)).toEqual(["B", "A"]);
    const partial = await request("POST", `${base}/sessions/order`, { cookie, body: { ids: [a.body.id] } });
    expect(partial.status).toBe(422);
    const backwards = await request("PATCH", `${base}/sessions/${a.body.id}`, {
      cookie,
      body: { endAt: inDays(9) },
    });
    expect(backwards.status).toBe(422);
    expect((await request("DELETE", `${base}/sessions/${b.body.id}`, { cookie })).status).toBe(200);

    const size = await request("POST", `${base}/registration-fields`, {
      cookie,
      body: {
        label: "T-shirt size",
        type: "select",
        options: [{ value: "m", label: "M" }],
        isRequired: true,
      },
    });
    expect(size.body).toMatchObject({ key: "t_shirt_size", type: "select", isRequired: true });
    const again = await request("POST", `${base}/registration-fields`, {
      cookie,
      body: { label: "T-shirt size", type: "text" },
    });
    expect(again.body.key).toBe("t_shirt_size_2");
    const reserved = await request("POST", `${base}/registration-fields`, {
      cookie,
      body: { key: "email", label: "Email", type: "text" },
    });
    expect(reserved.status).toBe(422);
    const noOptions = await request("POST", `${base}/registration-fields`, {
      cookie,
      body: { label: "Pick", type: "select" },
    });
    expect(noOptions.status).toBe(422);
    const renamed = await request("PATCH", `${base}/registration-fields/${size.body.id}`, {
      cookie,
      body: { label: "Shirt size", key: "shirt" },
    });
    expect(renamed.body).toMatchObject({ key: "t_shirt_size", label: "Shirt size" });
    const ordered = await request("POST", `${base}/registration-fields/order`, {
      cookie,
      body: { ids: [again.body.id, size.body.id] },
    });
    expect(ordered.body.items.map((item: { key: string }) => item.key)).toEqual([
      "t_shirt_size_2",
      "t_shirt_size",
    ]);
    const detail = await request("GET", base, { cookie });
    expect(detail.body.sessions).toHaveLength(1);
    expect(detail.body.registrationFields.map((item: { key: string }) => item.key)).toEqual([
      "t_shirt_size_2",
      "t_shirt_size",
    ]);
  });

  it("enforces access, roles and API key scopes", async () => {
    const team = await createTeam();
    const owner = await session();
    const teammate = await session({ teams: [{ id: team.id }] });
    const outsider = await session();
    const viewer = await session({ role: "viewer", teams: [{ id: team.id }] });
    const event = await createEvent(owner.cookie, { teamId: team.id });

    expect((await request("GET", `/api/v1/events/${event.id}`, { cookie: outsider.cookie })).status).toBe(
      404,
    );
    const teamRead = await request("GET", `/api/v1/events/${event.id}`, { cookie: teammate.cookie });
    expect(teamRead.body.access).toBe("write");
    expect(
      (
        await request("PATCH", `/api/v1/events/${event.id}`, {
          cookie: teammate.cookie,
          body: { capacity: 3 },
        })
      ).status,
    ).toBe(200);
    expect((await request("DELETE", `/api/v1/events/${event.id}`, { cookie: teammate.cookie })).status).toBe(
      403,
    );
    expect(
      (await request("PATCH", `/api/v1/events/${event.id}`, { cookie: viewer.cookie, body: { capacity: 4 } }))
        .status,
    ).toBe(403);
    const list = await request("GET", "/api/v1/events", { cookie: outsider.cookie });
    expect(list.body.total).toBe(0);

    const readOnly = await createApiKey({ role: "admin", scopes: ["events:read"] });
    expect((await request("GET", `/api/v1/events/${event.id}`, { token: readOnly.token })).status).toBe(200);
    const denied = await request("POST", "/api/v1/events", {
      token: readOnly.token,
      body: { title: "X", startAt: inDays(1) },
    });
    expect(denied.status).toBe(403);
    const noScope = await createApiKey({ role: "admin", scopes: ["contacts:read"] });
    expect((await request("GET", "/api/v1/events", { token: noScope.token })).status).toBe(403);
  });

  it("exports the list as CSV with computed columns", async () => {
    const { cookie } = await session();
    await createEvent(cookie, { title: "=Danger", capacity: 10 });
    const response = await request("POST", "/api/v1/events/export", {
      cookie,
      body: { columns: ["title", "capacity", "placesTaken", "placesLeft"] },
    });
    expect(response.status).toBe(200);
    expect(response.body).toContain("Title,Capacity,Places taken,Places left");
    expect(response.body).toContain("'=Danger,10,0,10");
  });

  it("offers the event fields in the catalog", async () => {
    const { cookie } = await session();
    const catalog = await request("GET", "/api/v1/metadata/event/fields", { cookie });
    expect(catalog.status).toBe(200);
    const keys = catalog.body.fields.map((field: { key: string }) => field.key);
    expect(keys[0]).toBe("title");
    expect(keys).toEqual(
      expect.arrayContaining(["startAt", "status", "placesTaken", "registrationCount", "ownerId"]),
    );
  });

  it("describes its endpoints in the OpenAPI document", async () => {
    const response = await request("GET", "/api/v1/openapi.json");
    expect(response.status).toBe(200);
    const paths = Object.keys(response.body.paths);
    for (const path of [
      "/events",
      "/events/{id}/publish",
      "/events/{id}/clone",
      "/events/{id}/sessions/order",
      "/events/{id}/registration-fields/{fieldId}",
      "/events/{id}/registrations/export",
      "/registrations/{id}/check-in",
      "/events/{id}/invite",
      "/event-emails/{id}/cancel",
      "/events/{id}/report",
    ]) {
      expect(paths, path).toContain(path);
    }
    expect(response.body.components.schemas.Event).toBeDefined();
  });
});
