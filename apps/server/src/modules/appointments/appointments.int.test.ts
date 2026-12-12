import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "../../db/client";
import {
  activities,
  appointmentArchive,
  appointmentRecords,
  contacts,
  objectGrants,
  teamMembers,
  users,
  outboundMessages,
  webhookDeliveries,
  meetingActivityReceipts,
} from "../../db/schema";
import { resetConfigForTests } from "../../config";
import {
  createApiKey,
  createUser,
  createTeam,
  request,
  resetDatabase,
  signIn,
  runTask,
} from "../../test/helpers";

const db = getDb();
const path = "/api/v1/meeting-activities";
const archive = "/api/v1/appointment-archive";
const password = "fixture-for-browser-tests";
const person = async (role: "member" | "admin" | "viewer" = "member", teamId?: string) => {
  const user = await createUser({ role, password, teams: teamId ? [{ id: teamId }] : [] });
  return { ...user, cookie: await signIn(user.email, password) };
};
const contact = async (ownerId: string) => {
  const [row] = await db
    .insert(contacts)
    .values({ firstName: "Robin", lastName: "Brook", ownerId })
    .returning();
  return row!.id;
};
const entry = (contactId: string) => ({
  contactId,
  title: "Planning call",
  occurredAt: "2026-01-02T03:04:00.000Z",
  text: "Agreed on a date",
  source: "manual",
  sourceRef: null,
  operationId: randomUUID(),
});
const post = (cookie: string, step: string, body: unknown) =>
  request("POST", path + "/" + step, { cookie, body });
const review = async (cookie: string, body: unknown) => {
  const preview = await post(cookie, "preview", body);
  expect(preview.status, JSON.stringify(preview.body)).toBe(200);
  expect(preview.body.contact.name).toBe("Robin Brook");
  const { entry, confirmation, expiresAt } = preview.body;
  return { entry, confirmation, expiresAt, confirmed: true };
};
beforeEach(resetDatabase);
afterEach(() => {
  vi.unstubAllEnvs();
  resetConfigForTests();
});

describe("the private appointment archive", () => {
  it("requires both historical and current access and hides inaccessible participants and attachments", async () => {
    const team = await createTeam();
    const original = await person("member", team.id),
      later = await person("admin"),
      outsider = await person();
    const id = randomUUID(),
      linked = await contact(outsider.id);
    const old = {
      title: "Prior appointment",
      notes: "Private history",
      status: "planned",
      description: null,
      location: null,
      deal_id: null,
    };
    await db.insert(appointmentArchive).values({
      id,
      readerIds: [original.id],
      directIds: [],
      teamIds: [team.id],
      organizationWide: false,
      original: old,
    });
    await db.insert(appointmentRecords).values([
      {
        appointmentId: id,
        kind: "activity",
        original: {
          entity_type: "meeting",
          entity_id: id,
          type: "note",
          title: "Old entry",
          body: "Private entry",
          occurred_at: new Date().toISOString(),
        },
      },
      { appointmentId: id, kind: "participant", original: { meeting_id: id, contact_id: linked } },
      { appointmentId: id, kind: "invitation", original: { body: "Never show this attachment" } },
    ]);
    const read = (cookie: string) => request("GET", archive + "/" + id, { cookie });
    const visible = await read(original.cookie);
    expect(visible.status, JSON.stringify(visible.body)).toBe(200);
    expect(visible.body).toMatchObject({ notes: old.notes, entries: [{ body: "Private entry" }], links: [] });
    expect(JSON.stringify(visible.body)).not.toContain("attachment");
    expect(visible.headers.get("cache-control")).toContain("no-store");
    const mine = await request("GET", archive, { cookie: original.cookie });
    expect(mine.headers.get("cache-control")).toContain("no-store");
    expect(mine.body.items).toMatchObject([{ id, title: old.title }]);
    expect(JSON.stringify(mine.body)).not.toContain("Private history");
    for (const [method, url] of [
      ["GET", "/api/v1/search?q=Prior"],
      ["POST", "/api/v1/exports/full"],
    ] as const) {
      const response = await request(method, url, { cookie: later.cookie });
      expect(response.status).toBe(200);
      expect(JSON.stringify(response.body)).not.toMatch(
        /Prior appointment|Private history|Private entry|Never show/,
      );
    }
    expect((await read(later.cookie)).status).toBe(404);
    expect((await read(outsider.cookie)).status).toBe(404);
    expect((await request("GET", archive, { cookie: outsider.cookie })).body.items).toEqual([]);
    const { token } = await createApiKey({ role: "admin" });
    expect((await request("GET", archive + "/" + id, { token })).status).toBe(403);
    expect(
      (
        await request("GET", "/api/v1/activities?entityType=contact&entityId=" + linked, {
          cookie: outsider.cookie,
        })
      ).body.items,
    ).toEqual([]);
    await db.delete(teamMembers).where(eq(teamMembers.userId, original.id));
    expect((await read(original.cookie)).status).toBe(404);
  });

  it("removes old operations, rejects old write shapes and never sends restored invitations", async () => {
    const { cookie } = await person("admin");
    for (const [method, suffix] of [
      ["POST", ""],
      ["POST", "/invite"],
      ["GET", "/ics"],
      ["PATCH", ""],
      ["GET", ""],
    ] as const) {
      const target = "/api/v1/meetings" + (method === "POST" && !suffix ? "" : "/" + randomUUID() + suffix);
      const response = await request(method, target, { cookie, body: method === "GET" ? undefined : {} });
      expect(response.status).toBe(404);
    }
    const docs = await request("GET", "/api/v1/openapi.json", { cookie });
    expect(docs.status).toBe(200);
    expect(docs.body.paths["/meeting-activities/confirm"]).toBeDefined();
    expect(JSON.stringify(docs.body)).not.toContain('"/meetings');
    const [message] = await db
      .insert(outboundMessages)
      .values({
        kind: "meeting_invitation",
        toEmail: "test@example.org",
        subject: "Do not send",
        bodyText: "",
        bodyHtml: "",
      })
      .returning();
    await runTask("email.send-outbound", { messageId: message!.id });
    expect((await db.select().from(outboundMessages))[0]!.attempts).toBe(0);
    expect(
      (
        await request("POST", "/api/v1/activities", {
          cookie,
          body: { entityType: "contact", entityId: randomUUID(), type: "meeting", title: "Shortcut" },
        })
      ).status,
    ).toBe(422);
  });
});

