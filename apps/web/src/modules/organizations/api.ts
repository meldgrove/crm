import { queryOptions, type QueryClient } from "@tanstack/react-query";
import type {
  Organization,
  OrganizationChildren,
  OrganizationContactList,
  SimilarOrganizationsQuery,
} from "@crm/shared/api/organizations";
import type { FilterState } from "@crm/shared/filters";
import { api } from "@/lib/api";
import { recordKeys } from "@/lib/records";

export const organizationKeys = {
  all: ["organizations"] as const,
  detail: (id: string) => recordKeys.detail("organization", id),
  contacts: (id: string) => ["organizations", "contacts", id] as const,
  children: (id: string) => ["organizations", "children", id] as const,
  similar: (query: SimilarOrganizationsQuery) => ["organizations", "similar", query] as const,
};

/** Changing the primary link also changes the badge on the previous organization's page. */
export async function refreshContactLinks(client: QueryClient, contactId: string) {
  await Promise.all([
    client.invalidateQueries({ queryKey: recordKeys.detail("contact", contactId) }),
    client.invalidateQueries({ queryKey: recordKeys.lists("contact") }),
    client.invalidateQueries({ queryKey: ["organizations", "contacts"] }),
  ]);
}

export function organizationQuery(id: string) {
  return queryOptions({
    queryKey: organizationKeys.detail(id),
    queryFn: ({ signal }) => api.get<Organization>(`/organizations/${id}`, undefined, signal),
  });
}

/** Linked contacts shown on an organization's page; the rest are in the filtered contact list. */
export const CONTACTS_PAGE_SIZE = 50;

export function organizationContactsQuery(id: string) {
  return queryOptions({
    queryKey: organizationKeys.contacts(id),
    queryFn: ({ signal }) =>
      api.get<OrganizationContactList>(
        `/organizations/${id}/contacts`,
        { pageSize: CONTACTS_PAGE_SIZE },
        signal,
      ),
  });
}

export function organizationChildrenQuery(id: string) {
  return queryOptions({
    queryKey: organizationKeys.children(id),
    queryFn: ({ signal }) =>
      api.get<OrganizationChildren>(`/organizations/${id}/children`, undefined, signal),
  });
}

/** The contact list filtered to the contacts linked to an organization. */
export function linkedContactsFilter(organizationId: string): FilterState {
  return {
    connector: "and",
    groups: [
      { connector: "and", rules: [{ field: "organizationId", operator: "in", value: [organizationId] }] },
    ],
  };
}

/** `https://www.example.org/about` → `example.org`; null when there is no host. */
export function websiteDomain(website: string | null | undefined): string | null {
  if (!website) return null;
  const host = website
    .trim()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//i, "")
    .split(/[/?#:]/)[0]
    ?.replace(/^www\./i, "");
  return host || null;
}

/** A link target for a stored website: http(s) only (older values may lack the scheme). */
export function websiteHref(website: string | null | undefined): string | null {
  if (!website?.trim()) return null;
  const value = website.trim();
  if (/^https?:\/\//i.test(value)) return value;
  // Another scheme (not a host followed by a port).
  if (/^[a-z][a-z0-9+.-]*:(?!\d)/i.test(value)) return null;
  return `https://${value}`;
}

/** Core organization fields shown in the details card, in display order (when the catalog has them). */
export const DETAIL_FIELDS = [
  "legalName",
  "type",
  "industry",
  "size",
  "website",
  "email",
  "phone",
  "addressStreet",
  "addressPostalCode",
  "addressCity",
  "addressRegion",
  "addressCountry",
  "ownerId",
  "teamId",
  "tags",
  "description",
];
