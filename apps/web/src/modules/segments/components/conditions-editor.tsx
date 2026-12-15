import { useMemo } from "react";
import { TriangleAlert } from "lucide-react";
import type { FieldDescriptor } from "@crm/shared/api/records";
import type { FilterState } from "@crm/shared/filters";
import { Alert, AlertDescription } from "@meldgrove/ui/alert";
import { Spinner } from "@meldgrove/ui/spinner";
import { LoadingState, ErrorState } from "@meldgrove/ui/states";
import { FilterBuilder, operatorLabel } from "@/components/records/filter-builder";
import { useDebounced, useFieldCatalog } from "@/components/records/hooks";
import { recordMessages } from "@/components/records/messages";
import { useFormatter } from "@/hooks/use-me";
import { useT } from "@/i18n";
import { errorMessage } from "@/lib/api";
import { loadFailed, cleanFilter } from "@/lib/records";
import { useSegmentPreview } from "../api";
import { segmentMessages } from "../messages";

/** The live count of a filter's matches (contacts the person can read). */
function LiveCount({ filters, enabled }: { filters: FilterState; enabled: boolean }) {
  const t = useT(segmentMessages);
  const format = useFormatter();
  const debounced = useDebounced(filters, 400);
  const preview = useSegmentPreview(debounced, enabled);
  return (
    <div aria-live="polite" className="flex flex-col gap-2">
      {preview.isError ? (
        <Alert variant="destructive">
          <TriangleAlert />
          <AlertDescription>{errorMessage(preview.error)}</AlertDescription>
        </Alert>
      ) : preview.data === undefined || preview.isFetching ? (
        <p className="text-muted-foreground flex items-center gap-2 text-sm">
          <Spinner />
          {t("counting")}
        </p>
      ) : (
        <>
          <p className="text-sm font-medium">
            {preview.data.count === 1
              ? t("matchingOne")
              : t("matching", { count: format.number(preview.data.count) })}
          </p>
          {preview.data.sample.length > 0 ? (
            <p className="text-muted-foreground text-sm">
              {preview.data.sample
                .slice(0, 5)
                .map((member) => member.name)
                .join(", ")}
              {preview.data.count > 5 ? ", …" : ""}
            </p>
          ) : null}
        </>
      )}
    </div>
  );
}

/** Conditions of a dynamic segment: the filter builder over contact fields with a live count. */
export function ConditionsEditor(props: { value: FilterState; onChange: (value: FilterState) => void }) {
  const catalog = useFieldCatalog("contact");
  const fields = useMemo(() => catalog.data?.fields ?? [], [catalog.data]);
  const clean = useMemo(() => cleanFilter(props.value, fields), [props.value, fields]);
  if (catalog.isPending) return <LoadingState />;
  if (loadFailed(catalog)) return <ErrorState error={catalog.error} onRetry={() => void catalog.refetch()} />;
  return (
    <div className="flex flex-col gap-4">
      <FilterBuilder fields={fields} value={props.value} onChange={props.onChange} markUnfinished />
      <LiveCount filters={clean} enabled={catalog.isSuccess} />
    </div>
  );
}

function valueText(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (Array.isArray(value)) return value.map(String).join(", ");
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

/** The conditions as read-only sentences, for people who can't change the segment. */
export function ConditionsSummary({ value }: { value: FilterState }) {
  const tr = useT(recordMessages);
  const catalog = useFieldCatalog("contact");
  const byKey = new Map<string, FieldDescriptor>(
    (catalog.data?.fields ?? []).map((field) => [field.key, field]),
  );
  return (
    <ul className="flex flex-col gap-1 text-sm">
      {value.groups.flatMap((group, groupIndex) =>
        group.rules.map((rule, ruleIndex) => {
          const field = byKey.get(rule.field);
          return (
            <li key={`${groupIndex}-${ruleIndex}`}>
              <span className="font-medium">{field?.label ?? rule.field}</span>{" "}
              {field ? operatorLabel(tr, field.kind, rule.operator) : rule.operator}{" "}
              <span className="text-muted-foreground">{valueText(rule.value)}</span>
            </li>
          );
        }),
      )}
    </ul>
  );
}
