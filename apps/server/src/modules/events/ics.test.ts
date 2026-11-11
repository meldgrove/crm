import { describe, expect, it } from "vitest";
import { buildIcs, icsAttachment, type IcsEvent } from "./ics";
import { formatWhen } from "./format";

const event: IcsEvent = {
  id: "00000000-0000-4000-8000-000000000001",
  slug: "garden-day",
  title: "Garden day, with friends; and tools",
  summary: "Planting together",
  description: "<p>Bring <strong>gloves</strong></p>",
  status: "published",
  startAt: new Date("2030-06-12T12:00:00.000Z"),
  endAt: new Date("2030-06-12T16:00:00.000Z"),
  locationName: "Community hall",
  locationAddress: "1 Example Street\nExample Town",
  isOnline: true,
  onlineUrl: "https://meet.example.org/room",
  updatedAt: new Date("2030-01-01T00:00:00.000Z"),
};

describe("event calendar file", () => {
  it("describes the event in UTC with escaped text and the public page", () => {
    const ics = buildIcs(event, { organizationName: "Example Association" });
    expect(ics).toContain("BEGIN:VCALENDAR");
    expect(ics).toContain("METHOD:PUBLISH");
    expect(ics).toContain("DTSTART:20300612T120000Z");
    expect(ics).toContain("DTEND:20300612T160000Z");
    expect(ics).toContain("SUMMARY:Garden day\\, with friends\\; and tools");
    expect(ics).toContain("UID:event-00000000-0000-4000-8000-000000000001@localhost");
    expect(ics).toContain("LOCATION:Community hall\\, 1 Example Street\\, Example Town");
    expect(ics).toContain("URL;VALUE=URI:http://localhost:3000/public/events/garden-day");
    expect(ics).toContain("STATUS:CONFIRMED");
    expect(ics.replace(/\r\n /g, "")).toContain("Bring gloves");
    // The online link is for registrants only.
    expect(ics).not.toContain("meet.example.org");
  });

  it("includes the online link in registrants' attachments and marks cancelled events", () => {
    const attachment = icsAttachment({ ...event, status: "cancelled", endAt: null }, "Example Association");
    expect(attachment.filename).toBe("garden-day.ics");
    const ics = Buffer.from(attachment.content, "base64").toString("utf8").replace(/\r\n /g, "");
    expect(ics).toContain("meet.example.org/room");
    expect(ics).toContain("STATUS:CANCELLED");
    // Without an end, the entry lasts an hour.
    expect(ics).toContain("DTEND:20300612T130000Z");
  });

  it("formats times in the event's zone, across days and clock changes", () => {
    const zone = "Europe/Vienna";
    expect(formatWhen({ startAt: event.startAt, endAt: event.endAt, timeZone: zone }, "en")).toBe(
      "Wednesday, 12 June 2030, 14:00–18:00 CEST",
    );
    expect(
      formatWhen(
        {
          startAt: new Date("2030-10-26T20:00:00Z"),
          endAt: new Date("2030-10-27T09:00:00Z"),
          timeZone: zone,
        },
        "de",
      ),
    ).toBe("Samstag, 26. Oktober 2030, 22:00 – Sonntag, 27. Oktober 2030, 10:00 MEZ");
  });
});
