import { sql } from "drizzle-orm";
import { events } from "../../db/schema";
import { lifecycleFields, ownershipFields, type RecordTypeDefinition } from "../definition";

/** Registrations of the listed event (alias `er`) with one of the statuses, as a number. */
const countOf = (statuses: string[]) =>
  sql`(select count(*)::numeric from event_registrations er where er.event_id = ${events.id} and er.status in (${sql.join(
    statuses.map((status) => sql`${status}`),
    sql`, `,
  )}))`;

const placesTaken = countOf(["registered", "attended", "no_show"]);

export const eventType: RecordTypeDefinition = {
  type: "event",
  table: events,
  noun: { one: "event", other: "events" },
  scopes: { read: "events:read", write: "events:write" },
  defaultSort: { field: "startAt", direction: "desc" },
  customFields: true,
  fields: [
    { key: "title", label: "Title", kind: "text", sql: events.title, primary: true, editable: true },
    {
      key: "status",
      label: "Status",
      kind: "select",
      sql: events.status,
      defaultVisible: true,
      options: [
        { value: "draft", label: "Draft", color: "gray", archived: false },
        { value: "published", label: "Published", color: "green", archived: false },
        { value: "cancelled", label: "Cancelled", color: "red", archived: false },
        { value: "completed", label: "Completed", color: "blue", archived: false },
      ],
    },
    {
      key: "startAt",
      label: "Starts",
      description: "Shown in the event's time zone on its pages.",
      kind: "datetime",
      sql: events.startAt,
      input: true,
      defaultVisible: true,
    },
    { key: "endAt", label: "Ends", kind: "datetime", sql: events.endAt, input: true },
    { key: "timeZone", label: "Time zone", kind: "text", sql: events.timeZone, input: true },
    {
      key: "locale",
      label: "Language",
      kind: "select",
      sql: events.locale,
      input: true,
      options: [
        { value: "en", label: "English", color: "gray", archived: false },
        { value: "de", label: "German", color: "gray", archived: false },
      ],
    },
    { key: "eventType", label: "Type", kind: "text", sql: events.eventType, editable: true },
    { key: "slug", label: "Address name", kind: "text", sql: events.slug, input: true },
    { key: "summary", label: "Summary", kind: "textarea", sql: events.summary, input: true },
    {
      key: "description",
      label: "Description",
      kind: "textarea",
      sql: events.description,
      input: true,
      filterable: false,
    },
    {
      key: "locationName",
      label: "Location",
      kind: "text",
      sql: events.locationName,
      editable: true,
      defaultVisible: true,
    },
    { key: "locationAddress", label: "Address", kind: "textarea", sql: events.locationAddress, input: true },
    { key: "isOnline", label: "Online", kind: "boolean", sql: events.isOnline, input: true },
    { key: "onlineUrl", label: "Online link", kind: "url", sql: events.onlineUrl, input: true },
    {
      key: "capacity",
      label: "Capacity",
      kind: "number",
      sql: events.capacity,
      editable: true,
      defaultVisible: true,
    },
    {
      key: "placesTaken",
      label: "Places taken",
      description: "Registered, checked-in and no-show registrations.",
      kind: "number",
      sql: placesTaken,
      defaultVisible: true,
    },
    {
      key: "placesLeft",
      label: "Places left",
      description: "Empty without a capacity.",
      kind: "number",
      sql: sql`(case when ${events.capacity} is null then null else greatest(${events.capacity} - ${placesTaken}, 0) end)`,
    },
    {
      key: "registrationCount",
      label: "Registrations",
      description: "Registered, waitlisted, checked-in and no-show registrations.",
      kind: "number",
      sql: countOf(["registered", "waitlisted", "attended", "no_show"]),
    },
    { key: "waitlistCount", label: "On the waitlist", kind: "number", sql: countOf(["waitlisted"]) },
    { key: "attendedCount", label: "Checked in", kind: "number", sql: countOf(["attended"]) },
    {
      key: "registrationOpen",
      label: "Registration open",
      kind: "boolean",
      sql: events.registrationOpen,
      editable: true,
    },
    {
      key: "registrationDeadline",
      label: "Registration deadline",
      kind: "datetime",
      sql: events.registrationDeadline,
      input: true,
    },
    {
      key: "waitlistEnabled",
      label: "Waitlist enabled",
      kind: "boolean",
      sql: events.waitlistEnabled,
      input: true,
    },
    {
      key: "requireConfirmation",
      label: "Confirm by email",
      kind: "boolean",
      sql: events.requireConfirmation,
      input: true,
    },
    { key: "isListed", label: "Listed publicly", kind: "boolean", sql: events.isListed, editable: true },
    { key: "coverImageUrl", label: "Cover image", kind: "url", sql: events.coverImageUrl, input: true },
    { key: "tags", label: "Tags", kind: "tags", sql: events.tags, editable: true, defaultVisible: true },
    ...ownershipFields(events),
    ...lifecycleFields(events),
  ],
};
