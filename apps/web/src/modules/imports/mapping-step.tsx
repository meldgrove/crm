import { useMemo } from "react";
import { AlertTriangle, Info } from "lucide-react";
import type { ImportField, ImportFields } from "@crm/shared/api/imports";
import { Alert, AlertDescription } from "@meldgrove/ui/alert";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@meldgrove/ui/select";
import { useT } from "@/i18n";
import type { CsvFile } from "./csv";
import { missingRequired, type ColumnMapping } from "./mapping";
import { wizardMessages } from "./messages";

const NONE = "__none__";
const PREVIEW_ROWS = 3;

/** What a field expects, in the person's language. */
export function useFormatText() {
  const t = useT(wizardMessages);
  return (field: ImportField) => t(`format_${field.format}`, { example: field.example });
}

/** The problems that keep the review from starting: required fields without a column. */
export function useMappingProblems(mapping: ColumnMapping, fields: ImportFields | undefined): string[] {
  const t = useT(wizardMessages);
  return useMemo(() => {
    if (!fields) return [];
    if (Object.keys(mapping).length === 0) return [t("noneMapped")];
    const missing = missingRequired(mapping, fields.fields, fields.requiredGroups);
    return [
      ...missing.groups.map((group) =>
        t("missingField", { field: group.map((field) => field.label).join(t("or")) }),
      ),
      ...missing.fields.map((field) => t("missingField", { field: field.label })),
    ];
  }, [mapping, fields, t]);
}

/** Step 2: a field for each CSV column, with the first values of the column. */
export function MappingStep(props: {
  file: CsvFile;
  fields: ImportFields;
  mapping: ColumnMapping;
  onChange: (mapping: ColumnMapping) => void;
  source?: string;
  disabled?: boolean;
}) {
  const t = useT(wizardMessages);
  const formatText = useFormatText();
  const problems = useMappingProblems(props.mapping, props.fields);
  const byId = useMemo(() => new Map(props.fields.fields.map((field) => [field.id, field])), [props.fields]);
  const used = new Set(Object.values(props.mapping));
  const core = props.fields.fields.filter((field) => field.source === "core");
  const custom = props.fields.fields.filter((field) => field.source === "custom");

  const change = (header: string, value: string) => {
    const next = { ...props.mapping };
    if (value === NONE) delete next[header];
    else next[header] = value;
    props.onChange(next);
  };

  const option = (field: ImportField, header: string) => (
    <SelectItem
      key={field.id}
      value={field.id}
      disabled={used.has(field.id) && props.mapping[header] !== field.id}
    >
      {field.label}
      {field.required ? ` (${t("required")})` : ""}
    </SelectItem>
  );

  return (
    <div className="flex flex-col gap-4">
      <p className="text-muted-foreground text-sm">{t("mapText")}</p>
      <Alert>
        <Info />
        <AlertDescription>
          {props.source ? (
            <p>{t("repeatMapping", { source: props.source })}</p>
          ) : (
            <>
              <p>{t(`duplicates_${props.fields.duplicates ?? "none"}`)}</p>
              {props.fields.fields.some((field) => field.id === "ownerId") ? <p>{t("ownerNote")}</p> : null}
            </>
          )}
        </AlertDescription>
      </Alert>
      <div className="rounded-md border">
        <div
          className="text-muted-foreground hidden gap-3 border-b px-3 py-2 text-xs font-medium sm:grid sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_16rem]"
          aria-hidden="true"
        >
          <span>{t("column")}</span>
          <span>{t("preview")}</span>
          <span>{t("field")}</span>
        </div>
        <ul className="divide-y">
          {props.file.headers.map((header, index) => {
            const preview = props.file.rows
              .slice(0, PREVIEW_ROWS)
              .map((row) => row[index] ?? "")
              .filter((value) => value.trim() !== "");
            const field = props.mapping[header] ? byId.get(props.mapping[header]) : undefined;
            const id = `map-${index}`;
            return (
              <li
                key={header}
                className="grid gap-2 px-3 py-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_16rem] sm:items-start sm:gap-3"
              >
                <label htmlFor={id} className="truncate text-sm font-medium" title={header}>
                  {header}
                </label>
                <p className="text-muted-foreground truncate text-sm" title={preview.join(" · ")}>
                  <span className="sr-only">{t("preview")}: </span>
                  {preview.join(" · ") || "—"}
                </p>
                <div className="flex flex-col gap-1">
                  <Select
                    value={props.mapping[header] ?? NONE}
                    onValueChange={(value) => change(header, value)}
                    disabled={props.disabled}
                  >
                    <SelectTrigger id={id} className="w-full" aria-label={t("fieldFor", { column: header })}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={NONE}>{t("dontImport")}</SelectItem>
                      <SelectGroup>
                        <SelectLabel>{t("coreFields")}</SelectLabel>
                        {core.map((item) => option(item, header))}
                      </SelectGroup>
                      {custom.length > 0 ? (
                        <SelectGroup>
                          <SelectLabel>{t("customFields")}</SelectLabel>
                          {custom.map((item) => option(item, header))}
                        </SelectGroup>
                      ) : null}
                    </SelectContent>
                  </Select>
                  {field ? (
                    <p className="text-muted-foreground text-xs">
                      {field.id === "contactExternalIds"
                        ? t("contactIdsHint")
                        : props.source && (field.format === "pipeline_name" || field.format === "stage_name")
                          ? t("placementHint")
                          : t("expects", { format: formatText(field) })}
                    </p>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      </div>
      {problems.length > 0 ? (
        <Alert variant="destructive">
          <AlertTriangle />
          <AlertDescription>
            <ul className="list-disc pl-4">
              {problems.map((problem) => (
                <li key={problem}>{problem}</li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      ) : null}
    </div>
  );
}
