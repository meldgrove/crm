import { escapeHtml } from "../../core/html";
import type { OutgoingMessage } from "../../email/transport";
import { unsubscribeLink } from "../../email/unsubscribe";
import { calendarEvent } from "./calendar";
import { linkToken } from "./events";
import type { QueuedMessage } from "./queue";

const subjects: Record<QueuedMessage["kind"], string> = {
  rsvp: "Please reply to your invitation",
  pending: "Confirm registration",
  invited: "Invitation",
  registered: "Registration confirmed",
  waitlisted: "On the waiting list",
  reminder: "Reminder",
  updated: "Session updated",
  cancelled: "Cancelled",
};
const times = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" });

export function message(row: QueuedMessage, origin: string, keys: string[], from: string): OutgoingMessage {
  const cancelled = row.kind === "cancelled";
  const registered = !cancelled && row.state === "registered";
  const calendar = cancelled
    ? row.calendar
    : registered && (row.kind === "registered" || row.kind === "updated");
  const lines: string[] = [];
  if (row.kind === "updated") lines.push("The session details have changed.", "");
  lines.push(row.title, row.session, times.formatRange(row.starts, row.ends) + " UTC");
  if (row.location) lines.push(row.location);
  if (registered && row.meeting_url) lines.push("", "Join online", row.meeting_url);
  lines.push("");
  if (cancelled) {
    lines.push(
      row.state === "cancelled"
        ? "This registration or invitation has been cancelled."
        : "Your earlier confirmed place was cancelled. This removes its calendar entry. Any new invitation or registration request is separate.",
    );
  } else {
    if (row.state === "pending") lines.push("Use this private link to confirm or cancel registration.");
    if (row.state === "invited") lines.push("Use this private link to register or decline the invitation.");
    if (row.state === "waitlisted")
      lines.push("You are on the waiting list. Manage or cancel your request here.");
    if (registered) lines.push("Your place is confirmed. Manage or cancel your registration here.");
    lines.push(origin + "/e/" + row.event_id + "#" + linkToken(row, keys));
  }
  const unsubscribe = row.state === "invited" && !cancelled ? unsubscribeLink({ email: row.email }) : null;
  if (unsubscribe) lines.push("", "Unsubscribe from invitations and mailings", unsubscribe.url);
  const body = lines.join("\n");
  return {
    to: [{ email: row.email }],
    html: lines
      .map((line) =>
        line.startsWith(origin + "/e/") || line === unsubscribe?.url
          ? `<a href="${escapeHtml(line)}">${escapeHtml(line)}</a>`
          : escapeHtml(line),
      )
      .join("<br>"),
    headers: unsubscribe?.headers,
    subject: subjects[row.kind] + " · " + row.title.replace(/\p{Cc}/gu, " "),
    text: body,
    messageId: "<" + row.delivery_id + "@" + new URL(origin).hostname + ">",
    ...(calendar && from ? { icalEvent: calendarEvent(row, from, cancelled) } : {}),
  };
}