describe("one confirmed meeting activity", () => {
  it("requires a fresh preview and deduplicates concurrent and delayed retries, including after retraction", async () => {
    const { cookie, id } = await person();
    const target = await contact(id);
    const draft = entry(target);
    const proof = await review(cookie, draft);
    expect(await db.select().from(activities)).toEqual([]);
    expect((await post(cookie, "confirm", { ...proof, confirmed: false })).status).toBe(422);
    expect((await post(cookie, "confirm", { ...proof, entry: { ...draft, title: "Changed" } })).status).toBe(
      409,
    );
    const attempts = await Promise.all([post(cookie, "confirm", proof), post(cookie, "confirm", proof)]);
    expect(attempts.map((a) => a.status)).toEqual([200, 200]);
    expect(attempts.map((a) => a.body.replayed).sort()).toEqual([false, true]);
    const activityId = attempts[0]!.body.activityId;
    expect((await post(cookie, "confirm", proof)).body).toEqual({ activityId, replayed: true });
    expect((await post(cookie, "confirm", { ...proof, entry: { ...draft, text: "Different" } })).status).toBe(
      409,
    );
    expect(await db.select().from(activities)).toHaveLength(1);
    expect(await db.select().from(meetingActivityReceipts)).toHaveLength(1);
    expect(await db.select().from(webhookDeliveries)).toHaveLength(0);
    expect((await request("DELETE", path + "/" + activityId, { cookie })).status).toBe(200);
    expect((await post(cookie, "confirm", proof)).status).toBe(404);
    expect((await db.select().from(activities))[0]!.deletedAt).not.toBeNull();
  });
  it("does not grant writes to viewers, keys or other people and rechecks access and audience", async () => {
    const owner = await person(),
      viewer = await person("viewer"),
      member = await person();
    const target = await contact(owner.id),
      draft = entry(target);
    const { token } = await createApiKey({ role: "admin" });
    expect((await request("POST", path + "/preview", { token, body: draft })).status).toBe(403);
    expect((await post(viewer.cookie, "preview", entry(await contact(viewer.id)))).status).toBe(403);
    expect((await post(member.cookie, "preview", draft)).status).toBe(404);
    const proof = await review(owner.cookie, draft);
    await db.insert(objectGrants).values({
      entityType: "contact",
      entityId: target,
      principalType: "user",
      principalId: member.id,
      level: "write",
    });
    expect((await post(owner.cookie, "confirm", proof)).status).toBe(409);
    const refreshed = await review(owner.cookie, draft);
    expect((await post(member.cookie, "confirm", refreshed)).status).toBe(409);
    const mine = await review(member.cookie, draft);
    await db.delete(objectGrants).where(eq(objectGrants.principalId, member.id));
    expect((await post(member.cookie, "confirm", mine)).status).toBe(404);
    expect(await db.select().from(activities)).toEqual([]);
    expect((await post(owner.cookie, "confirm", proof)).status).toBe(200);
    await db.update(users).set({ role: "viewer" }).where(eq(users.id, owner.id));
    expect((await post(owner.cookie, "confirm", proof)).status).toBe(403);
  });
  it("allows one chosen calendar event or a configured Hub log without copying links or unrelated fields", async () => {
    vi.stubEnv("HUB_ORIGIN", "https://hub.example.org");
    resetConfigForTests();
    const { cookie, id } = await person();
    const target = await contact(id);
    const hub = {
      ...entry(target),
      source: "hub",
      sourceRef: "https://hub.example.org/meetings/" + randomUUID(),
    };
    const calendar = {
      ...entry(target),
      source: "calendar",
      sourceRef: "https://calendar.google.com/calendar/event?eid=test",
    };
    for (const invalid of [
      { ...hub, sourceRef: "https://other.example.org/meetings/" + randomUUID() },
      { ...calendar, sourceRef: "https://calendar.google.com/calendar/" },
      { ...hub, attendees: ["someone"] },
      { ...hub, occurredAt: "2999-01-01T00:00:00Z" },
    ]) {
      expect((await post(cookie, "preview", invalid)).status).toBe(422);
    }
    for (const change of [calendar, hub]) {
      const proof = await review(cookie, change);
      expect((await post(cookie, "confirm", proof)).status).toBe(200);
    }
    const stored = await db.select().from(activities);
    expect(stored).toHaveLength(2);
    expect(stored.map((a) => a.metadata.source).sort()).toEqual(["calendar", "hub"]);
    expect(JSON.stringify(stored)).not.toMatch(/https:|attendees|transcript/);
  });
});
