import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { getDb } from "../../db/client";
import { contacts, eventRegistrations, events, settings } from "../../db/schema";
import { createApp } from "../../http/app";
import { resetConfigForTests } from "../../config";
import { createTeam, request, resetDatabase, setSystemEmail } from "../../test/helpers";
import { mailpitMessage, mailTo, runJobs, uniqueAddress } from "../../email/test-support";
import { CAPTCHA_FIELD } from "../../public/captcha";
import { HONEYPOT_FIELD } from "../../public/intake";
import {
  createEvent,
  inDays,
  insertContact,
  linkIn,
  outbox,
  session,
  solveCaptcha,
  subscribeAll,
  webhookTopics,
} from "./test-support";

let app: ReturnType<typeof createApp>;

beforeAll(() => {
  process.env.PUBLIC_CAPTCHA_DIFFICULTY = "1000";
  resetConfigForTests();
  app = createApp();
});

afterAll(() => {
  delete process.env.PUBLIC_CAPTCHA_DIFFICULTY;
  resetConfigForTests();
});

async function get(path: string, headers: Record<string, string> = {}) {
  const response = await app.request(path, { headers });
  return { status: response.status, html: await response.text(), headers: response.headers };
}

async function post(path: string, fields: Record<string, string | string[]>) {
  const body = new URLSearchParams();
  for (const [key, value] of Object.entries(fields)) {
    for (const item of Array.isArray(value) ? value : [value]) body.append(key, item);
  }
  const response = await app.request(path, { method: "POST", body });
  return { status: response.status, html: await response.text(), headers: response.headers };
}

function challengeOf(html: string): string {
  const match = /data-challenge="([^"]+)"/.exec(html);
  if (!match) throw new Error("no challenge in page");
  return match[1]!;
}

/** Opens the event page and submits its registration form. */
async function registerVia(slug: string, fields: Record<string, string | string[]>, query = "") {
  const page = await get(`/public/events/${slug}${query}`);
  return post(`/public/events/${slug}/register${query}`, {
    first_name: "Robin",
    last_name: "Example",
    consent: "yes",
    ...fields,
    [CAPTCHA_FIELD]: solveCaptcha(challengeOf(page.html)),
  });
}

const decode = (value: string) => value.replace(/&amp;/g, "&");

async function publishedEvent(cookie: string, body: Record<string, unknown> = {}) {
  const event = await createEvent(cookie, { title: "Garden day", ...body });
  await request("POST", `/api/v1/events/${event.id}/publish`, { cookie, body: {} });
  return event;
}

async function registrationOf(email: string) {
  const [contact] = await getDb().select().from(contacts).where(eq(contacts.email, email));
  if (!contact) return null;
  const [registration] = await getDb()
    .select()
    .from(eventRegistrations)
    .where(eq(eventRegistrations.contactId, contact.id));
  return { contact, registration };
}

