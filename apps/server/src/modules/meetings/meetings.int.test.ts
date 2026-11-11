import { beforeEach, describe, expect, it } from "vitest";
import { and, eq, isNull } from "drizzle-orm";
import { getDb } from "../../db/client";
import {
  activities,
  auditLog,
  deals,
  meetingParticipants,
  meetings,
  notifications,
  organizations,
  outboundMessages,
  pipelineStages,
  pipelines,
  webhookDeliveries,
  webhookSubscriptions,
} from "../../db/schema";
import { encryptSecret } from "../../core/crypto";
import { createApiKey, createTeam, createUser, request, resetDatabase, signIn } from "../../test/helpers";

const PASSWORD = "long-enough-password";
const DAY = 24 * 60 * 60 * 1000;

async function session(options: Parameters<typeof createUser>[0] = {}) {
  const user = await createUser({ ...options, password: PASSWORD });
  return { user, cookie: await signIn(user.email, PASSWORD) };
}

async function subscribe() {
  await getDb()
    .insert(webhookSubscriptions)
    .values({
      name: "All",
      url: "https://hooks.example.org/in",
      secretEncrypted: encryptSecret("s"),
      topics: ["*"],
    });
}

async function topics() {
  const rows = await getDb().select({ topic: webhookDeliveries.topic }).from(webhookDeliveries);
  return rows.map((row) => row.topic);
}

async function newContact(cookie: string, body: Record<string, unknown>): Promise<string> {
  const response = await request("POST", "/api/v1/contacts", { cookie, body });
  expect(response.status).toBe(200);
  return response.body.id as string;
}

async function newOrganization(name: string, ownerId: string | null): Promise<string> {
  const [row] = await getDb().insert(organizations).values({ name, ownerId }).returning();
  return row!.id;
}

async function newDeal(title: string, ownerId: string | null): Promise<string> {
  const db = getDb();
  const [pipeline] = await db.insert(pipelines).values({ name: "Fundraising" }).returning();
  const [stage] = await db
    .insert(pipelineStages)
    .values({ pipelineId: pipeline!.id, name: "Talking" })
    .returning();
  const [deal] = await db
    .insert(deals)
    .values({ title, currency: "EUR", pipelineId: pipeline!.id, stageId: stage!.id, ownerId })
    .returning();
  return deal!.id;
}

/** Live `meeting` activities related to a meeting, as "type:id" keys with their title. */
async function meetingActivities(meetingId: string) {
  const rows = await getDb()
    .select()
    .from(activities)
    .where(
      and(
        eq(activities.relatedType, "meeting"),
        eq(activities.relatedId, meetingId),
        eq(activities.type, "meeting"),
        isNull(activities.deletedAt),
      ),
    );
  return rows;
}

const at = (offsetMs: number) => new Date(Date.now() + offsetMs).toISOString();

