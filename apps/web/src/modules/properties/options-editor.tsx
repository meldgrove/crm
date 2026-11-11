import { Archive, ArchiveRestore, ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { OPTION_COLORS, type FieldOption, type OptionColor } from "@crm/shared/custom-fields";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { optionColorClass } from "@/components/records/field-value";
import { useT } from "@/i18n";
import { cn } from "@/lib/utils";
import { optionValueFromLabel } from "./api";
import { propertyMessages } from "./messages";

/** An option while editing: saved options keep their value forever. */
export type DraftOption = FieldOption & { saved: boolean; valueEdited: boolean };

export function draftOptions(options: FieldOption[]): DraftOption[] {
  return options.map((option) => ({ ...option, saved: true, valueEdited: true }));
}

const VALUE = /^[a-z0-9_-]+$/i;

/** Problems of the options, by index; `list` for the whole list. */
export function optionProblems(options: DraftOption[]): {
  list?: "noOptions";
  byIndex: Record<number, "duplicateValue" | "invalidValue">;
} {
  const byIndex: Record<number, "duplicateValue" | "invalidValue"> = {};
  const seen = new Map<string, number>();
  options.forEach((option, index) => {
    if (!VALUE.test(option.value)) byIndex[index] = "invalidValue";
    else if (seen.has(option.value.toLowerCase())) byIndex[index] = "duplicateValue";
    seen.set(option.value.toLowerCase(), index);
  });
  return { list: options.length ? undefined : "noOptions", byIndex };
}

export function OptionsEditor({
  options,
  onChange,
  errors,
}: {
  options: DraftOption[];
  onChange: (options: DraftOption[]) => void;
  /** Server messages by option index. */
  errors?: Record<number, string>;
}) {
  const t = useT(propertyMessages);
  const problems = optionProblems(options);
  const update = (index: number, patch: Partial<DraftOption>) =>
    onChange(options.map((option, position) => (position === index ? { ...option, ...patch } : option)));
  const move = (index: number, step: -1 | 1) => {
    const target = index + step;
    if (target < 0 || target >= options.length) return;
    const next = [...options];
    [next[index], next[target]] = [next[target]!, next[index]!];
    onChange(next);
  };

  return (
    <div className="flex flex-col gap-2">
      <p className="text-muted-foreground text-xs">{t("optionValueHint")}</p>
      <ol className="flex flex-col gap-2">
        {options.map((option, index) => {
          const number = index + 1;
          const name = option.label || String(number);
          const problem =
            errors?.[index] ?? (problems.byIndex[index] ? t(problems.byIndex[index]!) : undefined);
          return (
            <li
              key={index}
              className={cn("flex flex-col gap-1.5 rounded-md border p-2", option.archived && "bg-muted/50")}
            >
              <div className="flex flex-wrap items-center gap-2">
                <Select
                  value={option.color}
                  onValueChange={(color) => update(index, { color: color as OptionColor })}
                >
                  <SelectTrigger size="sm" className="w-28" aria-label={t("optionColor", { number })}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {OPTION_COLORS.map((color) => (
                      <SelectItem key={color} value={color}>
                        <span
                          className={cn("size-3 rounded-full border", optionColorClass(color))}
                          aria-hidden
                        />
                        {t(`color_${color}`)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Input
                  className="h-8 min-w-32 flex-1"
                  value={option.label}
                  maxLength={200}
                  aria-label={t("optionLabel", { number })}
                  onChange={(event) =>
                    update(index, {
                      label: event.target.value,
                      ...(option.valueEdited ? {} : { value: optionValueFromLabel(event.target.value) }),
                    })
                  }
                />
                {option.saved ? (
                  <code className="bg-muted rounded px-1.5 py-0.5 text-xs">
                    <span className="sr-only">{t("optionValue", { number })}: </span>
                    {option.value}
                  </code>
                ) : (
                  <Input
                    className="h-8 w-32 font-mono text-xs"
                    value={option.value}
                    maxLength={100}
                    aria-label={t("optionValue", { number })}
                    aria-invalid={problem ? true : undefined}
                    onChange={(event) => update(index, { value: event.target.value, valueEdited: true })}
                  />
                )}
                {option.archived ? <Badge variant="outline">{t("archived")}</Badge> : null}
                <div className="ml-auto flex gap-0.5">
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    disabled={index === 0}
                    aria-label={t("moveOptionUp", { label: name })}
                    onClick={() => move(index, -1)}
                  >
                    <ArrowUp />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    disabled={index === options.length - 1}
                    aria-label={t("moveOptionDown", { label: name })}
                    onClick={() => move(index, 1)}
                  >
                    <ArrowDown />
                  </Button>
                  {option.saved ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={
                        option.archived
                          ? t("unarchiveOption", { label: name })
                          : t("archiveOption", { label: name })
                      }
                      onClick={() => update(index, { archived: !option.archived })}
                    >
                      {option.archived ? <ArchiveRestore /> : <Archive />}
                    </Button>
                  ) : (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={t("removeOption", { label: name })}
                      onClick={() => onChange(options.filter((_, position) => position !== index))}
                    >
                      <Trash2 />
                    </Button>
                  )}
                </div>
              </div>
              {problem ? (
                <p role="alert" className="text-destructive text-xs">
                  {problem}
                </p>
              ) : null}
            </li>
          );
        })}
      </ol>
      {problems.list ? <p className="text-muted-foreground text-sm">{t(problems.list)}</p> : null}
      <div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() =>
            onChange([
              ...options,
              { value: "", label: "", color: "gray", archived: false, saved: false, valueEdited: false },
            ])
          }
        >
          <Plus />
          {t("addOption")}
        </Button>
      </div>
    </div>
  );
}
