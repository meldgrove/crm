import { and, eq, sql, type SQL, type SQLWrapper } from "drizzle-orm";
import type { PgTable } from "drizzle-orm/pg-core";
import type { RecordType } from "@crm/shared/entities";
import type { DbOrTx } from "../db/client";
import { contacts, customFieldDefinitions, deals, organizations } from "../db/schema";

/**
 * Each record keeps `search_text`: the folded text of its searchable fields
 * (the columns below plus custom fields marked searchable). `changeRecord`
 * (records/lifecycle.ts) refreshes it when one of them changes; other writes,
 * such as an insert, call `refreshSearchText` in the same transaction.
 * Changing a field's searchable flag refreshes the whole type.
 */
const SEARCHED: Record<RecordType, { table: PgTable; columns: Record<string, SQLWrapper> }> = {
  contact: {
    table: contacts,
    columns: {
      firstName: contacts.firstName,
      lastName: contacts.lastName,
      email: contacts.email,
      additionalEmails: sql`array_to_string(${contacts.additionalEmails}, ' ')`,
      phone: contacts.phone,
      mobile: contacts.mobile,
      jobTitle: contacts.jobTitle,
      addressCity: contacts.addressCity,
    },
  },
  organization: {
    table: organizations,
    columns: {
      name: organizations.name,
      legalName: organizations.legalName,
      email: organizations.email,
      website: organizations.website,
      addressCity: organizations.addressCity,
      type: organizations.type,
    },
  },
  deal: { table: deals, columns: { title: deals.title } },
};

/** Whether `search_text` depends on one of these columns. */
export function changesSearchText(entityType: RecordType, columns: string[]): boolean {
  return columns.some((column) => column === "customFields" || column in SEARCHED[entityType].columns);
}

async function searchableKeys(db: DbOrTx, entityType: RecordType): Promise<string[]> {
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
  const { table, columns } = SEARCHED[entityType];
  const keys = await searchableKeys(db, entityType);
  const custom = keys.map((key) => sql`custom_fields ->> ${key}`);
  const text = sql`concat_ws(' ', ${sql.join([...Object.values(columns), ...custom], sql`, `)})`;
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
