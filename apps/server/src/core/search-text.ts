import { and, eq, sql, type SQL } from "drizzle-orm";
import type { RecordType } from "@crm/shared/entities";
import type { DbOrTx } from "../db/client";
import { contacts, customFieldDefinitions, deals, events, meetings, organizations } from "../db/schema";

/**
 * Each record keeps `search_text`: the folded text of its searchable fields
 * (core fields below plus custom fields marked searchable). Record services
 * call `refreshSearchText` after every insert or update, in the same
 * transaction; changing a field's searchable flag refreshes the whole type.
 */
const CORE_SEARCH: Record<RecordType, { table: SQL; parts: SQL }> = {
  contact: {
    table: sql`${contacts}`,
    parts: sql`concat_ws(' ', ${contacts.firstName}, ${contacts.lastName}, ${contacts.email}, array_to_string(${contacts.additionalEmails}, ' '), ${contacts.phone}, ${contacts.mobile}, ${contacts.jobTitle}, ${contacts.addressCity})`,
  },
  organization: {
    table: sql`${organizations}`,
    parts: sql`concat_ws(' ', ${organizations.name}, ${organizations.legalName}, ${organizations.email}, ${organizations.website}, ${organizations.addressCity}, ${organizations.type})`,
  },
  deal: { table: sql`${deals}`, parts: sql`concat_ws(' ', ${deals.title})` },
  event: {
    table: sql`${events}`,
    parts: sql`concat_ws(' ', ${events.title}, ${events.slug}, ${events.eventType}, ${events.locationName})`,
  },
  meeting: { table: sql`${meetings}`, parts: sql`concat_ws(' ', ${meetings.title}, ${meetings.location})` },
};

async function searchableKeys(db: DbOrTx, entityType: RecordType): Promise<string[]> {
  if (entityType === "meeting") return [];
  const rows = await db
    .select({ key: customFieldDefinitions.key })
    .from(customFieldDefinitions)
    .where(
      and(
        eq(customFieldDefinitions.entityType, entityType),
        eq(customFieldDefinitions.isSearchable, true),
        eq(customFieldDefinitions.isArchived, false),
      ),
    );
  return rows.map((row) => row.key);
}

/** Recomputes search_text for the given records, or every record of the type when `ids` is omitted. */
export async function refreshSearchText(db: DbOrTx, entityType: RecordType, ids?: string[]) {
  if (ids && ids.length === 0) return;
  const { table, parts } = CORE_SEARCH[entityType];
  const keys = await searchableKeys(db, entityType);
  const custom = keys.map((key) => sql`custom_fields ->> ${key}`);
  const text = custom.length > 0 ? sql`concat_ws(' ', ${parts}, ${sql.join(custom, sql`, `)})` : parts;
  const where = ids ? sql`where id = any(${`{${ids.join(",")}}`}::uuid[])` : sql``;
  await db.execute(sql`update ${table} set search_text = coalesce(crm_fold(${text}), '') ${where}`);
}

/**
 * SQL condition: every word of `query` appears in search_text. Words are
 * folded the same way as the stored text; %, _ and \ match literally.
 */
export function searchCondition(searchTextColumn: SQL | { getSQL(): SQL }, query: string): SQL | undefined {
  const words = query.trim().split(/\s+/).filter(Boolean).slice(0, 8);
  if (words.length === 0) return undefined;
  const conditions = words.map((word) => {
    const escaped = word.slice(0, 100).replace(/[\\%_]/g, (match) => `\\${match}`);
    return sql`${searchTextColumn} like '%' || crm_fold(${escaped}) || '%'`;
  });
  return sql.join(conditions, sql` and `);
}
