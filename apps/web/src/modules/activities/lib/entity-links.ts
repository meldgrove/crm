/**
 * Where the web app shows a record or object, by its type as the API names it
 * (`related.type` of activities, `entity.type` of notifications).
 */
const PATHS: Record<string, string> = {
  contact: "contacts",
  organization: "organizations",
  deal: "deals",
  meeting: "meetings",
  event: "events",
  form: "forms",
  mailing: "mailings",
  segment: "segments",
  email: "emails",
};

export const LINKABLE_TYPES = Object.keys(PATHS);

/** The app path of an object, or null when the app has no page for its type. */
export function entityPath(type: string, id: string): string | null {
  const segment = PATHS[type];
  return segment ? `/${segment}/${encodeURIComponent(id)}` : null;
}