describe("meetings API", () => {
  beforeEach(resetDatabase);

  it("creates a meeting with links, timeline entries on every linked record, audit and webhooks", async () => {
    await subscribe();
    const { user, cookie } = await session({ name: "Mia Member" });
    const ada = await newContact(cookie, {
      firstName: "Ada",
      lastName: "Moreno",
      email: "ada@example.org",
    });
    const ben = await newContact(cookie, { firstName: "Ben", lastName: "Byte" });
    const org = await newOrganization("Green Foundation", user.id);
    const deal = await newDeal("Library grant", user.id);
    const startAt = at(2 * DAY);
    const created = await request("POST", "/api/v1/meetings", {
      cookie,
      body: {
        title: "  Grant kickoff ",
        startAt,
        endAt: at(2 * DAY + 3_600_000),
        location: "Town hall",
        meetingUrl: "https://meet.example.org/kickoff",
        description: '<p>Agenda</p><script>alert("x")</script>',
        contactIds: [ada, ben, ada],
        organizationIds: [org],
        dealId: deal,
      },
    });
    expect(created.status).toBe(200);
    expect(created.body).toMatchObject({
      title: "Grant kickoff",
      status: "planned",
      startAt: new Date(startAt).toISOString(),
      location: "Town hall",
      description: "<p>Agenda</p>",
      deal: { id: deal, label: "Library grant" },
      organizations: [{ id: org, label: "Green Foundation" }],
      owner: { id: user.id, label: "Mia Member" },
      access: "manage",
      version: 1,
      tags: [],
    });
    expect(created.body.participants).toEqual([
      { id: ada, label: "Ada Moreno", email: "ada@example.org" },
      { id: ben, label: "Ben Byte", email: null },
    ]);
    const id = created.body.id as string;

    const linked = await meetingActivities(id);
    expect(linked.map((row) => `${row.entityType}:${row.entityId}`).sort()).toEqual(
      [`contact:${ada}`, `contact:${ben}`, `deal:${deal}`, `organization:${org}`].sort(),
    );
    expect(linked[0]).toMatchObject({
      title: "Grant kickoff",
      metadata: { meetingId: id, status: "planned" },
    });
    expect(linked[0]!.occurredAt.toISOString()).toBe(new Date(startAt).toISOString());

    const timeline = await request("GET", `/api/v1/activities?entityType=contact&entityId=${ada}`, {
      cookie,
    });
    expect(timeline.body.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "meeting",
          related: { type: "meeting", id },
          title: "Grant kickoff",
        }),
      ]),
    );

    const [entry] = await getDb()
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.entityType, "meeting"), eq(auditLog.action, "create")));
    expect(entry?.changes).toMatchObject({ title: "Grant kickoff", participantIds: [ada, ben] });
    expect(await topics()).toContain("meeting.created");

    const [stored] = await getDb().select().from(meetings).where(eq(meetings.id, id));
    expect(stored?.searchText).toContain("grant kickoff");

    const search = await request("GET", "/api/v1/search?q=kickoff&types=meeting", { cookie });
    expect(search.body.results).toEqual([expect.objectContaining({ type: "meeting", id })]);
  });

  it("validates times, links and rich text", async () => {
    const { cookie } = await session();
    const startAt = at(DAY);
    const backwards = await request("POST", "/api/v1/meetings", {
      cookie,
      body: { title: "Backwards", startAt, endAt: at(DAY - 60_000) },
    });
    expect(backwards.status).toBe(422);
    expect(backwards.body.error.fields.endAt).toBeDefined();

    const badUrl = await request("POST", "/api/v1/meetings", {
      cookie,
      body: { title: "Link", startAt, meetingUrl: "javascript:alert(1)" },
    });
    expect(badUrl.status).toBe(422);
    expect(badUrl.body.error.fields.meetingUrl).toBeDefined();

    const missing = await request("POST", "/api/v1/meetings", { cookie, body: { title: "No time" } });
    expect(missing.status).toBe(422);

    const unknownContact = await request("POST", "/api/v1/meetings", {
      cookie,
      body: { title: "Ghost", startAt, contactIds: ["00000000-0000-4000-8000-000000000001"] },
    });
    expect(unknownContact.status).toBe(422);
    expect(unknownContact.body.error.fields.contactIds).toEqual(["Choose contacts you can see"]);

    const created = await request("POST", "/api/v1/meetings", {
      cookie,
      body: { title: "Notes", startAt, notes: "<p><br></p>" },
    });
    expect(created.body.notes).toBeNull();
    const changed = await request("PATCH", `/api/v1/meetings/${created.body.id}`, {
      cookie,
      body: {
        notes: '<p onclick="x()">Met <strong>twice</strong></p>',
        endAt: new Date(new Date(startAt).getTime() - 60_000).toISOString(),
      },
    });
    expect(changed.status).toBe(422);
    const notes = await request("PATCH", `/api/v1/meetings/${created.body.id}`, {
      cookie,
      body: { notes: '<p onclick="x()">Met <strong>twice</strong></p>' },
    });
    expect(notes.body.notes).toBe("<p>Met <strong>twice</strong></p>");
  });

  it("keeps linked timeline entries in step with changes, links and deletion", async () => {
    await subscribe();
    const { user, cookie } = await session();
    const ada = await newContact(cookie, { firstName: "Ada" });
    const ben = await newContact(cookie, { firstName: "Ben" });
    const cleo = await newContact(cookie, { firstName: "Cleo" });
    const org = await newOrganization("River Trust", user.id);
    const deal = await newDeal("Roof repair", user.id);
    const created = await request("POST", "/api/v1/meetings", {
      cookie,
      body: { title: "Visit", startAt: at(DAY), contactIds: [ada, ben], dealId: deal },
    });
    const id = created.body.id as string;

    // Title and time changes reach every entry.
    const later = at(3 * DAY);
    const changed = await request("PATCH", `/api/v1/meetings/${id}`, {
      cookie,
      body: { version: 1, title: "Site visit", startAt: later, status: "completed" },
    });
    expect(changed.status).toBe(200);
    expect(changed.body.version).toBe(2);
    for (const row of await meetingActivities(id)) {
      expect(row.title).toBe("Site visit");
      expect(row.occurredAt.toISOString()).toBe(new Date(later).toISOString());
      expect(row.metadata).toMatchObject({ status: "completed" });
    }
    const stale = await request("PATCH", `/api/v1/meetings/${id}`, {
      cookie,
      body: { version: 1, title: "Again" },
    });
    expect(stale.status).toBe(409);

    // Participants: Ben leaves, Cleo joins; organizations and the deal follow too.
    const participants = await request("PUT", `/api/v1/meetings/${id}/participants`, {
      cookie,
      body: { contactIds: [ada, cleo] },
    });
    expect(participants.status).toBe(200);
    expect(participants.body.participants.map((item: { id: string }) => item.id)).toEqual([ada, cleo]);
    expect(participants.body.version).toBe(3);
    const organizationsSet = await request("PUT", `/api/v1/meetings/${id}/organizations`, {
      cookie,
      body: { organizationIds: [org] },
    });
    expect(organizationsSet.body.organizations).toEqual([{ id: org, label: "River Trust" }]);
    await request("PATCH", `/api/v1/meetings/${id}`, { cookie, body: { dealId: null } });
    const keys = (await meetingActivities(id)).map((row) => `${row.entityType}:${row.entityId}`).sort();
    expect(keys).toEqual([`contact:${ada}`, `contact:${cleo}`, `organization:${org}`].sort());

    // Unchanged participants do not bump the version.
    const same = await request("PUT", `/api/v1/meetings/${id}/participants`, {
      cookie,
      body: { contactIds: [cleo, ada] },
    });
    expect(same.body.version).toBe(organizationsSet.body.version + 1);

    const history = await getDb()
      .select({ changes: auditLog.changes })
      .from(auditLog)
      .where(and(eq(auditLog.entityId, id), eq(auditLog.action, "update")));
    const participantChange = history
      .map((row) => row.changes as { participantIds?: [string[], string[]] })
      .find((changes) => changes.participantIds)!.participantIds!;
    expect(participantChange.map((ids) => [...ids].sort())).toEqual([[ada, ben].sort(), [ada, cleo].sort()]);

    // Deleting removes the entries; restoring brings them back.
    const deleted = await request("DELETE", `/api/v1/meetings/${id}`, { cookie });
    expect(deleted.status).toBe(200);
    expect(await meetingActivities(id)).toHaveLength(0);
    expect((await request("GET", `/api/v1/meetings/${id}`, { cookie })).status).toBe(404);
    expect(await topics()).toEqual(
      expect.arrayContaining(["meeting.created", "meeting.updated", "meeting.deleted"]),
    );
    const restored = await request("POST", `/api/v1/meetings/${id}/restore`, { cookie });
    expect(restored.status).toBe(200);
    expect(await meetingActivities(id)).toHaveLength(3);
    void user;
  });

  it("only links and shows records the person can read", async () => {
    const team = await createTeam();
    const owner = await session({ name: "Olga Owner", teams: [{ id: team.id }] });
    const teammate = await session({ name: "Tim Teammate", teams: [{ id: team.id }] });
    const outsider = await session({ name: "Otto Outsider" });
    const hidden = await newContact(owner.cookie, { firstName: "Private", lastName: "Person" });
    const shared = await newContact(owner.cookie, {
      firstName: "Team",
      lastName: "Contact",
      teamId: team.id,
    });
    const mine = await newContact(teammate.cookie, { firstName: "Tim's", lastName: "Contact" });
    const created = await request("POST", "/api/v1/meetings", {
      cookie: owner.cookie,
      body: { title: "Board", startAt: at(DAY), teamId: team.id, contactIds: [hidden, shared] },
    });
    const id = created.body.id as string;

    // The teammate sees the meeting but not the private participant.
    const read = await request("GET", `/api/v1/meetings/${id}`, { cookie: teammate.cookie });
    expect(read.status).toBe(200);
    expect(read.body.access).toBe("write");
    expect(read.body.participants.map((item: { id: string }) => item.id)).toEqual([shared]);

    // Replacing the visible participants keeps the hidden one.
    const replaced = await request("PUT", `/api/v1/meetings/${id}/participants`, {
      cookie: teammate.cookie,
      body: { contactIds: [mine] },
    });
    expect(replaced.status).toBe(200);
    expect(replaced.body.participants.map((item: { id: string }) => item.id)).toEqual([mine]);
    const stored = await getDb()
      .select({ contactId: meetingParticipants.contactId })
      .from(meetingParticipants)
      .where(eq(meetingParticipants.meetingId, id));
    expect(stored.map((row) => row.contactId).sort()).toEqual([hidden, mine].sort());

    // Linking a contact one cannot read fails without revealing it.
    const sneaky = await request("PUT", `/api/v1/meetings/${id}/participants`, {
      cookie: teammate.cookie,
      body: { contactIds: [mine, hidden] },
    });
    expect(sneaky.status).toBe(422);

    // Team members may not change owner or team; outsiders see nothing.
    const takeover = await request("PATCH", `/api/v1/meetings/${id}`, {
      cookie: teammate.cookie,
      body: { ownerId: teammate.user.id },
    });
    expect(takeover.status).toBe(403);
    expect((await request("GET", `/api/v1/meetings/${id}`, { cookie: outsider.cookie })).status).toBe(404);
    const list = await request("GET", "/api/v1/meetings", { cookie: outsider.cookie });
    expect(list.body.total).toBe(0);
    const related = await request("GET", `/api/v1/meetings/related?contactId=${mine}`, {
      cookie: outsider.cookie,
    });
    expect(related.status).toBe(404);

    // The private contact's timeline shows the meeting only to people who can read both.
    const ownerTimeline = await request("GET", `/api/v1/activities?entityType=contact&entityId=${mine}`, {
      cookie: teammate.cookie,
    });
    expect(ownerTimeline.body.items.some((item: { type: string }) => item.type === "meeting")).toBe(true);

    // Viewers read but never write; API keys need the scopes.
    const viewer = await session({ role: "viewer", teams: [{ id: team.id }] });
    expect((await request("GET", `/api/v1/meetings/${id}`, { cookie: viewer.cookie })).status).toBe(200);
    const viewerWrite = await request("PATCH", `/api/v1/meetings/${id}`, {
      cookie: viewer.cookie,
      body: { title: "Mine now" },
    });
    expect(viewerWrite.status).toBe(403);
    const readOnlyKey = await createApiKey({ scopes: ["meetings:read"] });
    const keyCreate = await request("POST", "/api/v1/meetings", {
      token: readOnlyKey.token,
      body: { title: "From a key", startAt: at(DAY) },
    });
    expect(keyCreate.status).toBe(403);
    expect(keyCreate.body.error.message).toContain("meetings:write");
  });

  it("lists, filters by participant, splits related meetings, exports and runs bulk actions", async () => {
    const { user, cookie } = await session();
    const other = await createUser({ name: "Nora New" });
    const ada = await newContact(cookie, { firstName: "Ada", lastName: "Moreno" });
    const org = await newOrganization("Hill School", user.id);
    const upcoming = await request("POST", "/api/v1/meetings", {
      cookie,
      body: { title: "Next week", startAt: at(7 * DAY), contactIds: [ada], organizationIds: [org] },
    });
    const ongoing = await request("POST", "/api/v1/meetings", {
      cookie,
      body: { title: "Right now", startAt: at(-3_600_000), endAt: at(3_600_000), contactIds: [ada] },
    });
    const past = await request("POST", "/api/v1/meetings", {
      cookie,
      body: { title: "Last month", startAt: at(-30 * DAY), contactIds: [ada] },
    });
    await request("POST", "/api/v1/meetings", { cookie, body: { title: "Unrelated", startAt: at(DAY) } });

    const filter = JSON.stringify({
      connector: "and",
      groups: [{ connector: "and", rules: [{ field: "participants", operator: "equals", value: ada }] }],
    });
    const list = await request(
      "GET",
      `/api/v1/meetings?filter=${encodeURIComponent(filter)}&columns=participants,organizations,startAt`,
      { cookie },
    );
    expect(list.status).toBe(200);
    expect(list.body.total).toBe(3);
    expect(list.body.items[0].values).toMatchObject({
      title: "Next week",
      participants: { id: ada, label: "Ada Moreno" },
      organizations: { id: org, label: "Hill School" },
    });

    const related = await request("GET", `/api/v1/meetings/related?contactId=${ada}`, { cookie });
    expect(related.status).toBe(200);
    expect(related.body.upcoming.map((item: { id: string }) => item.id)).toEqual([
      ongoing.body.id,
      upcoming.body.id,
    ]);
    expect(related.body.past.map((item: { id: string }) => item.id)).toEqual([past.body.id]);
    expect(related.body).toMatchObject({ upcomingTotal: 2, pastTotal: 1 });
    expect(related.body.upcoming[1]).toMatchObject({ title: "Next week", participantCount: 1 });
    const byOrg = await request("GET", `/api/v1/meetings/related?organizationId=${org}`, { cookie });
    expect(byOrg.body.upcoming.map((item: { id: string }) => item.id)).toEqual([upcoming.body.id]);
    const both = await request("GET", `/api/v1/meetings/related?contactId=${ada}&organizationId=${org}`, {
      cookie,
    });
    expect(both.status).toBe(422);

    const exported = await request("POST", "/api/v1/meetings/export", {
      cookie,
      body: { columns: ["title", "participants"], filter },
    });
    expect(exported.status).toBe(200);
    expect(exported.headers.get("content-type")).toContain("text/csv");
    expect(String(exported.body)).toContain("Ada Moreno");

    const tags = await request("POST", "/api/v1/meetings/bulk", {
      cookie,
      body: { ids: [past.body.id], action: { type: "add_tags", tags: ["x"] } },
    });
    expect(tags.status).toBe(422);
    const owner = await request("POST", "/api/v1/meetings/bulk", {
      cookie,
      body: { ids: [past.body.id, upcoming.body.id], action: { type: "set_owner", ownerId: other.id } },
    });
    expect(owner.body).toEqual({ updated: 2, skipped: [] });
    const notified = await getDb().select().from(notifications).where(eq(notifications.userId, other.id));
    expect(notified).toHaveLength(2);
  });

  it("serves an iCalendar file and sends invitations to participants with an address", async () => {
    const { user, cookie } = await session({ name: "Mia Member", email: "mia@example.org" });
    const ada = await newContact(cookie, {
      firstName: "Ada",
      lastName: "Moreno",
      email: "ada@example.org",
    });
    const ben = await newContact(cookie, { firstName: "Ben", lastName: "Byte" });
    const startAt = "2030-05-04T09:30:00.000Z";
    const created = await request("POST", "/api/v1/meetings", {
      cookie,
      body: {
        title: "Café planning",
        startAt,
        location: "Library, room 2",
        meetingUrl: "https://meet.example.org/cafe",
        contactIds: [ada, ben],
      },
    });
    const id = created.body.id as string;

    const ics = await request("GET", `/api/v1/meetings/${id}/ics`, { cookie });
    expect(ics.status).toBe(200);
    expect(ics.headers.get("content-type")).toContain("text/calendar");
    expect(ics.headers.get("content-disposition")).toContain("cafe-planning.ics");
    const text = String(ics.body);
    expect(text).toContain("BEGIN:VEVENT");
    expect(text).toContain(`UID:meeting-${id}@localhost`);
    expect(text).toContain("SUMMARY:Café planning");
    expect(text).toContain("DTSTART:20300504T093000Z");
    expect(text).toContain("SEQUENCE:1");
    expect(text).toMatch(/ATTENDEE[^]*?mailto:ada@example\.org/i);
    expect(text).toMatch(/ORGANIZER[^\r\n]*mailto:mia@example\.org/);

    const invited = await request("POST", `/api/v1/meetings/${id}/invite`, {
      cookie,
      body: { message: "Looking forward to it!" },
    });
    expect(invited.status).toBe(200);
    expect(invited.body).toEqual({
      queued: 1,
      recipients: [{ contactId: ada, name: "Ada Moreno", email: "ada@example.org" }],
      skipped: [{ contactId: ben, name: "Ben Byte" }],
    });
    const [message] = await getDb().select().from(outboundMessages);
    expect(message).toMatchObject({
      kind: "meeting_invitation",
      toEmail: "ada@example.org",
      contactId: ada,
      logToTimeline: true,
      userId: user.id,
      subject: "Invitation: Café planning",
    });
    expect(message!.bodyHtml).toContain("Looking forward to it!");
    expect(message!.attachments[0]).toMatchObject({ filename: "invite.ics" });
    const attached = Buffer.from(message!.attachments[0]!.content, "base64").toString("utf8");
    expect(attached).toContain("METHOD:REQUEST");
    expect(attached).toContain(`UID:meeting-${id}@localhost`);
    const meetingTimeline = await request("GET", `/api/v1/activities?entityType=meeting&entityId=${id}`, {
      cookie,
    });
    expect(meetingTimeline.body.items.map((item: { title: string }) => item.title)).toContain(
      "Invitation sent",
    );

    const onlyBen = await request("POST", `/api/v1/meetings/${id}/invite`, {
      cookie,
      body: { contactIds: [ben] },
    });
    expect(onlyBen.status).toBe(422);
    await request("PATCH", `/api/v1/meetings/${id}`, { cookie, body: { status: "cancelled" } });
    const cancelled = await request("POST", `/api/v1/meetings/${id}/invite`, { cookie, body: {} });
    expect(cancelled.status).toBe(422);
    const cancelledIcs = await request("GET", `/api/v1/meetings/${id}/ics`, { cookie });
    expect(String(cancelledIcs.body)).toContain("STATUS:CANCELLED");
  });
});
