import { sql } from "drizzle-orm";
import { meetings } from "../../db/schema";
import { lifecycleFields, ownershipFields, type RecordTypeDefinition } from "../definition";

/** The display name of a contact under alias `r`: first and last name, else the email address. */
const relatedContactName = sql`coalesce(nullif(trim(concat_ws(' ', r.first_name, r.last_name)), ''), r.email, '')`;

export const meetingType: RecordTypeDefinition = {
  type: "meeting",
  table: meetings,
  noun: { one: "meeting", other: "meetings" },
  scopes: { read: "meetings:read", write: "meetings:write" },
  defaultSort: { field: "startAt", direction: "desc" },
  customFields: false,
  fields: [
    {
      key: "title",
      label: "Title",
      kind: "text",
      sql: meetings.title,
      primary: true,
      editable: true,
      required: true,
    },
    {
      key: "status",
      label: "Status",
      kind: "select",
      sql: meetings.status,
      editable: true,
      defaultVisible: true,
      options: [
        { value: "planned", label: "Planned", color: "blue", archived: false },
        { value: "completed", label: "Completed", color: "green", archived: false },
        { value: "cancelled", label: "Cancelled", color: "gray", archived: false },
      ],
    },
    {
      key: "startAt",
      label: "Starts",
      kind: "datetime",
      sql: meetings.startAt,
      editable: true,
      required: true,
      defaultVisible: true,
    },
    { key: "endAt", label: "Ends", kind: "datetime", sql: meetings.endAt, editable: true },
    {
      key: "location",
      label: "Location",
      kind: "text",
      sql: meetings.location,
      editable: true,
      defaultVisible: true,
    },
    { key: "meetingUrl", label: "Meeting link", kind: "url", sql: meetings.meetingUrl, editable: true },
    {
      key: "participants",
      label: "Participants",
      description: "Contacts taking part; filters match every participant.",
      kind: "relation",
      input: true,
      sortable: false,
      defaultVisible: true,
      relation: {
        entityType: "contact",
        from: sql`meeting_participants l join contacts r on r.id = l.contact_id`,
        where: sql`l.meeting_id = ${meetings.id}`,
        label: relatedContactName,
        orderBy: sql`l.created_at, lower(${relatedContactName}), r.id`,
      },
    },
    {
      key: "organizations",
      label: "Organizations",
      description: "Linked organizations; filters match every linked organization.",
      kind: "relation",
      input: true,
      sortable: false,
      relation: {
        entityType: "organization",
        from: sql`meeting_organizations l join organizations r on r.id = l.organization_id`,
        where: sql`l.meeting_id = ${meetings.id}`,
        label: sql`r.name`,
        orderBy: sql`l.created_at, lower(r.name), r.id`,
      },
    },
    {
      key: "dealId",
      label: "Deal",
      kind: "relation",
      input: true,
      relation: {
        entityType: "deal",
        from: sql`deals r`,
        where: sql`r.id = ${meetings.dealId}`,
        label: sql`r.title`,
      },
    },
    {
      key: "description",
      label: "Description",
      kind: "textarea",
      sql: meetings.description,
      input: true,
      filterable: false,
    },
    { key: "notes", label: "Notes", kind: "textarea", sql: meetings.notes, input: true, filterable: false },
    ...ownershipFields(meetings),
    ...lifecycleFields(meetings),
  ],
};
