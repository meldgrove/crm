import { and, isNull, ne, sql } from "drizzle-orm";
import { contactCreateSchema, type ContactCreate } from "@crm/shared/api/contacts";
import { contacts } from "../../db/schema";
import { param } from "../../records/sql";
import { createContact } from "../contacts/service";
import { splitValues, type DuplicateKey, type ImportAdapter } from "./adapter";

/**
 * Contacts. Duplicates: an active contact (or an earlier row of the file)
 * with one of the row's email addresses, primary or additional. The
 * Organization column links the contact to an existing organization by
 * name (its primary organization).
 */
export const contactAdapter: ImportAdapter<ContactCreate> = {
  type: "contact",
  duplicates: "email",
  requiredGroups: [["firstName", "lastName"]],
  schema: contactCreateSchema,

  toInput(values) {
    const { core, customFields } = splitValues(values);
    const { organizationId, ...rest } = core;
    const input = {
      ...rest,
      ...(Object.keys(customFields).length > 0 ? { customFields } : {}),
      ...(typeof organizationId === "string" ? { organizations: [{ organizationId, isPrimary: true }] } : {}),
    };
    return { ok: true, input };
  },

  fieldOfPath(path) {
    return path === "organizations" ? "organizationId" : path;
  },

  keys(input) {
    const emails = [input.email, ...(input.additionalEmails ?? [])]
      .filter((email): email is string => typeof email === "string" && email.trim() !== "")
      .map((email) => email.trim().toLowerCase());
    return [...new Set(emails)].map((email) => ({ key: `email:${email}`, rule: "email", value: email }));
  },

  async findExisting(db, keys, exceptId) {
    const emails = keys.map((key) => key.value);
    if (emails.length === 0) return null;
    const [row] = await db
      .select({ id: contacts.id, email: contacts.email, additionalEmails: contacts.additionalEmails })
      .from(contacts)
      .where(
        and(
          isNull(contacts.deletedAt),
          exceptId ? ne(contacts.id, exceptId) : undefined,
          sql`(${contacts.email} = any(${param.textArray(emails)}) or ${contacts.additionalEmails} && ${param.textArray(emails)})`,
        ),
      )
      .orderBy(contacts.createdAt)
      .limit(1);
    if (!row) return null;
    const held = new Set([row.email, ...row.additionalEmails]);
    const key = keys.find((candidate) => held.has(candidate.value)) ?? (keys[0] as DuplicateKey);
    return { key, id: row.id };
  },

  async create(ctx, input) {
    return (await createContact(ctx, input)).id;
  },
};
