import type { ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { ExternalLink } from "lucide-react";
import type { FieldCatalog, FieldDescriptor } from "@crm/shared/api/records";
import type { RecordType } from "@crm/shared/entities";
import type { Actor } from "@crm/shared/attribution";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { useT } from "@/i18n";
import { primaryField, recordPath } from "@/lib/records";
import { AttributionLine } from "./attribution-line";
import { FieldValue } from "./field-value";
import { useRecordList } from "./hooks";
import { groupCustomFields } from "./properties-panel";
import { recordMessages } from "./messages";

const ATTRIBUTION_KEYS = ["createdBy", "createdAt", "updatedBy", "updatedAt"];

function FactList({ fields, values }: { fields: FieldDescriptor[]; values: Record<string, unknown> }) {
  return (
    <dl className="grid grid-cols-1 gap-x-4 gap-y-2 sm:grid-cols-[minmax(0,10rem)_1fr]">
      {fields.map((field) => (
        <div key={field.key} className="contents">
          <dt className="text-muted-foreground text-xs font-medium sm:text-sm sm:font-normal">
            {field.label}
          </dt>
          <dd className="min-w-0 text-sm">
            <FieldValue field={field} value={values[field.key]} values={values} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

export type RecordPreviewSheetProps = {
  entityType: RecordType;
  /** The previewed record (the list's `preview` search param); closed when undefined. */
  id: string | undefined;
  catalog: FieldCatalog | undefined;
  onClose: () => void;
  /** Detail page of the record (default `/{path}/{id}`). */
  detailHref?: (id: string) => string;
  /** More content below the properties, e.g. related records. */
  children?: (id: string) => ReactNode;
};

/** A side sheet with a record's key facts and grouped properties. */
export function RecordPreviewSheet({
  entityType,
  id,
  catalog,
  onClose,
  detailHref,
  children,
}: RecordPreviewSheetProps) {
  const t = useT(recordMessages);
  const fields = catalog?.fields ?? [];
  const keys = fields.filter((field) => !field.archived).map((field) => field.key);
  const list = useRecordList(
    entityType,
    { ids: id ?? "", columns: keys.join(","), page: 1, pageSize: 1 },
    !!id && keys.length > 0,
  );
  const row = list.data?.items.find((item) => item.id === id);
  const primary = primaryField(fields);
  const entityLabel = t(`entity_${entityType}`);
  const title = row && primary ? String(row.values[primary.key] ?? "") || t("untitled") : entityLabel;
  const facts = fields.filter(
    (field) =>
      field.source === "core" &&
      field.defaultVisible &&
      !field.primary &&
      !ATTRIBUTION_KEYS.includes(field.key),
  );
  const sections = catalog ? groupCustomFields(catalog.fields, catalog.groups) : [];
  const hasAttribution = fields.some((field) => field.key === "createdBy");

  return (
    <Sheet open={!!id} onOpenChange={(open) => !open && onClose()}>
      <SheetContent
        side="right"
        className="w-full overflow-y-auto sm:max-w-lg"
        onCloseAutoFocus={(event) => {
          const trigger = id ? document.querySelector<HTMLElement>(`[data-preview-trigger="${id}"]`) : null;
          if (trigger) {
            event.preventDefault();
            trigger.focus();
          }
        }}
      >
        <SheetHeader className="pr-10">
          <SheetTitle className="break-words">{title}</SheetTitle>
          <SheetDescription>{entityLabel}</SheetDescription>
        </SheetHeader>
        <div className="flex flex-col gap-5 px-4">
          {!id ? null : list.isPending || list.isPlaceholderData || !catalog ? (
            <LoadingState />
          ) : list.isError ? (
            <ErrorState error={list.error} onRetry={() => void list.refetch()} />
          ) : !row ? (
            <EmptyState title={t("recordUnavailable")} description={t("recordUnavailableText")} />
          ) : (
            <>
              {facts.length ? (
                <section aria-label={t("keyFacts")} className="flex flex-col gap-2">
                  <h3 className="text-sm font-semibold">{t("keyFacts")}</h3>
                  <FactList fields={facts} values={row.values} />
                </section>
              ) : null}
              {sections.map((section) => (
                <section
                  key={section.id ?? "other"}
                  aria-label={section.name ?? t("properties")}
                  className="flex flex-col gap-2"
                >
                  <Separator />
                  <h3 className="text-sm font-semibold">{section.name ?? t("properties")}</h3>
                  <FactList fields={section.fields} values={row.values} />
                </section>
              ))}
              {children?.(row.id)}
              {hasAttribution ? (
                <AttributionLine
                  createdBy={row.values.createdBy as Actor | undefined}
                  createdAt={row.values.createdAt as string | undefined}
                  updatedBy={row.values.updatedBy as Actor | undefined}
                  updatedAt={row.values.updatedAt as string | undefined}
                />
              ) : null}
            </>
          )}
        </div>
        {id && row ? (
          <SheetFooter>
            <Button asChild>
              <Link to={detailHref?.(row.id) ?? recordPath(entityType, row.id)}>
                <ExternalLink />
                {t("openFullRecord")}
              </Link>
            </Button>
          </SheetFooter>
        ) : null}
      </SheetContent>
    </Sheet>
  );
}
