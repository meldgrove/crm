import addressparser from "nodemailer/lib/addressparser";
import { z } from "zod";

type CalendarEntry = {
  id: string;
  revision: number;
  starts: Date;
  ends: Date;
  title: string;
  session: string;
  location: string;
  meeting_url: string;
  email: string;
};

function stamp(date: Date) {
  return date
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}Z$/, "Z");
}

function text(value: string) {
  return value
    .replace(/[\\;,]/g, "\\$&")
    .replace(/\r\n|\r|\n/g, "\\n")
    .replace(/\p{Cc}/gu, " ");
}

// RFC 5545 limits each physical line to 75 octets, including continuation spaces.
function fold(line: string) {
  let result = "";
  let bytes = 0;
  for (const character of line) {
    const size = Buffer.byteLength(character);
    if (bytes + size > 75) {
      result += "\r\n ";
      bytes = 1;
    }
    result += character;
    bytes += size;
  }
  return result;
}

export function calendarEvent(entry: CalendarEntry, from: string, cancelled: boolean) {
  const senders = addressparser(from, { flatten: true });
  if (senders.length !== 1 || /[\r\n]/.test(from)) throw new Error("Expected one sender");
  const organizer = z.email().parse(senders[0]?.address);
  const method = cancelled ? "CANCEL" : "REQUEST";
  const summary = entry.title === entry.session ? entry.title : entry.title + " · " + entry.session;
  // A participant UUID belongs to a single session. Calendar clients can update
  // that event without exposing other guests or the private registration link.
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Meldgrove//Event//EN",
    "METHOD:" + method,
    "BEGIN:VEVENT",
    "UID:" + entry.id,
    "SEQUENCE:" + entry.revision,
    "DTSTAMP:" + stamp(new Date()),
    "DTSTART:" + stamp(entry.starts),
    "DTEND:" + stamp(entry.ends),
    "ORGANIZER:mailto:" + organizer,
    "ATTENDEE;PARTSTAT=ACCEPTED;RSVP=FALSE:mailto:" + z.email().parse(entry.email),
    "CLASS:PRIVATE",
    "STATUS:" + (cancelled ? "CANCELLED" : "CONFIRMED"),
    "SUMMARY:" + text(summary),
  ];
  if (entry.location) lines.push("LOCATION:" + text(entry.location));
  if (!cancelled && entry.meeting_url) lines.push("DESCRIPTION:" + text(entry.meeting_url));
  lines.push("END:VEVENT", "END:VCALENDAR");
  return { method, filename: "event.ics", content: lines.map(fold).join("\r\n") + "\r\n" };
}
