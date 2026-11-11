import { useId } from "react";
import { ArrowLeft, ArrowRight, Columns3, RotateCcw } from "lucide-react";
import type { FieldDescriptor } from "@crm/shared/api/records";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useT } from "@/i18n";
import { common } from "@/i18n/common";
import { WIDTH_PRESETS, type ColumnSetting, type WidthPreset } from "@/lib/records";
import { recordMessages } from "./messages";

function presetOf(width: number | undefined): WidthPreset | "default" {
  if (!width) return "default";
  const match = (Object.entries(WIDTH_PRESETS) as [WidthPreset, number][]).find(
    ([, preset]) => preset === width,
  );
  return match ? match[0] : "default";
}

/** Moves the column at `index` one step left (-1) or right (+1); the primary column stays first. */
export function moveColumn(columns: ColumnSetting[], index: number, step: -1 | 1): ColumnSetting[] {
  const target = index + step;
  if (index < 1 || target < 1 || target >= columns.length) return columns;
  const next = [...columns];
  [next[index], next[target]] = [next[target]!, next[index]!];
  return next;
}

export type ColumnSettingsProps = {
  fields: FieldDescriptor[];
  /** The shown columns in order, the primary first. */
  columns: ColumnSetting[];
  /** New columns, or undefined to reset to the defaults (or the saved view). */
  onChange: (columns: ColumnSetting[] | undefined) => void;
};

/** Chooses, orders and sizes list columns. */
export function ColumnSettings({ fields, columns, onChange }: ColumnSettingsProps) {
  const t = useT(recordMessages);
  const tc = useT(common);
  const id = useId();
  const byKey = new Map(fields.map((field) => [field.key, field]));
  const shown = new Set(columns.map((column) => column.key));
  const hidden = fields
    .filter((field) => !shown.has(field.key) && !field.archived)
    .sort((a, b) => a.label.localeCompare(b.label));
  const width = (preset: WidthPreset | "default") =>
    preset === "default" ? undefined : WIDTH_PRESETS[preset];

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" size="sm">
          <Columns3 />
          {tc("columns")}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="max-h-[75vh] w-[min(calc(100vw-1rem),26rem)] overflow-y-auto p-0"
      >
        <section aria-labelledby={`${id}-shown`} className="p-3">
          <h2 id={`${id}-shown`} className="mb-2 text-sm font-semibold">
            {t("columnsShown")}
          </h2>
          <ul className="flex flex-col gap-1">
            {columns.map((column, index) => {
              const field = byKey.get(column.key);
              const label = field?.label ?? column.key;
              const primary = index === 0 && !!field?.primary;
              return (
                <li key={column.key} className="flex flex-wrap items-center gap-1.5 rounded-md py-1">
                  <Checkbox
                    id={`${id}-${column.key}`}
                    checked
                    disabled={primary}
                    aria-label={t("hideColumn", { label })}
                    onCheckedChange={() => onChange(columns.filter((item) => item.key !== column.key))}
                  />
                  <label htmlFor={`${id}-${column.key}`} className="min-w-0 flex-1 truncate text-sm">
                    {label}
                  </label>
                  {primary ? (
                    <Badge variant="outline" className="text-muted-foreground">
                      {t("pinned")}
                    </Badge>
                  ) : (
                    <>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        aria-label={t("moveLeft", { label })}
                        disabled={index <= 1}
                        onClick={() => onChange(moveColumn(columns, index, -1))}
                      >
                        <ArrowLeft />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        aria-label={t("moveRight", { label })}
                        disabled={index >= columns.length - 1}
                        onClick={() => onChange(moveColumn(columns, index, 1))}
                      >
                        <ArrowRight />
                      </Button>
                    </>
                  )}
                  <Select
                    value={presetOf(column.width)}
                    onValueChange={(preset) =>
                      onChange(
                        columns.map((item) =>
                          item.key === column.key
                            ? { key: item.key, width: width(preset as WidthPreset | "default") }
                            : item,
                        ),
                      )
                    }
                  >
                    <SelectTrigger size="sm" className="h-7 w-28" aria-label={t("widthOf", { label })}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="default">{t("widthDefault")}</SelectItem>
                      <SelectItem value="narrow">{t("widthNarrow")}</SelectItem>
                      <SelectItem value="medium">{t("widthMedium")}</SelectItem>
                      <SelectItem value="wide">{t("widthWide")}</SelectItem>
                    </SelectContent>
                  </Select>
                </li>
              );
            })}
          </ul>
        </section>
        {hidden.length ? (
          <section aria-labelledby={`${id}-hidden`} className="border-t p-3">
            <h2 id={`${id}-hidden`} className="mb-2 text-sm font-semibold">
              {t("columnsHidden")}
            </h2>
            <ul className="flex flex-col gap-1">
              {hidden.map((field) => (
                <li key={field.key} className="flex items-center gap-2 py-1">
                  <Checkbox
                    id={`${id}-${field.key}`}
                    checked={false}
                    aria-label={t("showColumn", { label: field.label })}
                    onCheckedChange={() => onChange([...columns, { key: field.key }])}
                  />
                  <label htmlFor={`${id}-${field.key}`} className="min-w-0 flex-1 truncate text-sm">
                    {field.label}
                  </label>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
        <div className="border-t p-2">
          <Button type="button" variant="ghost" size="sm" onClick={() => onChange(undefined)}>
            <RotateCcw />
            {t("resetColumns")}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
