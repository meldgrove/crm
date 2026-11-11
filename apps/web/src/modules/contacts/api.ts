import { queryOptions } from "@tanstack/react-query";
import type { Contact, DuplicateCandidate } from "@crm/shared/api/contacts";
import { api } from "@/lib/api";
import { itemsOf, recordKeys } from "@/lib/records";

export const contactKeys = {
  all: ["contacts"] as const,
  detail: (id: string) => recordKeys.detail("contact", id),
  duplicates: ["contacts", "duplicates"] as const,
};

export function contactQuery(id: string) {
  return queryOptions({
    queryKey: contactKeys.detail(id),
    queryFn: ({ signal }) => api.get<Contact>(`/contacts/${id}`, undefined, signal),
  });
}

export const duplicatesQuery = queryOptions({
  queryKey: contactKeys.duplicates,
  queryFn: async ({ signal }) =>
    itemsOf<DuplicateCandidate>(await api.get("/contacts/duplicates", undefined, signal)),
});

/** Core contact fields a merge can take from the other contact, in display order. */
export const MERGE_FIELDS = [
  "salutation",
  "firstName",
  "lastName",
  "email",
  "phone",
  "mobile",
  "jobTitle",
  "website",
  "linkedinUrl",
  "addressStreet",
  "addressPostalCode",
  "addressCity",
  "addressRegion",
  "addressCountry",
  "birthday",
  "source",
  "notes",
] as const satisfies readonly (keyof Contact)[];
export type MergeField = (typeof MERGE_FIELDS)[number];

/** Core fields shown in a contact's details, in display order (when the catalog has them). */
export const DETAIL_FIELDS = [
  "email",
  "additionalEmails",
  "phone",
  "mobile",
  "jobTitle",
  "salutation",
  "firstName",
  "lastName",
  "website",
  "linkedinUrl",
  "birthday",
  "addressStreet",
  "addressPostalCode",
  "addressCity",
  "addressRegion",
  "addressCountry",
  "source",
  "ownerId",
  "teamId",
  "tags",
  "notes",
];
