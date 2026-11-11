import { useId, useState } from "react";
import { ChevronsUpDown, X } from "lucide-react";
import type { FieldOption } from "@crm/shared/custom-fields";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useT } from "@/i18n";
import { common } from "@/i18n/common";
import { cn } from "@/lib/utils";
import { OptionBadge } from "./field-value";
import { recordMessages } from "./messages";

/**
 * Options a person may choose: active ones, plus archived ones the record
 * already holds (`held`) or all archived ones in filters (`showArchived`).
 * Values without a matching option stay visible as raw values.
 */
export function choosableOptions(
  options: FieldOption[] | undefined,
  held: string[],
  showArchived = false,
): FieldOption[] {
  const list = (options ?? []).filter(
    (option) => !option.archived || showArchived || held.includes(option.value),
  );
  const unknown = held
    .filter((value) => !(options ?? []).some((option) => option.value === value))
    .map((value) => ({ value, label: value, color: "gray" as const, archived: false }));
  return [...list, ...unknown];
}

/** Checkboxes of options (multi-select editors and filters). */
export function OptionChecklist({
  options,
  value,
  onChange,
  label,
}: {
  options: FieldOption[];
  value: string[];
  onChange: (value: string[]) => void;
  label?: string;
}) {
  const id = useId();
  return (
    <div role="group" aria-label={label} className="flex max-h-64 flex-col gap-0.5 overflow-y-auto p-1">
      {options.map((option, index) => {
        const checked = value.includes(option.value);
        return (
          <label
            key={option.value}
            htmlFor={`${id}-${index}`}
            className="hover:bg-accent flex cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5"
          >
            <Checkbox
              id={`${id}-${index}`}
              checked={checked}
              aria-label={option.label}
              onCheckedChange={(next) =>
                onChange(
                  next === true ? [...value, option.value] : value.filter((item) => item !== option.value),
                )
              }
            />
            <OptionBadge option={option} value={option.value} />
          </label>
        );
      })}
    </div>
  );
}

/** Several options: chips with remove buttons and a checklist popover. */
export function MultiOptionSelect({
  options,
  value,
  onChange,
  showArchived,
  id,
  disabled,
  "aria-label": ariaLabel,
  "aria-invalid": ariaInvalid,
}: {
  options: FieldOption[] | undefined;
  value: string[];
  onChange: (value: string[]) => void;
  showArchived?: boolean;
  id?: string;
  disabled?: boolean;
  "aria-label"?: string;
  "aria-invalid"?: boolean;
}) {
  const t = useT(recordMessages);
  const [open, setOpen] = useState(false);
  const choosable = choosableOptions(options, value, showArchived);
  const optionOf = (item: string) => choosable.find((option) => option.value === item);
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      {value.length ? (
        <ul className="flex flex-wrap gap-1">
          {value.map((item) => (
            <li key={item} className="inline-flex items-center gap-0.5">
              <OptionBadge option={optionOf(item)} value={item} />
              {disabled ? null : (
                <button
                  type="button"
                  className="hover:bg-muted focus-visible:ring-ring rounded-full p-0.5 outline-none focus-visible:ring-2"
                  aria-label={t("removeOption", { label: optionOf(item)?.label ?? item })}
                  onClick={() => onChange(value.filter((entry) => entry !== item))}
                >
                  <X className="size-3" />
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : null}
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            id={id}
            type="button"
            variant="outline"
            disabled={disabled}
            aria-label={ariaLabel}
            aria-invalid={ariaInvalid}
            className="w-full justify-between font-normal"
          >
            <span className="text-muted-foreground truncate">
              {value.length ? t("selectedCount", { count: value.length }) : t("chooseOptions")}
            </span>
            <ChevronsUpDown className="opacity-50" />
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-64 p-0" align="start">
          <OptionChecklist options={choosable} value={value} onChange={onChange} label={ariaLabel} />
        </PopoverContent>
      </Popover>
    </div>
  );
}

const NONE = "__none__";

/** One option, with "None" to clear it unless the field is required. */
export function SingleOptionSelect({
  options,
  value,
  onChange,
  required,
  showArchived,
  id,
  disabled,
  defaultOpen,
  onOpenChange,
  "aria-label": ariaLabel,
  "aria-invalid": ariaInvalid,
  "aria-describedby": ariaDescribedBy,
  className,
}: {
  options: FieldOption[] | undefined;
  value: string | null;
  onChange: (value: string | null) => void;
  required?: boolean;
  /** Offer archived options too (filters). */
  showArchived?: boolean;
  id?: string;
  disabled?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  "aria-label"?: string;
  "aria-invalid"?: boolean;
  "aria-describedby"?: string;
  className?: string;
}) {
  const tc = useT(common);
  const choosable = choosableOptions(options, value ? [value] : [], showArchived);
  return (
    <Select
      value={value ?? NONE}
      onValueChange={(next) => onChange(next === NONE ? null : next)}
      disabled={disabled}
      defaultOpen={defaultOpen}
      onOpenChange={onOpenChange}
    >
      <SelectTrigger
        id={id}
        aria-label={ariaLabel}
        aria-invalid={ariaInvalid}
        aria-describedby={ariaDescribedBy}
        className={cn("w-full", className)}
      >
        <SelectValue placeholder={tc("none")} />
      </SelectTrigger>
      <SelectContent>
        {required && value ? null : <SelectItem value={NONE}>{tc("none")}</SelectItem>}
        {choosable.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            <OptionBadge option={option} value={option.value} />
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
