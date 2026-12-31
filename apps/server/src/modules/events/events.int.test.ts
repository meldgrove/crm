import { randomUUID } from "node:crypto";
import { beforeEach, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { contactEventsSchema, detailsSchema } from "@crm/shared/api/events";
import type { Role } from "@crm/shared/roles";
import { config, resetConfigForTests } from "../../config";
import { eventLinkKeys } from "../../core/crypto";
import { changeModule } from "../../core/modules";
import { getDb, getPool } from "../../db/client";
import { contacts, eventDeliveries, eventParticipants } from "../../db/schema";
import { insertContact, mailTo, uniqueAddress } from "../../email/test-support";
import { suppress } from "../../email/suppression";
import {
  contextFor,
  createApiKey,
  createUser,
  request,
  resetDatabase,
  runTask,
  setSystemEmail,
  signIn,
} from "../../test/helpers";
import { addSegmentMembers, createSegment, removeSegmentMembers } from "../segments/service";
import { linkToken } from "./events";
import type { Person } from "./participants";

beforeEach(resetDatabase);

const api = "/api/v1/events";
const guest = "/public/event-api";
const post = (path: string, body: unknown, cookie?: string) => request("POST", path, { body, cookie });
const future = (days: number) => new Date(Date.now() + days * 86400000).toISOString();
const session = {
  title: "Morning",
  starts: future(9),
  ends: future(10),
  capacity: 1,
  meetingUrl: "https://room.example.org",
};
const field = {
  id: randomUUID(),
  type: "single",
  label: "Lunch",
  options: ["Plant", "Other"],
  required: true,
};
const draft = {
  title: "Workshop",
  fields: [field],
  visibility: "public",
  sessions: [session],
  rsvpHours: 48,
};
const answers = { [field.id]: "Plant" };
async function login(role: Role = "member") {
  const password = randomUUID();
  const user = await createUser({ role, password });
  return { user, cookie: await signIn(user.email, password) };
}
async function publish(cookie: string, visibility = "public") {
  const result = await post(api, { ...draft, visibility }, cookie);
  expect(result.status).toBe(201);
  const event = String(result.body.id);
  const path = api + "/" + event;
  const details = await request("GET", path, { cookie });
  expect(details.status).toBe(200);
  expect(details.body.publicUrl).toBe(config().publicUrl + "/e/" + event);
  const occurrence = String(details.body.sessions[0].id);
  expect((await post(guest + "/public/" + event, {})).status).toBe(404);
  expect((await post(path + "/status", { revision: 1, status: "published" }, cookie)).status).toBe(200);
  return {
    event,
    path,
    occurrence,
    bulk: api + "/invite/" + occurrence + "/bulk",
    registration: guest + "/register/" + occurrence,
    page: guest + "/public/" + event,
  };
}
async function participant(email: string) {
  const {
    rows: [row],
  } = await getPool().query<Person & { contact_id: string | null }>(
    "select * from event_participants where email=$1",
    [email],
  );
  return { ...row!, token: linkToken(row!, eventLinkKeys()) };
}

it("limits staff access to active organisers and respects the module switch", async () => {
  const { cookie } = await login();
  const viewer = await login("viewer");
  const owner = await login("superadmin");
  const key = await createApiKey({ role: "admin" });
  expect((await request("GET", api)).status).toBe(401);
  expect((await request("GET", api, { token: key.token })).status).toBe(403);
  expect((await post(api, draft, viewer.cookie)).status).toBe(403);
  expect((await request("GET", "/api/v1/openapi.json")).body.paths["/events/{id}"]).toBeTruthy();
  const created = await post(api, draft, cookie);
  const path = api + "/" + created.body.id;
  const ctx = contextFor(owner.user);
  const live = await publish(cookie);
  await expect(changeModule(ctx, "events", false)).rejects.toMatchObject({ status: 409 });
  expect((await post(live.path + "/status", { status: "cancelled", revision: 2 }, cookie)).status).toBe(200);
  expect((await post(live.page, {})).body.event.status).toBe("cancelled");
  await changeModule(ctx, "events", false);
  expect((await request("GET", api, { cookie })).status).toBe(404);
  expect((await post(path + "/status", { status: "published", revision: 1 }, cookie)).status).toBe(404);
  expect((await post(live.page, {})).status).toBe(404);
  await changeModule(ctx, "events", true);
  expect((await request("GET", path, { cookie })).status).toBe(200);
  expect((await post(path + "/delete", { revision: 1 }, cookie)).status).toBe(200);
  expect((await request("GET", path, { cookie })).status).toBe(404);
});

it("accepts the links of earlier emails after ENCRYPTION_KEY changes, until the old key goes", async () => {
  const { cookie } = await login();
  const { registration, page } = await publish(cookie);
  await post(registration, { name: "Guest", email: "guest@example.org", answers });
  const { token } = await participant("guest@example.org");
  const old = process.env.ENCRYPTION_KEY!;
  const next = Buffer.alloc(32, 8).toString("base64");
  try {
    process.env.ENCRYPTION_KEY = `${next},${old}`;
    resetConfigForTests();
    expect((await post(page, { token })).status).toBe(200);
    const { token: current } = await participant("guest@example.org");
    expect(current).not.toBe(token);
    process.env.ENCRYPTION_KEY = next;
    resetConfigForTests();
    expect((await post(page, { token })).status).toBe(404);
    expect((await post(page, { token: current })).status).toBe(200);
  } finally {
    process.env.ENCRYPTION_KEY = old;
    resetConfigForTests();
  }
});

it("verifies public guests before linking contacts and allocating seats, then promotes in order", async () => {
  const { cookie } = await login();
  const { path, page, registration } = await publish(cookie);
  const address = "first@example.org";
  const signup = { name: "First guest", email: address, answers };
  expect((await post(page, {})).body.sessions[0].meetingUrl).toBe("");
  expect((await post(registration, { ...signup, answers: { [field.id]: "Other choice" } })).status).toBe(400);
  expect(
    (await request("POST", registration, { body: signup, headers: { origin: "https://outside.example" } }))
      .status,
  ).toBe(403);
  expect(await getDb().select().from(eventParticipants)).toHaveLength(0);
  expect((await post(registration, signup)).body).toEqual({ ok: true });
  const first = await participant(address);
  expect(first).toMatchObject({ state: "pending", contact_id: null });
  expect(await getDb().select().from(contacts)).toHaveLength(0);
  expect((await post(guest + "/confirm", { token: first.token + "x" })).status).toBe(404);
  const token = first.token;
  for (const res of await Promise.all([
    post(guest + "/confirm", { token }),
    post(guest + "/confirm", { token }),
  ])) {
    expect(res.body).toEqual({ state: "registered" });
  }
  expect(await getDb().select().from(contacts)).toHaveLength(1);
  expect((await participant(address)).contact_id).toBeTruthy();
  expect((await post(page, { token })).body.sessions[0].meetingUrl).toBe(session.meetingUrl);
  expect((await post(registration, signup)).body).toEqual({ ok: true });
  const other = "second@example.org";
  await post(registration, { ...signup, email: other });
  const second = await participant(other);
  expect((await post(guest + "/confirm", { token: second.token })).body).toEqual({ state: "waitlisted" });
  expect((await post(page, { token: second.token })).body.sessions[0].meetingUrl).toBe("");
  expect((await post(guest + "/cancel", { token })).status).toBe(200);
  expect((await post(page, { token })).status).toBe(404);
  const promoted = await participant(other);
  expect(promoted.state).toBe("registered");
  const person = api + "/participants/" + promoted.id;
  expect((await post(person, { action: "check-in" }, cookie)).status).toBe(200);
  const history = api + "/by-contact/" + promoted.contact_id;
  expect(contactEventsSchema.parse((await request("GET", history, { cookie })).body).items).toMatchObject([
    { state: "attended", starts: session.starts },
  ]);
  expect((await post(person, { action: "undo" }, cookie)).status).toBe(200);
  expect((await request("GET", history, { cookie })).body.items).toMatchObject([{ state: "registered" }]);
  expect((await post(path + "/status", { status: "cancelled", revision: 2 }, cookie)).status).toBe(200);
  expect((await participant(other)).state).toBe("cancelled");
});

it("keeps the contact profile and invitation private while exposing the complete roster to the organiser", async () => {
  const { cookie } = await login();
  const other = await login();
  const address = "hidden@example.org";
  const hidden = await insertContact({ ownerId: other.user.id, email: address, notes: "Secret history" });
  const { path, page, bulk, registration } = await publish(cookie, "invitation");
  expect((await post(page, {})).status).toBe(404);
  expect((await request("GET", path, { cookie: other.cookie })).status).toBe(404);
  expect((await post(bulk, { revision: 2, action: "preview", segmentId: randomUUID() }, cookie)).status).toBe(
    403,
  );
  const emails = [address, "new@example.org"];
  expect((await post(bulk, { revision: 2, action: "send", emails }, cookie)).body.queued).toBe(2);
  const invited = await participant(address);
  expect(invited.contact_id).toBe(hidden.id);
  expect((await participant(emails[1]!)).contact_id).toBeTruthy();
  const signup = { email: address, answers, name: "Guest" };
  expect((await post(registration, signup)).body).toEqual({ ok: true });
  expect((await participant(address)).state).toBe("invited");
  const accepted = await post(registration, { ...signup, token: invited.token });
  expect(accepted.body.state).toBe("registered");
  expect((await post(page, { token: invited.token })).status).toBe(404);
  expect((await post(page, { token: accepted.body.token })).status).toBe(200);
  const roster = (await request("GET", path, { cookie })).body;
  expect(detailsSchema.parse(roster).people).toHaveLength(2);
  expect(roster.people).toContainEqual(expect.objectContaining({ name: "Guest", email: address, answers }));
  for (const secret of [hidden.id, "Secret history", invited.link_secret, "contact_id", "contactId"])
    expect(JSON.stringify(roster)).not.toContain(secret);
  const history = api + "/by-contact/" + hidden.id;
  expect((await request("GET", history, { cookie })).status).toBe(404);
  expect((await request("GET", history, { cookie: other.cookie })).body.items).toEqual([]);
  expect((await request("GET", path, { cookie: other.cookie })).status).toBe(404);
});

it("rechecks readable segment members and opt-outs at send time even with Mailings off", async () => {
  const { cookie, user } = await login("manager");
  const admin = contextFor(await createUser({ role: "superadmin" }));
  await changeModule(admin, "mailings", false);
  const { bulk, occurrence } = await publish(cookie);
  const mine = async (email: string) => insertContact({ ownerId: user.id, email });
  const allowed = await mine("allowed@example.org"),
    opted = await mine("opted@example.org"),
    removed = await mine("removed@example.org");
  const added = await mine("added@example.org"),
    hidden = await insertContact({ email: "secret@example.org" });
  const ctx = contextFor(user);
  const segment = await createSegment(ctx, {
    name: "Workshop",
    type: "static",
    contactIds: [allowed.id, opted.id, removed.id],
  });
  await addSegmentMembers(admin, segment.id, { contactIds: [hidden.id] });
  const base = { revision: 2, segmentId: segment.id };
  const preview = await post(bulk, { ...base, action: "preview" }, cookie);
  expect(preview.body.rows).toHaveLength(3);
  expect(JSON.stringify(preview.body)).not.toContain("secret@example.org");
  expect(await getDb().select().from(eventParticipants)).toHaveLength(0);
  await suppress(getDb(), { email: opted.email!, reason: "unsubscribed", source: "test" });
  await removeSegmentMembers(ctx, segment.id, { contactIds: [removed.id] });
  await addSegmentMembers(ctx, segment.id, { contactIds: [added.id] });
  const input = { ...base, action: "send", emails: [allowed.email, opted.email, removed.email] };
  const sent = await post(bulk, input, cookie);
  expect(sent.body.queued).toBe(1);
  expect(sent.body.rows).toContainEqual({ email: opted.email, status: "suppressed" });
  expect((await post(bulk, input, cookie)).body.queued).toBe(0);
  expect((await post(api + "/invite/" + occurrence, { email: opted.email }, cookie)).status).toBe(409);
  expect(await getDb().select().from(eventParticipants)).toMatchObject([
    { contactId: allowed.id, state: "invited" },
  ]);
  const delivery = await getDb().select().from(eventDeliveries);
  expect(delivery.map((d) => d.kind).sort()).toEqual(["invited", "rsvp"]);
});

it("reschedules a live reminder without sending a new confirmation or accepting stale edits", async () => {
  const { cookie } = await login();
  const { path, occurrence, registration } = await publish(cookie);
  const email = "registered@example.org";
  await post(registration, { answers, email, name: "Guest" });
  const person = await participant(email);
  await post(guest + "/confirm", { token: person.token });
  const edit = { ...draft, sessions: [{ ...session, id: occurrence }], revision: 2, reminderHours: 12 };
  expect((await post(path + "/edit", edit, cookie)).status).toBe(200);
  expect((await post(path + "/edit", edit, cookie)).status).toBe(409);
  const rows = await getDb()
    .select()
    .from(eventDeliveries)
    .where(eq(eventDeliveries.participantId, person.id));
  expect(rows.filter((row) => row.kind === "registered")).toHaveLength(1);
  expect(rows.filter((row) => row.kind === "reminder")).toMatchObject([
    { due: new Date(Date.parse(session.starts) - 12 * 3600_000) },
  ]);
  expect((await post(path + "/edit", { ...edit, revision: 3, reminderHours: 0 }, cookie)).status).toBe(200);
  expect(
    await getDb().select().from(eventDeliveries).where(eq(eventDeliveries.kind, "reminder")),
  ).toHaveLength(0);
});

it("serialises competing confirmations and promotes the waiting guest when seats increase", async () => {
  const { cookie } = await login();
  const { path, occurrence, registration } = await publish(cookie);
  const emails = ["a@example.org", "b@example.org"];
  for (const email of emails) await post(registration, { answers, email, name: "Guest" });
  const guests = await Promise.all(emails.map(participant));
  const results = await Promise.all(guests.map(({ token }) => post(guest + "/confirm", { token })));
  expect(results.map((result) => result.body.state).sort()).toEqual(["registered", "waitlisted"]);
  const edit = { ...draft, sessions: [{ ...session, id: occurrence, capacity: 2 }], revision: 2 };
  expect((await post(path + "/edit", edit, cookie)).status).toBe(200);
  expect((await Promise.all(emails.map(participant))).map((person) => person.state)).toEqual([
    "registered",
    "registered",
  ]);
  const reduce = { ...edit, sessions: [{ ...session, id: occurrence }], revision: 3 };
  expect((await post(path + "/edit", reduce, cookie)).status).toBe(409);
  expect(await getDb().select().from(contacts)).toHaveLength(2);
});

it("keeps a migrated no-show's seat and promotes the first waiting guest only when capacity grows", async () => {
  const { cookie } = await login();
  const { path, occurrence, registration } = await publish(cookie);
  for (const state of ["no_show", "waitlisted"]) {
    const contact = await insertContact({ email: state + "@example.org" });
    await getDb().insert(eventParticipants).values({
      contactId: contact.id,
      email: contact.email,
      state,
      occurrenceId: occurrence,
    });
  }
  const email = "later@example.org";
  await post(registration, { answers, email, name: "Later guest" });
  const { token } = await participant(email);
  expect((await post(guest + "/confirm", { token })).body).toEqual({ state: "waitlisted" });
  const edit = { ...draft, sessions: [{ ...session, id: occurrence, capacity: 2 }], revision: 2 };
  expect((await post(path + "/edit", edit, cookie)).status).toBe(200);
  expect((await participant("waitlisted@example.org")).state).toBe("registered");
  expect((await participant(email)).state).toBe("waitlisted");
  const reduce = { ...edit, sessions: [{ ...session, id: occurrence }], revision: 3 };
  expect((await post(path + "/edit", reduce, cookie)).status).toBe(409);
});

it("issues a migrated booking link only once after the organiser checks the guest", async () => {
  const { cookie } = await login();
  const { path, occurrence } = await publish(cookie);
  const contact = await insertContact({ email: "legacy@example.org" });
  const [person] = await getDb()
    .insert(eventParticipants)
    .values({ contactId: contact.id, email: contact.email, state: "registered", occurrenceId: occurrence })
    .returning();
  const action = api + "/participants/" + person!.id;
  expect((await request("GET", path, { cookie })).body.people[0].needsLink).toBe(true);
  expect((await post(action, { action: "reissue" }, (await login()).cookie)).status).toBe(404);
  expect((await post(action, { action: "reissue" }, cookie)).status).toBe(200);
  expect((await post(action, { action: "reissue" }, cookie)).status).toBe(404);
  expect((await request("GET", path, { cookie })).body.people[0]).toMatchObject({
    needsLink: false,
    state: "registered",
  });
  expect(await getDb().select({ kind: eventDeliveries.kind }).from(eventDeliveries)).toEqual([
    { kind: "registered" },
  ]);
});

it("cancels an event for the guests it still concerns and keeps past attendance", async () => {
  const { cookie } = await login();
  const { path, occurrence } = await publish(cookie);
  const pool = getPool();
  const addSession = async (title: string, starts: number, ends: number) =>
    (
      await pool.query<{ id: string }>(
        "insert into event_occurrences(event_id,title,starts,ends,capacity) values ($1,$2,$3,$4,9) returning id",
        [path.split("/").at(-1), title, future(starts), future(ends)],
      )
    ).rows[0]!.id;
  const over = await addSession("Over", -3, -2);
  const running = await addSession("Running", -1, 1);
  const guests = [
    ["over-attended", over, "attended", "attended"],
    ["over-absent", over, "registered", "registered"],
    ["running-attended", running, "attended", "attended"],
    ["running-expected", running, "registered", "cancelled"],
    ["future-early", occurrence, "attended", "cancelled"],
    ["future-invited", occurrence, "invited", "cancelled"],
  ] as const;
  await getDb()
    .insert(eventParticipants)
    .values(
      guests.map(([name, occurrenceId, state]) => ({ email: name + "@example.org", occurrenceId, state })),
    );
  expect((await post(path + "/status", { status: "cancelled", revision: 2 }, cookie)).status).toBe(200);
  const { rows } = await pool.query<{ email: string; state: string; mails: number }>(
    `select p.email,p.state,count(d.id)::int mails from event_participants p
     left join event_deliveries d on d.participant_id=p.id and d.kind='cancelled' group by p.id`,
  );
  expect(Object.fromEntries(rows.map((row) => [row.email.split("@")[0], [row.state, row.mails]]))).toEqual(
    Object.fromEntries(guests.map(([name, , , state]) => [name, [state, state === "cancelled" ? 1 : 0]])),
  );
});

it("keeps trying event mail for about a day, then lets staff send it again", async () => {
  const { cookie } = await login();
  const { path, registration } = await publish(cookie);
  const email = uniqueAddress();
  await setSystemEmail("smtp://127.0.0.1:9"); // The mail server is down.
  await post(registration, { answers, email, name: "Guest" });
  const pool = getPool();
  let minutes = 0;
  for (let attempt = 1; attempt <= 8; attempt += 1) {
    await runTask("events.deliver", {});
    const { rows } = await pool.query<{ attempts: number; wait: number }>(
      "select attempts,round(extract(epoch from due-now())/60)::int as wait from event_deliveries",
    );
    expect(rows[0]!.attempts).toBe(attempt);
    if (attempt < 8) minutes += rows[0]!.wait;
    await pool.query("update event_deliveries set due=now()");
  }
  expect(minutes / 60).toBeGreaterThan(21);

  await setSystemEmail();
  await runTask("events.deliver", {});
  expect(await mailTo(email, 0)).toHaveLength(0);
  const [guest] = (await request("GET", path, { cookie })).body.people;
  expect(guest).toMatchObject({ state: "pending", needsLink: true });
  expect((await post(`${api}/participants/${guest.id}`, { action: "reissue" }, cookie)).status).toBe(200);
  await runTask("events.deliver", {});
  expect(await mailTo(email)).toHaveLength(1);
  expect((await request("GET", path, { cookie })).body.people[0].needsLink).toBe(false);
});
