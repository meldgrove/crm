import { eq, sql, type SQLWrapper } from "drizzle-orm";
import {
  MERGE_FIELDS,
  MERGE_FIELD_PATTERN,
  findMergeFields,
  isRecipientField,
  type MergeFieldDefinition,
} from "@crm/shared/api/email-merge";
import { contactName } from "@crm/shared/format";
import type { DbOrTx } from "../db/client";
import { contactOrganizations, contacts, organizations } from "../db/schema";
import { visibleWhere } from "../access/records";
import type { ServiceContext } from "../core/context";
import { escapeHtml } from "../core/html";
import { htmlToText, sanitizeRichText } from "../core/sanitize";
import { getSettings } from "../core/settings";
import { unsubscribeLink } from "./unsubscribe";

/**
 * Merge fields (`{{namespace.field}}`, catalog in @crm/shared/api/email-merge).
 *
 * Values are plain text. In HTML bodies they are HTML-escaped and the result
 * is sanitized again, so a value can never become markup or a script link;
 * in subjects and text bodies they are inserted as they are.
 *
 * Other modules add namespaces with `registerMergeFields` (for example
 * `campaign.title`) and pass their values in the `MergeData` they render with.
 */

/** Values by merge field key, e.g. `{ "contact.firstName": "Ada" }`. */
export type MergeData = Record<string, string | null | undefined>;

const registry = new Map<string, MergeFieldDefinition>(MERGE_FIELDS.map((field) => [field.key, field]));

/** Adds merge fields of another module (call at module load). */
export function registerMergeFields(fields: readonly MergeFieldDefinition[]) {
  for (const field of fields) registry.set(field.key, field);
}

/** Every known merge field. */
export function knownMergeFields(): MergeFieldDefinition[] {
  return [...registry.values()];
}

/**
 * Placeholders in the texts that are not known merge fields (`{{frist_name}}`).
 * `extraKeys` are accepted too (values a caller supplies itself).
 */
export function validateMergeFields(
  texts: string | readonly (string | null | undefined)[],
  extraKeys: Iterable<string> = [],
): string[] {
  const extra = new Set(extraKeys);
  return findMergeFields(...(typeof texts === "string" ? [texts] : texts)).filter(
    (key) => !registry.has(key) && !extra.has(key),
  );
}

/** Keys used in the texts that need a single recipient (contact, organization, unsubscribe). */
export function recipientFieldsUsed(texts: readonly (string | null | undefined)[]): string[] {
  return findMergeFields(...texts).filter(isRecipientField);
}

/**
 * Replaces placeholders with their values: HTML-escaped in `html` mode, as
 * they are in `text` mode. A known field without a value becomes empty; an
 * unknown placeholder stays as written (validation reports it).
 */
export function renderMergeFields(template: string, data: MergeData, mode: "html" | "text" = "text"): string {
  return template.replace(MERGE_FIELD_PATTERN, (match, rawKey: string) => {
    const key = rawKey.trim();
    if (Object.hasOwn(data, key)) {
      const value = data[key] ?? "";
      return mode === "html" ? escapeHtml(value) : value;
    }
    return registry.has(key) ? "" : match;
  });
}

/** A subject line: merge fields filled in, on one line. */
export function renderSubject(subject: string, data: MergeData): string {
  return renderMergeFields(subject, data, "text")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/ {2,}/g, " ")
    .trim();
}

export type RenderedEmail = { subject: string; html: string; text: string };

/**
 * Renders a subject and an HTML body for one recipient: merge fields filled
 * in, the body sanitized (rich-text subset by default) and a text version.
 */
export function renderEmail(
  content: { subject: string; bodyHtml: string },
  data: MergeData,
  options: { sanitize?: (html: string) => string } = {},
): RenderedEmail {
  const sanitize = options.sanitize ?? sanitizeRichText;
  const html = sanitize(renderMergeFields(content.bodyHtml, data, "html"));
  return { subject: renderSubject(content.subject, data), html, text: htmlToText(html, { wordwrap: 78 }) };
}

/** Example values of every field, for previews without a recipient. */
export function exampleMergeData(): MergeData {
  return Object.fromEntries([...registry.values()].map((field) => [field.key, field.example]));
}

/** `sender.*` values: the person sending and the organization's name. */
export async function senderMergeData(
  db: DbOrTx,
  sender: { name: string | null; email: string | null },
): Promise<MergeData> {
  const settings = await getSettings(db);
  return {
    "sender.name": sender.name ?? settings.organizationName,
    "sender.email": sender.email ?? "",
    "sender.organization": settings.organizationName,
  };
}

/** The selected organization renders empty unless the sender can read it. */
export function mergeOrganizationName(ctx: ServiceContext, contactId: SQLWrapper) {
  return sql<string | null>`(
    select case when ${visibleWhere(ctx, "organization")} then ${organizations.name} end
    from ${contactOrganizations}
    join ${organizations} on ${organizations.id} = ${contactOrganizations.organizationId}
    where ${contactOrganizations.contactId} = ${contactId} and ${organizations.deletedAt} is null
    order by ${contactOrganizations.isPrimary} desc, ${contactOrganizations.createdAt} asc
    limit 1
  )`;
}

/**
 * `contact.*`, `organization.*` and `unsubscribe.*` values of a contact.
 * The caller checks contact access before requesting the merge data.
 */
export async function mergeDataForContact(
  ctx: ServiceContext,
  contactId: string,
  options: { locale?: "en" | "de" } = {},
): Promise<MergeData | null> {
  const [contact] = await ctx.db
    .select({
      id: contacts.id,
      firstName: contacts.firstName,
      lastName: contacts.lastName,
      salutation: contacts.salutation,
      email: contacts.email,
    })
    .from(contacts)
    .where(eq(contacts.id, contactId))
    .limit(1);
  if (!contact) return null;
  const {
    rows: [organization],
  } = await ctx.db.execute<{ name: string | null }>(
    sql`select ${mergeOrganizationName(ctx, sql`${contactId}::uuid`)} as name`,
  );
  return {
    "contact.firstName": contact.firstName ?? "",
    "contact.lastName": contact.lastName ?? "",
    "contact.name": contactName(contact),
    "contact.email": contact.email ?? "",
    "contact.salutation": contact.salutation ?? "",
    "organization.name": organization?.name ?? "",
    "unsubscribe.url": contact.email
      ? unsubscribeLink({ email: contact.email, contactId: contact.id, locale: options.locale }).url
      : "",
  };
}

/** `contact.*` values for an address without a contact (only the address is known). */
export function mergeDataForAddress(email: string, name?: string | null): MergeData {
  return {
    "contact.firstName": "",
    "contact.lastName": "",
    "contact.name": name ?? "",
    "contact.email": email,
    "contact.salutation": "",
    "organization.name": "",
    "unsubscribe.url": unsubscribeLink({ email }).url,
  };
}
