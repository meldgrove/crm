import ical, {
  ICalAttendeeRole,
  ICalAttendeeStatus,
  ICalCalendarMethod,
  ICalEventStatus,
} from "ical-generator";
import { eq } from "drizzle-orm";
import type { MeetingInvite, MeetingInviteResult, MeetingParticipant } from "@crm/shared/api/meetings";
import { publicFormatter } from "@crm/shared/format";
import { users } from "../../db/schema";
import { actorOf } from "../../auth/principal";
import { requireScope, type ServiceContext } from "../../core/context";
import { audit } from "../../core/audit";
import { addActivity } from "../../core/activities";
import { escapeHtml } from "../../core/html";
import { htmlToText } from "../../core/sanitize";
import { getSettings } from "../../core/settings";
import { requireAccess } from "../../access/records";
import { fieldError, validationError } from "../../http/errors";
import { queueMessage } from "../../email/outbox";
import { resolveSender } from "../../email/transport";
import { isValidTimeZone } from "../../records/sql";
import { config } from "../../config";
import { loadMeetingRow, participantsOf, requireWriter, type MeetingRow } from "./service";

/**
 * Meetings in calendars: the iCalendar file of a meeting (`GET
 * /meetings/{id}/ics`) and calendar invitations by email (`POST
 * /meetings/{id}/invite`). The event's UID stays the same and its SEQUENCE
 * is the meeting's version, so calendars update an imported meeting
 * instead of adding a second one.
 */

const DEFAULT_DURATION_MS = 60 * 60 * 1000;

type Person = { name: string; email: string };

function eventUid(meetingId: string): string {
  return `meeting-${meetingId}@${new URL(config().APP_URL).hostname}`;
}

/** The plain-text description: the meeting's description and its link. Notes stay internal. */
function eventDescription(meeting: MeetingRow): string {
  const parts = [meeting.description ? htmlToText(meeting.description) : "", meeting.meetingUrl ?? ""];
  return parts.filter(Boolean).join("\n\n");
}

/** An iCalendar document (RFC 5545) with the meeting as its one event. */
export function meetingCalendar(
  meeting: MeetingRow,
  options: { method: "publish" | "request"; organizer?: Person | null; attendees: Person[] },
): string {
  const start = meeting.startAt ?? meeting.createdAt;
  const calendar = ical({
    prodId: { company: config().APP_NAME, product: "Meldgrove CRM", language: "EN" },
    method: options.method === "request" ? ICalCalendarMethod.REQUEST : ICalCalendarMethod.PUBLISH,
  });
  calendar.createEvent({
    id: eventUid(meeting.id),
    sequence: meeting.version,
    start,
    end: meeting.endAt ?? new Date(start.getTime() + DEFAULT_DURATION_MS),
    stamp: new Date(),
    lastModified: meeting.updatedAt,
    summary: meeting.title,
    description: eventDescription(meeting) || null,
    location: meeting.location ?? meeting.meetingUrl ?? null,
    url: meeting.meetingUrl,
    status: meeting.status === "cancelled" ? ICalEventStatus.CANCELLED : ICalEventStatus.CONFIRMED,
    organizer: options.organizer ?? null,
    attendees: options.attendees.map((attendee) => ({
      name: attendee.name,
      email: attendee.email,
      role: ICalAttendeeRole.REQ,
      status: ICalAttendeeStatus.NEEDSACTION,
      rsvp: options.method === "request",
    })),
  });
  return calendar.toString();
}

/** A file name from the meeting title: lowercase letters, digits and dashes. */
export function calendarFilename(title: string): string {
  const base = title
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return `${base || "meeting"}.ics`;
}

const withEmail = (participant: MeetingParticipant): participant is MeetingParticipant & { email: string } =>
  !!participant.email;

async function ownerOf(ctx: ServiceContext, ownerId: string | null): Promise<Person | null> {
  if (!ownerId) return null;
  const [owner] = await ctx.db
    .select({ name: users.name, email: users.email })
    .from(users)
    .where(eq(users.id, ownerId));
  return owner ?? null;
}

/**
 * `GET /meetings/{id}/ics`: the meeting as an iCalendar file (read access).
 * Attendees are the participants the principal can read that have an email
 * address; the organizer is the meeting's owner.
 */
export async function meetingIcs(
  ctx: ServiceContext,
  id: string,
): Promise<{ ics: string; filename: string }> {
  requireScope(ctx, "meetings:read");
  await requireAccess(ctx, "meeting", id, "read");
  const meeting = await loadMeetingRow(ctx.db, id);
  if (!meeting.startAt) throw fieldError("startAt", "Set a start time first");
  const attendees = (await participantsOf(ctx.db, ctx.principal, id))
    .filter(withEmail)
    .map((participant) => ({ name: participant.label, email: participant.email }));
  const organizer = await ownerOf(ctx, meeting.ownerId);
  return {
    ics: meetingCalendar(meeting, { method: "publish", organizer, attendees }),
    filename: calendarFilename(meeting.title),
  };
}

// ── Invitations ──────────────────────────────────────────────────────────

const TEXT = {
  en: {
    subject: (title: string) => `Invitation: ${title}`,
    when: "When",
    where: "Where",
    link: "Join",
    attached: "The calendar invitation is attached. Open it to add the meeting to your calendar.",
  },
  de: {
    subject: (title: string) => `Einladung: ${title}`,
    when: "Wann",
    where: "Wo",
    link: "Teilnehmen",
    attached:
      "Die Kalendereinladung ist angehängt. Öffne sie, um den Termin in deinen Kalender zu übernehmen.",
  },
} as const;

