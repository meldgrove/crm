import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { getDb } from "../../db/client";
import { eventRegistrations } from "../../db/schema";
import { request, resetDatabase } from "../../test/helpers";
import { createEvent, insertContact, session } from "./test-support";

describe("event report", () => {
  beforeEach(resetDatabase);

  it("counts statuses, RSVPs, attendance and registrations per day over readable contacts", async () => {
    const { user, cookie } = await session();
    const event = await createEvent(cookie, { capacity: 10, timeZone: "Europe/Vienna" });
    const statuses = [
      "registered",
      "registered",
      "attended",
      "attended",
      "attended",
      "no_show",
      "waitlisted",
      "cancelled",
      "pending",
    ] as const;
    for (const [index, status] of statuses.entries()) {
      const contact = await insertContact({ firstName: `P${index}`, ownerId: user.id });
      await getDb()
        .insert(eventRegistrations)
        .values({
          eventId: event.id,
          contactId: contact.id,
          status,
          // 23:30 UTC is already the next day in Vienna.
          registeredAt: new Date(index < 4 ? "2030-05-01T23:30:00Z" : "2030-05-03T08:00:00Z"),
          invitedAt: index === 0 ? new Date() : null,
          rsvp: index === 0 ? "accepted" : null,
        });
    }
    const hidden = await insertContact({ firstName: "Hidden" });
    await getDb()
      .insert(eventRegistrations)
      .values({ eventId: event.id, contactId: hidden.id, status: "registered" });
    const report = await request("GET", `/api/v1/events/${event.id}/report`, { cookie });
    expect(report.status).toBe(200);
    expect(report.body).toMatchObject({
      counts: { registered: 2, attended: 3, no_show: 1, waitlisted: 1, cancelled: 1, pending: 1, invited: 1 },
      rsvp: { accepted: 1, declined: 0, maybe: 0, none: 0 },
      capacity: 10,
      // Every registration holding a place, the hidden one too.
      placesTaken: 7,
      registrationsPerDay: [
        { date: "2030-05-02", count: 4 },
        { date: "2030-05-03", count: 4 },
      ],
    });
    expect(report.body.attendanceRate).toBeCloseTo(3 / 6);
    const outsider = await session();
    expect(
      (await request("GET", `/api/v1/events/${event.id}/report`, { cookie: outsider.cookie })).status,
    ).toBe(404);
    const [row] = await getDb()
      .select()
      .from(eventRegistrations)
      .where(eq(eventRegistrations.contactId, hidden.id));
    expect(row!.status).toBe("registered");
  });
});