describe("public event pages", () => {
  beforeEach(resetDatabase);

  it("shows the event with sessions, the calendar link and the form, in the event's language", async () => {
    const { cookie } = await session();
    const event = await publishedEvent(cookie, {
      locale: "de",
      startAt: "2030-06-12T12:00:00.000Z",
      endAt: "2030-06-12T16:00:00.000Z",
      locationName: "Gemeindesaal",
      description: "<p>Bring <strong>tools</strong></p>",
      capacity: 20,
      isOnline: true,
      onlineUrl: "https://meet.example.org/secret-room",
    });
    await request("POST", `/api/v1/events/${event.id}/sessions`, {
      cookie,
      body: { title: "Opening", startAt: "2030-06-12T12:15:00.000Z", speakers: "Kim Example" },
    });
    await request("POST", `/api/v1/events/${event.id}/registration-fields`, {
      cookie,
      body: {
        label: "Diet",
        type: "select",
        options: [{ value: "veg", label: "Vegetarian" }],
        isRequired: true,
      },
    });
    const page = await get(`/public/events/${event.slug}`);
    expect(page.status).toBe(200);
    expect(page.html).toContain('<html lang="de">');
    expect(page.html).toContain("Garden day");
    expect(page.html).toContain("Mittwoch, 12. Juni 2030, 14:00–18:00 MESZ");
    expect(page.html).toContain("Gemeindesaal");
    expect(page.html).toContain("<p>Bring <strong>tools</strong></p>");
    expect(page.html).toContain("Opening");
    expect(page.html).toContain("Mit Kim Example");
    expect(page.html).toContain(`href="/public/events/${event.slug}/ics"`);
    expect(page.html).toContain("Noch 20 Plätze frei");
    expect(page.html).toContain('name="q_diet"');
    expect(page.html).toContain(`name="${HONEYPOT_FIELD}"`);
    expect(page.html).not.toContain("secret-room");
    expect(page.headers.get("cache-control")).toBe("no-store");

    const english = await get(`/public/events/${event.slug}?lang=en`);
    expect(english.html).toContain('<html lang="en">');
    expect(english.html).toContain("Wednesday, 12 June 2030, 14:00–18:00 CEST");

    const ics = await app.request(`/public/events/${event.slug}/ics`);
    expect(ics.headers.get("content-type")).toContain("text/calendar");
    const text = await ics.text();
    expect(text).toContain("SUMMARY:Garden day");
    expect(text).toContain("DTSTART:20300612T120000Z");
    expect(text).not.toContain("secret-room");
  });

  it("runs the double opt-in: register, confirm, manage, change answers and cancel", async () => {
    await setSystemEmail();
    await subscribeAll();
    const team = await createTeam();
    const { user, cookie } = await session();
    const event = await publishedEvent(cookie, { teamId: team.id, capacity: 1 });
    await request("POST", `/api/v1/events/${event.id}/registration-fields`, {
      cookie,
      body: { label: "Note", type: "text" },
    });
    const email = uniqueAddress("robin");

    const result = await registerVia(event.slug, { email, q_note: "First answer" });
    expect(result.status).toBe(200);
    expect(result.html).toContain("Please check your inbox");
    const pending = await registrationOf(email);
    expect(pending!.contact).toMatchObject({
      firstName: "Robin",
      lastName: "Example",
      ownerId: user.id,
      teamId: team.id,
    });
    expect(pending!.registration).toMatchObject({
      status: "pending",
      source: "public",
      unverifiedMatch: false,
    });
    expect(pending!.registration!.answers).toEqual({ note: "First answer" });
    expect(await webhookTopics()).not.toContain("event.registration_created");
    // Pending registrations hold no place.
    expect((await request("GET", `/api/v1/events/${event.id}`, { cookie })).body.placesTaken).toBe(0);

    // Registering again re-sends the link and keeps the first answers.
    const repeat = await registerVia(event.slug, { email, q_note: "Second answer" });
    expect(repeat.html).toBe(result.html);
    const mails = await outbox(email);
    expect(mails.map((mail) => mail.kind)).toEqual(["event.confirm-link", "event.confirm-link"]);
    expect((await registrationOf(email))!.registration!.answers).toEqual({ note: "First answer" });
    const confirmUrl = decode(
      linkIn(mails[1]!.bodyText, "http://localhost:3000/public/events/confirm?token="),
    );
    expect(confirmUrl).toBe(
      decode(linkIn(mails[0]!.bodyText, "http://localhost:3000/public/events/confirm?token=")),
    );

    // GET shows a button and changes nothing.
    const path = confirmUrl.replace("http://localhost:3000", "");
    const confirmPage = await get(path);
    expect(confirmPage.status).toBe(200);
    expect(confirmPage.html).toContain("Confirm registration");
    expect((await registrationOf(email))!.registration!.status).toBe("pending");
    const token = new URL(confirmUrl).searchParams.get("token")!;
    const confirmed = await post("/public/events/confirm?lang=en", { token });
    expect(confirmed.html).toContain("You&#39;re registered");
    expect((await registrationOf(email))!.registration!.status).toBe("registered");
    expect(await webhookTopics()).toContain("event.registration_created");
    const registeredMail = (await outbox(email)).at(-1)!;
    expect(registeredMail.kind).toBe("event.registered");
    expect(registeredMail.attachments).toHaveLength(1);
    expect(Buffer.from(registeredMail.attachments[0]!.content, "base64").toString()).toContain(
      "BEGIN:VCALENDAR",
    );
    // The link works once.
    expect((await post("/public/events/confirm", { token })).status).toBe(410);

    // Someone else joins the waitlist (no confirmation needed for the test: staff add).
    const waiting = await insertContact({ email: uniqueAddress("wait"), ownerId: user.id });
    const waitlisted = await request("POST", `/api/v1/events/${event.id}/registrations`, {
      cookie,
      body: { contactId: waiting.id },
    });
    expect(waitlisted.body.status).toBe("waitlisted");

    const manageUrl = decode(
      linkIn(registeredMail.bodyText, "http://localhost:3000/public/events/manage?token="),
    );
    const manageToken = new URL(manageUrl).searchParams.get("token")!;
    const manage = await get(manageUrl.replace("http://localhost:3000", ""));
    expect(manage.html).toContain("Registered");
    expect(manage.html).toContain('value="First answer"');
    const saved = await post("/public/events/manage", {
      token: manageToken,
      action: "answers",
      q_note: "Changed",
    });
    expect(saved.html).toContain("Your answers are saved");
    const afterSave = (await registrationOf(email))!.registration!;
    expect(afterSave).toMatchObject({ status: "registered", answers: { note: "Changed" } });

    const noConfirm = await post("/public/events/manage", { token: manageToken, action: "cancel" });
    expect(noConfirm.status).toBe(422);
    const cancelled = await post("/public/events/manage", {
      token: manageToken,
      action: "cancel",
      confirm: "yes",
    });
    expect(cancelled.html).toContain("Registration cancelled");
    expect((await registrationOf(email))!.registration!.status).toBe("cancelled");
    const [promoted] = await getDb()
      .select()
      .from(eventRegistrations)
      .where(eq(eventRegistrations.id, waitlisted.body.id));
    expect(promoted!.status).toBe("registered");
    // Cancelled registrations can't be changed publicly.
    const locked = await post("/public/events/manage", {
      token: manageToken,
      action: "answers",
      q_note: "Again",
    });
    expect(locked.status).toBe(409);
    expect(locked.html).toContain("can&#39;t be changed here");

    // The confirmation goes out through SMTP with the calendar file.
    await runJobs(["email.send-outbound"]);
    const delivered = await mailTo(email, 4);
    const registeredDelivery = delivered.find((message) => message.Subject.startsWith("You're registered"));
    expect(registeredDelivery).toBeDefined();
    const full = await mailpitMessage(registeredDelivery!.ID);
    expect(full.Text).toContain("Hello Robin Example,");
  });

  it("acknowledges repeat registrations neutrally and emails the manage link", async () => {
    const { cookie } = await session();
    const event = await publishedEvent(cookie, { requireConfirmation: false });
    const email = uniqueAddress("repeat");
    const first = await registerVia(event.slug, { email });
    expect(first.html).toContain("We&#39;ve sent an email with the details");
    expect((await registrationOf(email))!.registration!.status).toBe("registered");
    const second = await registerVia(event.slug, { email, first_name: "Someone", last_name: "Else" });
    expect(second.status).toBe(first.status);
    expect(second.html).toContain("We&#39;ve sent an email with the details");
    expect((await outbox(email)).map((mail) => mail.kind)).toEqual(["event.registered", "event.existing"]);
    const existing = (await outbox(email))[1]!;
    expect(existing.bodyText).toContain("You already have a registration");
    expect(existing.bodyText).toContain("Hello Robin Example,");
    expect(existing.bodyText).toContain("/public/events/manage?token=");
  });

  it("links an existing contact without changing it and greets by the name on file", async () => {
    const { user, cookie } = await session();
    const event = await publishedEvent(cookie);
    const email = uniqueAddress("known");
    const known = await insertContact({
      firstName: "Ada",
      lastName: "Original",
      email,
      ownerId: user.id,
      phone: "+43 1 234",
    });
    await registerVia(event.slug, { email: email.toUpperCase(), first_name: "Mallory", last_name: "Typed" });
    const [after] = await getDb().select().from(contacts).where(eq(contacts.id, known.id));
    expect(after).toMatchObject({
      firstName: "Ada",
      lastName: "Original",
      phone: "+43 1 234",
      version: known.version,
    });
    const [registration] = await getDb()
      .select()
      .from(eventRegistrations)
      .where(eq(eventRegistrations.contactId, known.id));
    expect(registration).toMatchObject({ status: "pending", unverifiedMatch: true });
    const [mail] = await outbox(email);
    expect(mail!.bodyText).toContain("Hello Ada Original,");
    expect(mail!.bodyText).not.toContain("Mallory");
    expect(await getDb().select().from(contacts)).toHaveLength(1);
  });

  it("explains why registration is unavailable and refuses posts", async () => {
    const { cookie } = await session();
    const cases: [Record<string, unknown>, string][] = [
      [{ registrationOpen: false }, "Registration for this event is closed."],
      [
        { registrationDeadline: new Date(Date.now() - 60_000).toISOString() },
        "The registration deadline has passed.",
      ],
      [{ capacity: 1, waitlistEnabled: false }, "This event is fully booked."],
    ];
    for (const [index, [body, text]] of cases.entries()) {
      const event = await publishedEvent(cookie, { title: `Case ${index}`, ...body });
      if (body.capacity) {
        const [contact] = await getDb().insert(contacts).values({ firstName: "Full" }).returning();
        await getDb()
          .insert(eventRegistrations)
          .values({ eventId: event.id, contactId: contact!.id, status: "registered" });
      }
      const page = await get(`/public/events/${event.slug}`);
      expect(page.html, text).toContain(text);
      expect(page.html).not.toContain("data-captcha");
      const refused = await post(`/public/events/${event.slug}/register`, {
        first_name: "A",
        last_name: "B",
        email: uniqueAddress(),
        consent: "yes",
      });
      expect(refused.status).toBe(422);
    }
    const cancelled = await publishedEvent(cookie, { title: "Cancelled one" });
    await request("POST", `/api/v1/events/${cancelled.id}/cancel`, { cookie, body: {} });
    expect((await get(`/public/events/${cancelled.slug}`)).html).toContain("This event has been cancelled.");
    const past = await publishedEvent(cookie, { title: "Past one", startAt: inDays(-3) });
    expect((await get(`/public/events/${past.slug}`)).html).toContain("This event has already taken place.");
    const draft = await createEvent(cookie, { title: "Draft one" });
    expect((await get(`/public/events/${draft.slug}`)).status).toBe(404);
    // A valid submission to a closed event is refused too.
    const closed = await publishedEvent(cookie, { title: "Closed later" });
    const page = await get(`/public/events/${closed.slug}`);
    await getDb().update(events).set({ registrationOpen: false }).where(eq(events.id, closed.id));
    const late = await post(`/public/events/${closed.slug}/register`, {
      first_name: "A",
      last_name: "B",
      email: uniqueAddress(),
      consent: "yes",
      [CAPTCHA_FIELD]: solveCaptcha(challengeOf(page.html)),
    });
    expect(late.status).toBe(409);
    expect(late.html).toContain("Registration for this event is closed.");
  });

  it("checks the captcha, the honeypot, required fields and the rate limit", async () => {
    const { cookie } = await session();
    const event = await publishedEvent(cookie);
    const missing = await post(`/public/events/${event.slug}/register`, {
      first_name: "A",
      last_name: "B",
      email: uniqueAddress(),
      consent: "yes",
    });
    expect(missing.status).toBe(422);
    expect(missing.html).toContain("The security check failed");
    const invalid = await registerVia(event.slug, { email: "not-an-address", consent: "" });
    expect(invalid.status).toBe(422);
    expect(invalid.html).toContain("Enter a valid email address.");
    expect(invalid.html).toContain("Please confirm to continue.");
    expect(invalid.html).toContain('value="Robin"');
    const trapped = await registerVia(event.slug, {
      email: uniqueAddress(),
      [HONEYPOT_FIELD]: "http://spam.example.org",
    });
    expect(trapped.status).toBe(400);
    expect(await getDb().select().from(eventRegistrations)).toHaveLength(0);
    let limited = 0;
    for (let attempt = 0; attempt < 10; attempt++) {
      const response = await post(`/public/events/${event.slug}/register`, { first_name: "x" });
      if (response.status === 429) limited++;
    }
    expect(limited).toBeGreaterThan(0);
  });

  it("refuses expired, unknown and closed confirmation links neutrally", async () => {
    const { cookie } = await session();
    const event = await publishedEvent(cookie, { capacity: 1, waitlistEnabled: false });
    const email = uniqueAddress("late");
    await registerVia(event.slug, { email });
    const url = decode(
      linkIn((await outbox(email))[0]!.bodyText, "http://localhost:3000/public/events/confirm?token="),
    );
    const token = new URL(url).searchParams.get("token")!;
    expect((await get("/public/events/confirm?token=nope")).status).toBe(410);

    // Someone took the last place meanwhile: no waitlist, so nothing is confirmed.
    const [contact] = await getDb().insert(contacts).values({ firstName: "Quick" }).returning();
    await getDb()
      .insert(eventRegistrations)
      .values({ eventId: event.id, contactId: contact!.id, status: "registered" });
    const full = await post("/public/events/confirm", { token });
    expect(full.html).toContain("fully booked");
    expect((await registrationOf(email))!.registration!.status).toBe("pending");

    await getDb().update(events).set({ registrationOpen: false }).where(eq(events.id, event.id));
    const closed = await get(`/public/events/confirm?token=${token}`);
    expect(closed.html).toContain("Registration is closed");

    await getDb()
      .update(eventRegistrations)
      .set({ confirmationExpiresAt: new Date(Date.now() - 1000) });
    await getDb().update(events).set({ registrationOpen: true }).where(eq(events.id, event.id));
    expect((await post("/public/events/confirm", { token })).status).toBe(410);
  });

  it("lets an invited contact accept on the manage page and locks checked-in registrations", async () => {
    const { user, cookie } = await session();
    const event = await publishedEvent(cookie);
    const email = uniqueAddress("invited");
    const contact = await insertContact({ email, ownerId: user.id });
    const { manageToken } = await import("./links");
    const { newRegistrationId } = await import("./registrations");
    const ids = newRegistrationId();
    await getDb()
      .insert(eventRegistrations)
      .values({
        ...ids,
        eventId: event.id,
        contactId: contact.id,
        status: "pending",
        source: "invitation",
        invitedAt: new Date(),
      });
    const token = manageToken(ids.id);
    const page = await get(`/public/events/manage?token=${token}`);
    expect(page.html).toContain("You&#39;re invited");
    const accepted = await post("/public/events/manage", { token, action: "accept" });
    expect(accepted.html).toContain("Your place is confirmed");
    const [row] = await getDb().select().from(eventRegistrations).where(eq(eventRegistrations.id, ids.id));
    expect(row).toMatchObject({ status: "registered", rsvp: "accepted" });
    expect((await outbox(email)).map((mail) => mail.kind)).toEqual(["event.registered"]);

    await request("POST", `/api/v1/registrations/${ids.id}/check-in`, { cookie });
    const locked = await get(`/public/events/manage?token=${token}`);
    expect(locked.html).toContain("can&#39;t be changed here");
    expect(locked.html).not.toContain('value="cancel"');
    expect((await post("/public/events/manage", { token, action: "cancel", confirm: "yes" })).status).toBe(
      409,
    );
  });

  it("lists published, listed, upcoming events when the setting is on", async () => {
    const { cookie } = await session();
    await publishedEvent(cookie, { title: "Upcoming" });
    await publishedEvent(cookie, { title: "Unlisted", isListed: false });
    await publishedEvent(cookie, { title: "Over", startAt: inDays(-2) });
    await createEvent(cookie, { title: "Still draft" });
    const list = await get("/public/events");
    expect(list.status).toBe(200);
    expect(list.html).toContain("Upcoming");
    for (const hidden of ["Unlisted", "Over", "Still draft"]) expect(list.html).not.toContain(hidden);
    await getDb().insert(settings).values({ key: "publicEventsPage", value: false });
    expect((await get("/public/events")).status).toBe(404);
  });
});