function paragraphs(text: string): string {
  return text
    .split(/\n{2,}/)
    .map((block) => `<p>${escapeHtml(block.trim()).replace(/\n/g, "<br>")}</p>`)
    .join("");
}

/** The body of an invitation in the organization's language and time zone. */
function invitationBody(
  meeting: MeetingRow & { startAt: Date },
  options: { locale: "en" | "de"; timeZone: string; message: string | null },
) {
  const text = TEXT[options.locale];
  const format = publicFormatter(options.locale, options.timeZone);
  const end = meeting.endAt;
  const sameDay = end && format.date(end) === format.date(meeting.startAt);
  const when = end
    ? `${format.dateTime(meeting.startAt)} – ${sameDay ? format.time(end) : format.dateTime(end)}`
    : format.dateTime(meeting.startAt);
  const rows: [string, string][] = [[text.when, escapeHtml(when)]];
  if (meeting.location) rows.push([text.where, escapeHtml(meeting.location)]);
  if (meeting.meetingUrl) {
    const url = escapeHtml(meeting.meetingUrl);
    rows.push([text.link, `<a href="${url}">${url}</a>`]);
  }
  const html = [
    options.message ? paragraphs(options.message) : "",
    `<h2>${escapeHtml(meeting.title)}</h2>`,
    `<table role="presentation">${rows
      .map(([label, value]) => `<tr><th align="left" valign="top">${label}</th><td>${value}</td></tr>`)
      .join("")}</table>`,
    meeting.description ?? "",
    `<p>${escapeHtml(text.attached)}</p>`,
  ].join("");
  return { subject: text.subject(meeting.title), html, text: htmlToText(html) };
}

/**
 * `POST /meetings/{id}/invite`: emails a calendar invitation (.ics) to each
 * participant the principal can read that has an email address (or to the
 * chosen ones), one message per person, through the meeting team's email
 * account. Sent invitations appear on each contact's timeline; the meeting's
 * timeline and history note the invitation. Needs write access.
 */
export async function inviteParticipants(
  ctx: ServiceContext,
  id: string,
  input: MeetingInvite,
): Promise<MeetingInviteResult> {
  requireWriter(ctx);
  await requireAccess(ctx, "meeting", id, "write");
  const meeting = await loadMeetingRow(ctx.db, id);
  if (meeting.status === "cancelled") throw fieldError("status", "This meeting is cancelled");
  const startAt = meeting.startAt;
  if (!startAt) throw fieldError("startAt", "Set a start time first");

  const visible = await participantsOf(ctx.db, ctx.principal, id);
  let chosen = visible;
  if (input.contactIds) {
    const wanted = new Set(input.contactIds);
    chosen = visible.filter((participant) => wanted.has(participant.id));
    if (chosen.length !== wanted.size) throw fieldError("contactIds", "Choose participants of this meeting");
  }
  const recipients = chosen.filter(withEmail);
  const skipped = chosen.filter((participant) => !participant.email);
  if (recipients.length === 0) {
    throw validationError(
      { contactIds: ["None of these participants has an email address"] },
      "None of these participants has an email address",
    );
  }

  const sender = await resolveSender(ctx.db, meeting.teamId);
  if (!sender.account && !config().SMTP_URL) {
    throw validationError(
      { accountId: ["No email account is set up yet"] },
      "No email account is set up yet",
    );
  }
  const settings = await getSettings(ctx.db);
  const user = ctx.principal.kind === "user" ? ctx.principal : null;
  const organizer: Person = {
    name: user?.name ?? sender.fromName ?? settings.organizationName,
    email: sender.fromEmail,
  };
  const attendees = recipients.map((participant) => ({ name: participant.label, email: participant.email }));
  const ics = meetingCalendar(meeting, { method: "request", organizer, attendees });
  const body = invitationBody(
    { ...meeting, startAt },
    {
      locale: settings.defaultLocale === "de" ? "de" : "en",
      timeZone: isValidTimeZone(settings.defaultTimeZone) ? settings.defaultTimeZone : "UTC",
      message: input.message ?? null,
    },
  );
  const attachment = {
    filename: "invite.ics",
    contentType: "text/calendar; charset=utf-8; method=REQUEST",
    content: Buffer.from(ics, "utf8").toString("base64"),
  };

  const actorNow = actorOf(ctx.principal);
  await ctx.db.transaction(async (tx) => {
    for (const recipient of recipients) {
      await queueMessage(tx, {
        kind: "meeting_invitation",
        to: { email: recipient.email, name: recipient.label || null },
        subject: body.subject,
        html: body.html,
        text: body.text,
        teamId: meeting.teamId,
        accountId: sender.account?.id ?? null,
        contactId: recipient.id,
        logToTimeline: true,
        userId: user?.id ?? null,
        fromName: user?.name ?? null,
        replyTo: sender.account?.replyTo ? null : (user?.email ?? null),
        attachments: [attachment],
      });
    }
    await addActivity(tx, {
      entityType: "meeting",
      entityId: id,
      type: "system",
      title: "Invitation sent",
      metadata: { recipients: recipients.length },
      actor: actorNow,
    });
    await audit(tx, ctx, {
      action: "update",
      entityType: "meeting",
      entityId: id,
      changes: {
        invitation: [null, { participantIds: recipients.map((recipient) => recipient.id) }],
      },
    });
  });
  return {
    queued: recipients.length,
    recipients: recipients.map((recipient) => ({
      contactId: recipient.id,
      name: recipient.label,
      email: recipient.email,
    })),
    skipped: skipped.map((participant) => ({ contactId: participant.id, name: participant.label })),
  };
}
