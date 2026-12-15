import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { FieldCatalog, FieldDescriptor } from "@crm/shared/api/records";
import type { RecordType } from "@crm/shared/entities";
import { levelAtLeast, type AccessLevel } from "@crm/shared/roles";
import { Card, CardContent, CardHeader, CardTitle } from "@meldgrove/ui/card";
import { useHasRole } from "@/hooks/use-me";
import { useT } from "@/i18n";
import { INLINE_EDIT_KINDS, recordKeys } from "@/lib/records";
import { cn } from "@meldgrove/ui/utils";
import { usePatchField } from "./hooks";
import { InlineField } from "./inline-field";
import { recordMessages } from "./messages";

export type FieldGroupSection = { id: string | null; name: string | null; fields: FieldDescriptor[] };

/** Custom fields by property group (in group order), ungrouped ones last. Archived fields are left out. */
export function groupCustomFields(
  fields: FieldDescriptor[],
  groups: FieldCatalog["groups"],
): FieldGroupSection[] {
  const custom = fields.filter((field) => field.source === "custom" && !field.archived);
  const sections: FieldGroupSection[] = [...groups]
    .sort((a, b) => a.displayOrder - b.displayOrder)
    .map((group) => ({
      id: group.id,
      name: group.name,
      fields: custom.filter((field) => field.groupId === group.id),
    }));
  const known = new Set(groups.map((group) => group.id));
  sections.push({
    id: null,
    name: null,
    fields: custom.filter((field) => !field.groupId || !known.has(field.groupId)),
  });
  return sections.filter((section) => section.fields.length);
}

export type EditableRecord = {
  id: string;
  version: number;
  access: AccessLevel;
  /** Values keyed by field key (`detailValues(record)` for detail representations). */
  values: Record<string, unknown>;
};

/**
 * A detail representation as an `EditableRecord`. A deleted record can't be
 * changed until it is restored, so it is read-only.
 */
export function editableRecord(
  record: { id: string; version: number; access: AccessLevel; deletedAt?: string | null },
  values: Record<string, unknown>,
): EditableRecord {
  return {
    id: record.id,
    version: record.version,
    access: record.deletedAt ? "read" : record.access,
    values,
  };
}

export type RecordFieldsProps = {
  entityType: RecordType;
  record: EditableRecord;
  fields: FieldDescriptor[];
  /** Two columns on wide screens. */
  columns?: 1 | 2;
  className?: string;
};

/**
 * Fields of a record as label/value rows, each editable inline when the
 * person may change the record and the field. Used for properties and for
 * core fields on detail pages.
 */
export function RecordFields(props: RecordFieldsProps) {
  // The page stays mounted when only the record changes: start over with its version and drafts.
  return <RecordFieldsOf key={props.record.id} {...props} />;
}

function RecordFieldsOf({ entityType, record, fields, columns = 1, className }: RecordFieldsProps) {
  const queryClient = useQueryClient();
  const isMember = useHasRole("member");
  const patch = usePatchField(entityType);
  const [savedVersion, setSavedVersion] = useState(record.version);
  const writable = isMember && levelAtLeast(record.access, "write");
  return (
    <dl className={cn("grid gap-x-6 gap-y-3", columns === 2 && "sm:grid-cols-2", className)}>
      {fields.map((field) => {
        const kindEditable = INLINE_EDIT_KINDS.includes(field.kind);
        const editable = writable && kindEditable && field.editable && field.writable;
        return (
          <div key={field.key} className="flex min-w-0 flex-col gap-0.5">
            <dt className="text-muted-foreground text-xs font-medium">{field.label}</dt>
            <dd className="min-w-0 text-sm">
              <InlineField
                variant="field"
                field={field}
                value={record.values[field.key]}
                values={record.values}
                editable={editable}
                locked={writable && kindEditable && !editable}
                version={Math.max(record.version, savedVersion)}
                onSave={async (value, version) => {
                  const result = await patch({ id: record.id, version }, field, value);
                  setSavedVersion(result.version);
                }}
                onReload={() =>
                  queryClient.refetchQueries(
                    { queryKey: recordKeys.detail(entityType, record.id) },
                    { throwOnError: true },
                  )
                }
              />
            </dd>
          </div>
        );
      })}
    </dl>
  );
}

export type PropertiesPanelProps = {
  entityType: RecordType;
  record: EditableRecord;
  catalog: FieldCatalog;
  /** Card title; default "Properties". */
  title?: string;
  className?: string;
};

/** The custom fields of a record, grouped by property group, editable inline. */
export function PropertiesPanel({ entityType, record, catalog, title, className }: PropertiesPanelProps) {
  const t = useT(recordMessages);
  const sections = groupCustomFields(catalog.fields, catalog.groups);
  return (
    <Card className={className}>
      <CardHeader>
        <CardTitle>{title ?? t("properties")}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-5">
        {sections.length === 0 ? <p className="text-muted-foreground text-sm">{t("noProperties")}</p> : null}
        {sections.map((section) => (
          <section
            key={section.id ?? "other"}
            aria-label={section.name ?? t("otherProperties")}
            className="flex flex-col gap-2"
          >
            {sections.length > 1 || section.name ? (
              <h3 className="text-sm font-semibold">{section.name ?? t("otherProperties")}</h3>
            ) : null}
            <RecordFields entityType={entityType} record={record} fields={section.fields} />
          </section>
        ))}
      </CardContent>
    </Card>
  );
}
