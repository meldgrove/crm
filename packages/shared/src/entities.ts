/**
 * Record types. "Records" are the main CRM objects with owners, teams, sharing,
 * timelines and history.
 */
export const RECORD_TYPES = ["contact", "organization", "deal", "event", "meeting"] as const;
export type RecordType = (typeof RECORD_TYPES)[number];

/** Types that can be shared with users, teams, API keys or the whole organization. */
export const SHAREABLE_TYPES = [...RECORD_TYPES, "segment", "form", "email_template", "mailing"] as const;
export type ShareableType = (typeof SHAREABLE_TYPES)[number];

/** Record types with administrator-defined custom fields. */
export const CUSTOM_FIELD_ENTITIES = ["contact", "organization", "deal", "event"] as const;
export type CustomFieldEntity = (typeof CUSTOM_FIELD_ENTITIES)[number];

export function isRecordType(value: unknown): value is RecordType {
  return typeof value === "string" && (RECORD_TYPES as readonly string[]).includes(value);
}

export function isShareableType(value: unknown): value is ShareableType {
  return typeof value === "string" && (SHAREABLE_TYPES as readonly string[]).includes(value);
}

export function hasCustomFields(value: string): value is CustomFieldEntity {
  return (CUSTOM_FIELD_ENTITIES as readonly string[]).includes(value);
}

/** URL path segment of each record type, in the API and the web app. */
export const RECORD_PATHS: Record<RecordType, string> = {
  contact: "contacts",
  organization: "organizations",
  deal: "deals",
  event: "events",
  meeting: "meetings",
};
