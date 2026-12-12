import { and, isNull, ne, sql } from "drizzle-orm";
import { organizationCreateSchema, type OrganizationCreate } from "@crm/shared/api/organizations";
import { organizations } from "../../db/schema";
import { param } from "../../records/sql";
import { createOrganization } from "../organizations/service";
import { splitValues, type ImportAdapter } from "./adapter";
import { nameKey } from "./formats";

/**
 * Organizations. Duplicates: an active organization (or an earlier row of
 * the file) with the same name, not case-sensitive. The parent organization
 * is found by name among existing organizations.
 */
export const organizationAdapter: ImportAdapter<OrganizationCreate> = {
  type: "organization",
  duplicates: "name",
  requiredGroups: [],
  schema: organizationCreateSchema,

  toInput(values) {
    const { core, customFields } = splitValues(values);
    return {
      ok: true,
      input: { ...core, ...(Object.keys(customFields).length > 0 ? { customFields } : {}) },
    };
  },

  keys(input) {
    const name = (input.name ?? "").trim().replace(/\s+/g, " ");
    return name ? [{ key: `name:${nameKey(name)}`, rule: "name", value: name }] : [];
  },

  async findExisting(db, keys, exceptId) {
    const [key] = keys;
    if (!key) return null;
    const [row] = await db
      .select({ id: organizations.id })
      .from(organizations)
      .where(
        and(
          isNull(organizations.deletedAt),
          exceptId ? ne(organizations.id, exceptId) : undefined,
          sql`lower(regexp_replace(btrim(${organizations.name}), '\\s+', ' ', 'g')) = ${param.text(nameKey(key.value))}`,
        ),
      )
      .orderBy(organizations.createdAt)
      .limit(1);
    return row ? { key, id: row.id } : null;
  },

  async create(ctx, input) {
    return (await createOrganization(ctx, input)).id;
  },
};
