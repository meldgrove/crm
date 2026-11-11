import { useCallback, useEffect, useState } from "react";
import { keepPreviousData, queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { RECORD_PATHS, type RecordType } from "@crm/shared/entities";
import type { FieldCatalog, FieldDescriptor, RecordList, RecordListQuery } from "@crm/shared/api/records";
import type { SavedView } from "@crm/shared/api/views";
import type { SharePrincipal } from "@crm/shared/api/sharing";
import type { SearchResult, SearchType } from "@crm/shared/api/search";
import { api } from "@/lib/api";
import { useLocale } from "@/i18n";
import { itemsOf, patchBodyFor, primaryField, recordKeys } from "@/lib/records";
import { localizeCatalog } from "./field-labels";

/** The field catalog of a record type (`GET /metadata/{type}/fields`). */
export function fieldCatalogQuery(type: RecordType) {
  return queryOptions({
    queryKey: recordKeys.fields(type),
    queryFn: ({ signal }) => api.get<FieldCatalog>(`/metadata/${type}/fields`, undefined, signal),
    staleTime: 60_000,
  });
}

/** The field catalog with built-in fields in the person's language (see field-labels.ts). */
export function useFieldCatalog(type: RecordType, enabled = true) {
  const locale = useLocale();
  const select = useCallback((catalog: FieldCatalog) => localizeCatalog(catalog, locale), [locale]);
  return useQuery({ ...fieldCatalogQuery(type), enabled, select });
}

/** One page of a record list (`GET /{path}`). Keeps the previous page while the next loads. */
export function useRecordList(type: RecordType, query: Partial<RecordListQuery>, enabled = true) {
  return useQuery({
    queryKey: recordKeys.list(type, query),
    queryFn: ({ signal }) =>
      api.get<RecordList>(`/${RECORD_PATHS[type]}`, query as Record<string, string | number>, signal),
    placeholderData: keepPreviousData,
    enabled,
  });
}

/** Saved views of a list, shared ones included. */
export function useSavedViews(type: RecordType) {
  return useQuery({
    queryKey: recordKeys.views(type),
    queryFn: async ({ signal }) =>
      itemsOf<SavedView>(await api.get(`/views`, { entityType: type }, signal), "views"),
    staleTime: 30_000,
  });
}

/** A value that follows `value` after `delay` ms without changes. */
export function useDebounced<T>(value: T, delay = 250): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return debounced;
}

export type PrincipalType = "user" | "team" | "api_key";

/** People, teams or API keys matching `q` (`GET /sharing/principals`). */
export function usePrincipals(q: string, types: PrincipalType[], enabled = true) {
  return useQuery({
    queryKey: ["sharing", "principals", types.join(","), q],
    queryFn: async ({ signal }) =>
      itemsOf<SharePrincipal>(
        await api.get(`/sharing/principals`, { q: q || undefined, types: types.join(",") }, signal),
        "principals",
        "results",
      ),
    enabled,
    staleTime: 30_000,
  });
}

/** Tag names matching `q` (`GET /tags`). Accepts `[name]`, `[{ name }]` or `{ items }`. */
export function useTagSuggestions(q: string, enabled = true) {
  return useQuery({
    queryKey: ["tags", q],
    queryFn: async ({ signal }) =>
      itemsOf<string | { name?: string; tag?: string }>(
        await api.get(`/tags`, { q: q || undefined }, signal),
        "tags",
      )
        .map((item) => (typeof item === "string" ? item : (item.name ?? item.tag ?? "")))
        .filter(Boolean),
    enabled,
    staleTime: 30_000,
  });
}

/** Global search (`GET /search`). */
export function useSearchResults(q: string, types: SearchType[] | undefined, limit: number, enabled = true) {
  return useQuery({
    queryKey: ["search", q, types?.join(",") ?? "", limit],
    queryFn: async ({ signal }) =>
      itemsOf<SearchResult>(
        await api.get(`/search`, { q, types: types?.join(","), limit }, signal),
        "results",
      ),
    enabled: enabled && q.trim().length >= 2,
    placeholderData: keepPreviousData,
    staleTime: 15_000,
  });
}

/**
 * Labels of records by id, for chips of relation filters: loads the type's
 * catalog to find its primary field, then the rows.
 */
export function useRecordLabels(type: RecordType | undefined, ids: string[]) {
  const catalog = useFieldCatalog(type ?? "contact", !!type && ids.length > 0);
  const primary = catalog.data ? primaryField(catalog.data.fields) : undefined;
  return useQuery({
    queryKey: [type ? RECORD_PATHS[type] : "", "labels", ids.join(",")],
    queryFn: async ({ signal }) => {
      const list = await api.get<RecordList>(
        `/${RECORD_PATHS[type!]}`,
        { ids: ids.join(","), columns: primary!.key, pageSize: Math.min(200, ids.length) },
        signal,
      );
      return Object.fromEntries(list.items.map((row) => [row.id, String(row.values[primary!.key] ?? "")]));
    },
    enabled: !!type && ids.length > 0 && !!primary,
    staleTime: 60_000,
  });
}

type RowRef = { id: string; version: number };

/**
 * Saves one field of a record and updates cached lists and the detail:
 * the new value and version appear immediately, then the data refreshes.
 * Throws `ApiError` (409 edited elsewhere, 422 invalid, 403 not allowed).
 */
export function usePatchField(type: RecordType) {
  const queryClient = useQueryClient();
  return async (row: RowRef, field: FieldDescriptor, value: unknown) => {
    const result = await api.patch<Record<string, unknown> | undefined>(
      `/${RECORD_PATHS[type]}/${row.id}`,
      patchBodyFor(field, value, row.version),
    );
    const version = typeof result?.version === "number" ? result.version : row.version + 1;
    queryClient.setQueriesData<RecordList>({ queryKey: recordKeys.lists(type) }, (old) =>
      old
        ? {
            ...old,
            items: old.items.map((item) =>
              item.id === row.id
                ? { ...item, version, values: { ...item.values, [field.key]: value } }
                : item,
            ),
          }
        : old,
    );
    if (result && typeof result === "object" && result.id === row.id) {
      queryClient.setQueryData(recordKeys.detail(type, row.id), result);
    }
    void queryClient.invalidateQueries({ queryKey: recordKeys.all(type) });
    return { version };
  };
}
