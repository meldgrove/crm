import { roleAtLeast } from "@crm/shared/roles";
import { and, isNull, sql, type SQL } from "drizzle-orm";
import type { Principal } from "../auth/principal";
import { contacts } from "../db/schema";
import { accessWhere } from "./rule";

/**
 * Contacts inside other records. Deal contacts,
 * form submissions and an organization's contacts show a
 * contact's name and email. People see the contacts they can read. An API
 * key sees them only with the `contacts:read` scope, whatever scope the
 * other record needs: without it, every contact is one it cannot read, so
 * lists, numbers and filters skip them. Requests that name a contact
 * (`contactId`, `contactIds`, contact links) need the scope too:
 * `requireScope(ctx, "contacts:read")`, which answers 403.
 */
export function seesContacts(principal: Principal): boolean {
  return principal.kind !== "api_key" || principal.scopes.includes("contacts:read");
}

/** Whether the principal can read every contact, so a number of all contacts tells it nothing new. */
export function seesEveryContact(principal: Principal): boolean {
  return seesContacts(principal) && (principal.kind === "system" || roleAtLeast(principal.role, "admin"));
}

/** SQL on `contacts`: an active contact the principal can read and see (`seesContacts`). */
export function readableContact(principal: Principal): SQL {
  if (!seesContacts(principal)) return sql`false`;
  return and(
    isNull(contacts.deletedAt),
    accessWhere(
      principal,
      "contact",
      { id: contacts.id, ownerId: contacts.ownerId, teamId: contacts.teamId },
      "read",
    ),
  )!;
}
