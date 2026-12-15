import { createHmac, randomUUID } from "node:crypto";
import { beforeEach, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import type { AttendanceOccurrence } from "@crm/shared/api/attendance";
import { getDb } from "../../db/client";
import {
  activities,
  attendanceSources as sources,
  attendanceOccurrences as occurrences,
  attendanceEvidence as evidence,
  contacts,
  objectGrants,
  teamMembers,
  teams,
} from "../../db/schema";
import { loadUserPrincipal } from "../../auth/resolve";
import {
  contextFor,
  createApiKey,
  createTeam,
  createUser,
  request,
  resetDatabase,
  signIn,
} from "../../test/helpers";
import { insertContact } from "../../email/test-support";
import { listTimeline } from "../activities/service";
import { SECTIONS } from "../exports/service";
import { apply, decide, reopen, reviewPage, settings } from "./service";
import { syncEvent, ImportFailure, type ReadJson } from "./sources";
import { discover, syncZoom } from "./zoom";
import { purge } from "./tasks";

beforeEach(resetDatabase);
const meetingId = "12345678901";
const email = "kim@example.org";
const start = new Date(Date.now() - 3600000).toISOString();
const event = {
  eventId: randomUUID(),
  occurrenceId: randomUUID(),
  participantRef: randomUUID(),
  occurredAt: start,
  confirmed: true,
  email,
  title: "Private source title",
  answer: "Private answer",
  revision: 1,
  cursor: "1",
};
const join = {
  status: "in_meeting",
  duration: 20,
  id: "zoom-person",
  user_email: email,
  user_id: "111",
  name: "Private display name",
};
const zoom = {
  action: "zoom",
  accountId: "account",
  clientId: "client",
  clientSecret: "client-secret",
  webhookSecret: "webhook-secret",
  meetingIds: [meetingId],
} as const;
const admin = async () => contextFor(await createUser({ role: "superadmin" }));
type Ctx = Awaited<ReturnType<typeof admin>>;
const approve = (
  ctx: Ctx,
  o: AttendanceOccurrence,
  teamId: string | null = null,
  eventOccurrenceId: string | null = null,
) =>
  apply(ctx, {
    action: "approve",
    id: o.id,
    version: o.version,
    title: o.provider === "event" ? "Open day" : "Session",
    audience: teamId ? "team" : "admins",
    teamId,
    eventOccurrenceId,
  });
async function connect(ctx: Ctx) {
  await apply(ctx, { action: "event", origin: "https://event.example.org", token: "event-secret" });
  await apply(ctx, { ...zoom, meetingIds: [meetingId] });
}
const eventPage = (changes: unknown[]) => syncEvent(getDb(), async () => ({ changes }));
const query = (id: string) => ({ entityType: "contact" as const, entityId: id, types: "attendance" });
const queue = (ctx: Ctx, o: AttendanceOccurrence) => reviewPage(ctx, { occurrenceId: o.id });
const link = async (ctx: Ctx, o: AttendanceOccurrence, contactId: string) => {
  const row = (await queue(ctx, o)).items[0]!;
  return decide(ctx, row.id, { action: "link", version: row.version, contactId });
};
const notification = (uuid: string, id = meetingId, account = zoom.accountId as string) => ({
  event: "meeting.ended",
  payload: {
    account_id: account,
    object: { uuid, id, start_time: start, join_url: "never", topic: "private" },
  },
});
async function notify(
  body: unknown,
  secret = zoom.webhookSecret as string,
  time = Math.floor(Date.now() / 1000),
) {
  const signature = createHmac("sha256", secret)
    .update("v0:" + time + ":" + JSON.stringify(body))
    .digest("hex");
  return request("POST", "/api/v1/attendance/zoom", {
    body,
    headers: { "x-zm-request-timestamp": String(time), "x-zm-signature": "v0=" + signature },
  });
}
function report(participants: unknown[]): ReadJson {
  return async (url) =>
    url.pathname === "/oauth/token"
      ? { access_token: "temporary" }
      : { participants, total_records: participants.length };
}

it("combines approved Event evidence and three Zoom joins, counting a recurring meeting separately", async () => {
  const ctx = await admin();
  await connect(ctx);
  const c = await insertContact({ email });
  await eventPage([event]);
  const ended = notification("/a//b==");
  expect((await notify(ended)).status).toBe(200);
  expect((await notify(ended)).status).toBe(200);
  const requests: string[] = [];
  await syncZoom(getDb(), async (url, auth) => {
    requests.push(url.href);
    if (url.pathname === "/oauth/token") return { access_token: "temporary" };
    expect(auth).toBe("Bearer temporary");
    return url.searchParams.has("next_page_token")
      ? {
          participants: [
            { ...join, user_id: "2" },
            { ...join, user_id: "3" },
          ],
          total_records: 4,
        }
      : {
          participants: [join, { status: "in_waiting_room", user_id: "4" }],
          total_records: 4,
          next_page_token: "next page",
        };
  });
  expect(requests[1]).toContain("/%252Fa%252F%252Fb%253D%253D/participants");
  expect(requests[2]).toContain("next_page_token=next+page");
  const config = await settings(ctx);
  const first = config.occurrences.find((o) => o.provider === "event")!;
  const second = config.occurrences.find((o) => o.provider === "zoom")!;
  expect(config.occurrences).toHaveLength(2);
  expect(first.pending).toBe(1);
  expect(second.pending).toBe(1);
  expect(first.sourceUrl).toContain("?event=" + event.eventId);
  expect(JSON.stringify(config)).not.toMatch(/secret|Private|never|example.org".*kim/);
  const [stored] = await getDb().select().from(evidence);
  expect(stored!.email).not.toContain(email);
  await link(ctx, first, c.id);
  await link(ctx, second, c.id);
  const timeline = () => listTimeline(ctx, query(c.id));
  expect((await timeline()).items).toEqual([]);
  await approve(ctx, first);
  await approve(ctx, second, null, first.id);
  const result = await timeline();
  expect(result.items).toHaveLength(1);
  expect(result.items[0]).toMatchObject({
    title: "Open day",
    type: "attendance",
    canEdit: false,
    related: null,
    metadata: { sources: [{ provider: "event" }, { provider: "zoom" }] },
  });
  expect(JSON.stringify(result)).not.toMatch(/zoom-person|Private|never|kim@/);
  expect(await getDb().select().from(activities)).toEqual([]);
  expect(SECTIONS.map((s) => s.name).join()).not.toContain("attendance");
  await notify(notification("recurring=="));
  await syncZoom(getDb(), report([join]));
  const next = (await settings(ctx)).occurrences.find((o) => o.ref === "recurring==")!;
  expect(next.linked).toBe(1);
  await approve(ctx, next);
  expect((await timeline()).items).toHaveLength(2);
  await eventPage([{ ...event, confirmed: false, email: null, revision: 3, cursor: "2" }]);
  await eventPage([{ ...event, revision: 2, cursor: "3" }]);
  expect((await timeline()).items.every((a) => a.title === "Session")).toBe(true);
  await apply(ctx, { action: "disconnect", provider: "zoom" });
  expect((await timeline()).items).toEqual([]);
});

it("checks each title, date and source against current membership before grouping, including admin and API access", async () => {
  const ctx = await admin();
  const team = await createTeam();
  const member = await createUser({ teams: [team] });
  const c = await insertContact({ email, ownerId: member.id });
  const outsider = contextFor(await createUser({ teams: [team] }));
  await connect(ctx);
  await eventPage([event]);
  await notify(notification("one=="));
  await syncZoom(getDb(), report([join]));
  const rows = (await settings(ctx)).occurrences;
  const first = rows.find((o) => o.provider === "event")!;
  const second = rows.find((o) => o.provider === "zoom")!;
  await link(ctx, first, c.id);
  await link(ctx, second, c.id);
  await approve(ctx, first, team.id);
  await approve(ctx, second, null, first.id);
  const memberTimeline = () => listTimeline(contextFor(member), query(c.id));
  expect((await memberTimeline()).items).toMatchObject([
    { title: "Open day", metadata: { sources: [{ provider: "event" }] } },
  ]);
  expect((await listTimeline(ctx, query(c.id))).items).toMatchObject([
    { title: "Session", metadata: { sources: [{ provider: "zoom" }] } },
  ]);
  await expect(listTimeline(outsider, query(c.id))).rejects.toMatchObject({ status: 404 });
  await expect(reviewPage(contextFor(member), { occurrenceId: first.id })).rejects.toMatchObject({
    status: 403,
  });
  const key = await createApiKey();
  await getDb().insert(objectGrants).values({
    entityType: "contact",
    entityId: c.id,
    principalType: "api_key",
    principalId: key.principal.id,
    level: "manage",
  });
  expect((await listTimeline(contextFor(key.principal), query(c.id))).items).toEqual([]);
  expect((await request("GET", "/api/v1/attendance/settings", { token: key.token })).status).toBe(403);
  await getDb().delete(teamMembers).where(eq(teamMembers.userId, member.id));
  const former = contextFor((await loadUserPrincipal(getDb(), member.id))!);
  expect((await listTimeline(former, query(c.id))).items).toEqual([]);
  await apply(ctx, { action: "zoom", accountId: "account", clientId: "client", meetingIds: [] });
  expect((await listTimeline(ctx, query(c.id))).items).toEqual([]);
});

it("shows team attendance by the teams from sign-in, not by stored memberships", async () => {
  const ctx = await admin();
  const team = await createTeam();
  // Groups from sign-in name the teams: one person has no stored membership, one kept an old one.
  const current = { ...(await createUser()), teamIds: [team.id] };
  const former = { ...(await createUser({ teams: [team] })), teamIds: [] };
  const c = await insertContact({ email });
  for (const { id } of [current, former]) {
    await getDb().insert(objectGrants).values({
      entityType: "contact",
      entityId: c.id,
      principalType: "user",
      principalId: id,
      level: "read",
    });
  }
  await connect(ctx);
  await eventPage([event]);
  const [occurrence] = (await settings(ctx)).occurrences;
  await link(ctx, occurrence!, c.id);
  await approve(ctx, occurrence!, team.id);
  const titles = async (person: typeof current) =>
    (await listTimeline(contextFor(person), query(c.id))).items.map((item) => item.title);
  expect(await titles(current)).toEqual(["Open day"]);
  expect(await titles(former)).toEqual([]);
  // Another team does not help, and an archived team counts for nobody.
  expect(await titles({ ...former, teamIds: [(await createTeam()).id] })).toEqual([]);
  await getDb().update(teams).set({ archivedAt: new Date() }).where(eq(teams.id, team.id));
  expect(await titles(current)).toEqual([]);
});

it("rejects forged, stale or unrelated meeting notifications and handles Zoom's validation challenge", async () => {
  await connect(await admin());
  const body = notification("one==");
  expect((await notify(body, "wrong")).status).toBe(401);
  expect((await notify(body, zoom.webhookSecret, 1700000000)).status).toBe(401);
  expect((await notify(notification("one==", meetingId, "other"))).status).toBe(401);
  expect((await notify(notification("one==", "987654321"))).status).toBe(200);
  expect(
    (
      await request("POST", "/api/v1/attendance/zoom", {
        body: { event: "endpoint.url_validation", payload: { plainToken: "v0:1234567890:body" } },
      })
    ).status,
  ).toBe(401);
  const plainToken = "verify";
  const result = await request("POST", "/api/v1/attendance/zoom", {
    body: { event: "endpoint.url_validation", payload: { plainToken } },
  });
  expect(result.body).toEqual({
    plainToken,
    encryptedToken: createHmac("sha256", zoom.webhookSecret).update(plainToken).digest("hex"),
  });
  expect(await getDb().select().from(occurrences)).toEqual([]);
});

it("recovers a missed meeting, retries delayed and incomplete pages without publishing partial evidence, then reconciles withdrawals", async () => {
  const ctx = await admin();
  await connect(ctx);
  const [source] = await getDb().select().from(sources).where(eq(sources.provider, "zoom"));
  await discover(getDb(), source!.id, meetingId, async (url) =>
    url.pathname === "/oauth/token"
      ? { access_token: "temporary" }
      : { meetings: [{ uuid: "missed==", start_time: start }] },
  );
  const occurrence = async () => (await settings(ctx)).occurrences[0]!;
  const retry = async () => apply(ctx, { action: "retry", id: (await occurrence()).id });
  await syncZoom(getDb(), async () => {
    throw new ImportFailure("credentials");
  });
  expect((await occurrence()).issue).toBe("credentials");
  await retry();
  await syncZoom(getDb(), report([{ ...join, duration: 0 }]));
  expect((await occurrence()).issue).toBe("report");
  await retry();
  await syncZoom(getDb(), async (url) =>
    url.pathname === "/oauth/token"
      ? { access_token: "temporary" }
      : { participants: [join], total_records: 2 },
  );
  expect((await occurrence()).pending).toBe(0);
  await retry();
  await syncZoom(getDb(), report([join]));
  const o = await occurrence();
  const c = await insertContact({ email });
  await link(ctx, o, c.id);
  await approve(ctx, o);
  expect((await listTimeline(ctx, query(c.id))).items).toHaveLength(1);
  await retry();
  await syncZoom(getDb(), report([{ status: "in_waiting_room", user_id: "4" }]));
  expect((await listTimeline(ctx, query(c.id))).items).toHaveLength(0);
});

it("queues missing identities separately and retains dismissal across replays", async () => {
  const ctx = await admin();
  await connect(ctx);
  await notify(notification("guest=="));
  const guests = ["1", "2"].map((user_id) => ({ ...join, id: "", user_email: "", user_id }));
  await syncZoom(getDb(), report(guests));
  const o = (await settings(ctx)).occurrences[0]!;
  const [a, b] = (await queue(ctx, o)).items;
  expect(a!.email).toBeNull();
  expect(b!.email).toBeNull();
  await decide(ctx, a!.id, { action: "dismiss", version: a!.version });
  await decide(ctx, b!.id, { action: "create", version: b!.version, firstName: "Robin", lastName: "Brook" });
  await expect(
    decide(ctx, b!.id, { action: "create", version: b!.version, firstName: "Again", lastName: "" }),
  ).rejects.toMatchObject({ status: 409 });
  await apply(ctx, { action: "retry", id: o.id });
  await syncZoom(getDb(), report(guests));
  expect((await queue(ctx, o)).items).toEqual([]);
  expect(await getDb().select().from(contacts)).toHaveLength(1);
});

it("checks duplicates and access at confirmation and refuses stale corrections", async () => {
  const ctx = await admin();
  await connect(ctx);
  await eventPage([event]);
  const o = (await settings(ctx)).occurrences[0]!;
  const [row] = (await queue(ctx, o)).items;
  await insertContact({ additionalEmails: [email] });
  const c = await insertContact();
  await expect(
    decide(ctx, row!.id, { action: "create", version: 1, firstName: "Kim", lastName: "Guest" }),
  ).rejects.toMatchObject({ status: 409 });
  await expect(link(ctx, o, c.id)).rejects.toMatchObject({ status: 409 });
  await expect(link(ctx, o, randomUUID())).rejects.toMatchObject({ status: 404 });
  await eventPage([{ ...event, revision: 2, cursor: "2", email: "new@example.org" }]);
  await expect(decide(ctx, row!.id, { action: "dismiss", version: 1 })).rejects.toMatchObject({
    status: 409,
  });
  await link(ctx, o, c.id);
  await approve(ctx, o);
  await syncEvent(getDb(), async () => {
    throw new Error("offline");
  });
  expect((await listTimeline(ctx, query(c.id))).items).toEqual([]);
  await syncEvent(getDb(), async (url, auth) => {
    expect(url.searchParams.get("after")).toBe("2");
    expect(auth).toBe("Bearer event-secret");
    return { changes: [{ ...event, confirmed: false, revision: 3, cursor: "3", email: null }] };
  });
  expect((await listTimeline(ctx, query(c.id))).items).toEqual([]);
  expect((await getDb().select().from(evidence))[0]).toMatchObject({
    state: "withdrawn",
    email: null,
    contactId: null,
  });
});

it("drains all Event pages, advances the cursor transactionally and purges expired data", async () => {
  const ctx = await admin();
  await connect(ctx);
  let page = 0;
  await syncEvent(getDb(), async () => ({
    changes:
      page++ === 0
        ? Array.from({ length: 100 }, (_, i) => ({ ...event, cursor: String(i + 1), revision: i + 1 }))
        : [{ ...event, revision: 101, cursor: "101" }],
  }));
  expect(page).toBe(2);
  const [source] = await getDb().select().from(sources).where(eq(sources.provider, "event"));
  expect(source!.cursor).toBe("101");
  await eventPage([
    { ...event, cursor: "103", revision: 102 },
    { ...event, cursor: "102", revision: 103 },
  ]);
  expect((await getDb().select().from(evidence))[0]!.revision).toBe(101);
  await getDb()
    .update(evidence)
    .set({ updatedAt: sql`now()-interval '31 days'` });
  await purge(getDb());
  expect((await getDb().select().from(evidence))[0]).toMatchObject({
    state: "dismissed",
    email: null,
    emailHash: null,
  });
  await getDb()
    .update(occurrences)
    .set({ occurredAt: sql`now()-interval '731 days'` });
  await purge(getDb());
  expect(await getDb().select().from(evidence)).toEqual([]);
});

it("serves the private review page over REST without releasing credentials or accepting unsafe origins", async () => {
  const user = await createUser({ role: "superadmin", password: "sample password" });
  const cookie = await signIn(user.email, "sample password");
  const path = "/api/v1/attendance/settings";
  const docs = await request("GET", "/api/v1/openapi.json");
  expect(Object.keys(docs.body.paths)).toEqual(
    expect.arrayContaining([
      "/attendance/settings",
      "/attendance/review",
      "/attendance/review/{id}",
      "/attendance/occurrences/{id}/reopen",
    ]),
  );
  const connectApi = (origin: string) =>
    request("PUT", path, { cookie, body: { action: "event", origin, token: "fixture" } });
  expect((await connectApi("https://127.0.0.1")).status).toBe(422);
  expect((await connectApi("https://user@example.org")).status).toBe(422);
  const response = await connectApi("https://event.example.org");
  expect(response.status).toBe(200);
  expect(JSON.stringify(response.body)).not.toContain("fixture");
  const regular = await createUser({ role: "admin", password: "sample password" });
  const regularCookie = await signIn(regular.email, "sample password");
  expect((await request("GET", path, { cookie: regularCookie })).body.sources).toEqual([]);
  expect(
    (await request("PUT", path, { cookie: regularCookie, body: { action: "disconnect", provider: "event" } }))
      .status,
  ).toBe(403);
  await eventPage([event]);
  const o = (await settings(contextFor(user))).occurrences[0]!;
  const inbox = await request("GET", "/api/v1/attendance/review?occurrenceId=" + o.id, { cookie });
  expect(inbox.body.items[0].email).toBe(email);
  const decision = await request("POST", "/api/v1/attendance/review/" + inbox.body.items[0].id, {
    cookie,
    body: { action: "dismiss", version: 1 },
  });
  expect(decision.status).toBe(200);
});

it("corrects a mistaken link privately and retains keyset order across manual and imported entries", async () => {
  const ctx = await admin();
  await connect(ctx);
  await eventPage([event]);
  const c = await insertContact({ email });
  const o = (await settings(ctx)).occurrences[0]!;
  await link(ctx, o, c.id);
  await approve(ctx, o);
  await getDb()
    .insert(activities)
    .values(
      Array.from({ length: 30 }, () => ({
        entityId: c.id,
        entityType: "contact",
        type: "note" as const,
        actorKind: "system",
      })),
    );
  const q = { entityId: c.id, entityType: "contact" as const };
  const first = await listTimeline(ctx, q);
  expect(first.items).toHaveLength(30);
  expect(first.nextCursor).toBeTruthy();
  const next = await listTimeline(ctx, { ...q, cursor: first.nextCursor! });
  expect(next.items).toMatchObject([{ type: "attendance" }]);
  await reopen(ctx, o.id, c.id);
  expect((await listTimeline(ctx, query(c.id))).items).toEqual([]);
  expect((await queue(ctx, o)).items).toHaveLength(1);
  await expect(reopen(ctx, o.id, c.id)).rejects.toMatchObject({ status: 404 });
});

it("blocks stale review decisions while a failed feed may contain a missed withdrawal", async () => {
  const ctx = await admin();
  await connect(ctx);
  await eventPage([event]);
  const occurrence = (await settings(ctx)).occurrences[0]!;
  const [pending] = (await queue(ctx, occurrence)).items;
  await syncEvent(getDb(), async () => {
    throw new ImportFailure("unavailable");
  });
  expect((await queue(ctx, occurrence)).items).toEqual([]);
  await expect(
    decide(ctx, pending!.id, {
      action: "create",
      version: pending!.version,
      firstName: "Kim",
      lastName: "Example",
    }),
  ).rejects.toMatchObject({ status: 409 });
  await eventPage([]);
  expect((await queue(ctx, occurrence)).items).toHaveLength(1);
  await getDb()
    .update(sources)
    .set({ checkedAt: sql`now()-interval '16 minutes'` });
  expect((await queue(ctx, occurrence)).items).toEqual([]);
  expect(await getDb().select().from(contacts)).toHaveLength(0);
});
