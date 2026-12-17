import { useState } from "react";
import { levelAtLeast } from "@crm/shared/roles";
import { useDebounced } from "@/components/records/hooks";
import { useT } from "@/i18n";
import { errorMessage } from "@/lib/api";
import { useSegments } from "./api";
import { segmentMessages } from "./messages";

/** Search all readable segments, or only static ones where membership can be changed. */
export function useSegmentChoices(options: { forAdding?: boolean; excludeIds?: string[] } = {}) {
  const t = useT(segmentMessages);
  const [query, onQueryChange] = useState("");
  const q = useDebounced(query.trim());
  const segments = useSegments({
    q: q || undefined,
    pageSize: 50,
    ...(options.forAdding ? { type: "static", minAccess: "write" } : {}),
  });
  const loading = query.trim() !== q || segments.isPending || segments.isPlaceholderData;
  const choices = (loading || segments.isError ? [] : (segments.data?.items ?? [])).filter(
    (segment) =>
      (!options.forAdding || levelAtLeast(segment.access, "write")) &&
      !options.excludeIds?.includes(segment.id),
  );
  return {
    choices,
    error: segments.error,
    empty:
      !q &&
      !loading &&
      segments.isSuccess &&
      !choices.length &&
      segments.data.total === segments.data.items.length,
    search: {
      query,
      onQueryChange,
      loading,
      searchPlaceholder: t("searchPlaceholder"),
      hint: segments.isError ? errorMessage(segments.error) : undefined,
      placeholder: t("chooseSegment"),
    },
  };
}
