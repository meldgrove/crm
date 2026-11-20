import { useCallback, useSyncExternalStore } from "react";
import { useQueryClient, type QueryKey } from "@tanstack/react-query";
import { recordKeys } from "@/lib/records";
import { adminKeys } from "@/modules/admin/api";
import { formKeys } from "@/modules/forms/api";
import { mailingKeys } from "@/modules/mailings/api";
import { segmentKeys } from "@/modules/segments/api";
import { webhookKeys } from "@/modules/webhooks/api";

/** Where the page of a sidebar item's record keeps it: the query key, up to the id. */
const RECORD_QUERIES: Record<string, (id: string) => QueryKey> = {
  "/contacts": (id) => recordKeys.detail("contact", id),
  "/organizations": (id) => recordKeys.detail("organization", id),
  "/deals": (id) => recordKeys.detail("deal", id),
  "/meetings": (id) => recordKeys.detail("meeting", id),
  "/events": (id) => recordKeys.detail("event", id),
  "/forms": formKeys.detail,
  "/segments": segmentKeys.detail,
  "/mailings": mailingKeys.detail,
  // emailKeys.detail(id, remoteImages): either variant names the email.
  "/emails": (id) => ["emails", "detail", id],
  "/admin/webhooks": webhookKeys.detail,
  "/admin/teams": adminKeys.team,
};

/** A record's name: `name`, else `title`, else `subject` (emails). */
export function nameOf(data: unknown): string | undefined {
  if (!data || typeof data !== "object") return undefined;
  for (const key of ["name", "title", "subject"]) {
    const value = (data as Record<string, unknown>)[key];
    if (typeof value === "string" && value.trim()) return value;
  }
  return undefined;
}

/**
 * The name of the record a page shows, for its breadcrumbs, from the data
 * the page loaded: nothing more is fetched. Undefined until it is there;
 * `untitled` for one without a name (an email without a subject).
 */
export function useRecordName(
  record: { itemHref: string; id: string } | null,
  untitled: string,
): string | undefined {
  const client = useQueryClient();
  const subscribe = useCallback(
    (listener: () => void) => client.getQueryCache().subscribe(listener),
    [client],
  );
  const key = record ? RECORD_QUERIES[record.itemHref]?.(record.id) : undefined;
  return useSyncExternalStore(subscribe, () => {
    if (!key) return undefined;
    const loaded = client.getQueriesData({ queryKey: key }).filter(([, data]) => data !== undefined);
    if (loaded.length === 0) return undefined;
    return loaded.map(([, data]) => nameOf(data)).find(Boolean) ?? untitled;
  });
}
