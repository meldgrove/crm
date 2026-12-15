import { useId, useState, type KeyboardEvent } from "react";
import { ListFilter, Plus, Trash2, X } from "lucide-react";
import type { FieldDescriptor, FieldKind } from "@crm/shared/api/records";
import { ACTOR_KINDS, type ActorKind } from "@crm/shared/attribution";
import { isRecordType } from "@crm/shared/entities";
import type { FilterGroup, FilterOperator, FilterRule, FilterState } from "@crm/shared/filters";
import { Badge } from "@meldgrove/ui/badge";
import { Button } from "@meldgrove/ui/button";
import { Input } from "@meldgrove/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@meldgrove/ui/popover";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@meldgrove/ui/select";
import { ToggleGroup, ToggleGroupItem } from "@meldgrove/ui/toggle-group";
import { useT } from "@/i18n";
import {
  EMPTY_FILTER,
  cleanFilter,
  completeRule,
  newRule,
  operatorsForKind,
  ruleCount,
  valueInputFor,
  withOperator,
} from "@/lib/records";
import { cn } from "@meldgrove/ui/utils";
import { DateInput, NumberInput } from "./field-input";
import { MultiOptionSelect, SingleOptionSelect } from "./option-select";
import { Chips, PrincipalMultiPicker, RecordMultiPicker } from "./pickers";
import { TagInput } from "./tag-input";
import { recordMessages } from "./messages";

type T = ReturnType<typeof useT<typeof recordMessages.en>>;

/** The label of an operator, worded for the field kind ("is after" for dates). */
export function operatorLabel(t: T, kind: FieldKind, operator: FilterOperator): string {
  if ((kind === "date" || kind === "datetime") && ["equals", "gt", "lt", "gte", "lte"].includes(operator)) {
    return t(`opDate_${operator as "equals" | "gt" | "lt" | "gte" | "lte"}`);
  }
  if ((kind === "multi_select" || kind === "tags") && (operator === "in" || operator === "not_in")) {
    return t(`opSet_${operator}`);
  }
  return t(`op_${operator}`);
}

/** Fields a person can filter by: filterable, not archived, core fields first. */
export function filterableFields(fields: FieldDescriptor[]): FieldDescriptor[] {
  const usable = fields.filter((field) => field.filterable && !field.archived);
  return [
    ...usable.filter((field) => field.source === "core"),
    ...usable.filter((field) => field.source === "custom"),
  ];
}

function ConnectorToggle({
  value,
  onChange,
  label,
}: {
  value: "and" | "or";
  onChange: (value: "and" | "or") => void;
  label: string;
}) {
  const t = useT(recordMessages);
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <span className="text-muted-foreground">{label}</span>
      <ToggleGroup
        type="single"
        size="sm"
        variant="outline"
        value={value}
        aria-label={label}
        onValueChange={(next) => {
          if (next === "and" || next === "or") onChange(next);
        }}
      >
        <ToggleGroupItem value="and" className="px-3">
          {t("and")}
        </ToggleGroupItem>
        <ToggleGroupItem value="or" className="px-3">
          {t("or")}
        </ToggleGroupItem>
      </ToggleGroup>
    </div>
  );
}

/** Free text values (`in` / `not_in` on text fields): Enter or comma adds one. */
function TextValuesInput({
  value,
  onChange,
  label,
}: {
  value: string[];
  onChange: (value: string[]) => void;
  label: string;
}) {
  const [text, setText] = useState("");
  const add = () => {
    const clean = text.trim();
    setText("");
    if (clean && !value.includes(clean)) onChange([...value, clean]);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter" || event.key === ",") {
      event.preventDefault();
      add();
    }
  };
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <Chips
        items={value.map((item) => ({ id: item, label: item, text: item }))}
        onRemove={(item) => onChange(value.filter((entry) => entry !== item))}
      />
      <Input
        aria-label={label}
        value={text}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={onKeyDown}
        onBlur={add}
      />
    </div>
  );
}

function ActorValueInput({
  value,
  onChange,
}: {
  value: unknown;
  onChange: (value: { kind: ActorKind; id?: string }) => void;
}) {
  const t = useT(recordMessages);
  const current = (value && typeof value === "object" ? value : { kind: "user" }) as {
    kind: ActorKind;
    id?: string | null;
  };
  const ids = current.id ? [current.id] : [];
  return (
    <div className="flex min-w-0 flex-col gap-1.5 sm:flex-row">
      <Select value={current.kind} onValueChange={(kind) => onChange({ kind: kind as ActorKind })}>
        <SelectTrigger aria-label={t("valueLabel")} className="w-full sm:w-44">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {ACTOR_KINDS.map((kind) => (
            <SelectItem key={kind} value={kind}>
              {kind === "user"
                ? t("principal_user")
                : kind === "api_key"
                  ? t("principal_api_key")
                  : t(`actor_${kind}`)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {current.kind === "user" || current.kind === "api_key" ? (
        <PrincipalMultiPicker
          single
          aria-label={current.kind === "user" ? t("choosePerson") : t("principal_api_key")}
          types={[current.kind]}
          value={ids}
          onChange={(next) =>
            onChange(next.length ? { kind: current.kind, id: next[next.length - 1] } : { kind: current.kind })
          }
        />
      ) : null}
    </div>
  );
}

function asStrings(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === "string");
  return typeof value === "string" && value ? [value] : [];
}

function RuleValue({
  field,
  rule,
  onChange,
}: {
  field: FieldDescriptor;
  rule: FilterRule;
  onChange: (rule: FilterRule) => void;
}) {
  const t = useT(recordMessages);
  const input = valueInputFor(field.kind, rule.operator);
  const set = (value: unknown) => onChange({ ...rule, value: value as FilterRule["value"] });
  const label = t("valueLabel");
  const pair = Array.isArray(rule.value) && rule.value.length === 2 ? rule.value : ["", ""];
  const numberOf = (value: unknown) =>
    typeof value === "number" ? value : value === "" || value == null ? null : Number(value);
  const relation =
    field.relation && (isRecordType(field.relation) || field.relation === "segment")
      ? field.relation
      : undefined;

  switch (input) {
    case "none":
      return null;
    case "text":
      return (
        <Input
          aria-label={label}
          value={typeof rule.value === "string" ? rule.value : ""}
          onChange={(event) => set(event.target.value)}
        />
      );
    case "text_values":
      return <TextValuesInput label={label} value={asStrings(rule.value)} onChange={set} />;
    case "number":
      return (
        <NumberInput aria-label={label} value={numberOf(rule.value)} onChange={(value) => set(value ?? "")} />
      );
    case "days":
      return (
        <div className="flex items-center gap-2">
          <div className="w-24">
            <NumberInput
              aria-label={label}
              value={numberOf(rule.value)}
              onChange={(value) => set(value ?? "")}
            />
          </div>
          <span className="text-muted-foreground text-sm">{t("days")}</span>
        </div>
      );
    case "number_range":
      return (
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <NumberInput
              aria-label={t("from")}
              placeholder={t("from")}
              value={numberOf(pair[0])}
              onChange={(value) => set([value ?? "", pair[1]])}
            />
          </div>
          <div className="min-w-0 flex-1">
            <NumberInput
              aria-label={t("to")}
              placeholder={t("to")}
              value={numberOf(pair[1])}
              onChange={(value) => set([pair[0], value ?? ""])}
            />
          </div>
        </div>
      );
    case "date":
      return (
        <DateInput
          aria-label={label}
          value={typeof rule.value === "string" ? rule.value : ""}
          onChange={set}
        />
      );
    case "date_range":
      return (
        <div className="flex items-center gap-2">
          <DateInput
            aria-label={t("from")}
            value={String(pair[0] ?? "")}
            onChange={(from) => set([from, pair[1]])}
          />
          <DateInput
            aria-label={t("to")}
            value={String(pair[1] ?? "")}
            onChange={(to) => set([pair[0], to])}
          />
        </div>
      );
    case "option":
      return (
        <SingleOptionSelect
          aria-label={label}
          showArchived
          required
          options={field.options}
          value={asStrings(rule.value)[0] ?? null}
          onChange={(value) => set(value ?? "")}
        />
      );
    case "options":
      return (
        <MultiOptionSelect
          aria-label={label}
          showArchived
          options={field.options}
          value={asStrings(rule.value)}
          onChange={set}
        />
      );
    case "tags":
      return <TagInput aria-label={label} value={asStrings(rule.value)} onChange={set} />;
    case "principal":
    case "principals":
      return (
        <PrincipalMultiPicker
          aria-label={label}
          single={input === "principal"}
          types={[field.kind === "team" ? "team" : "user"]}
          value={asStrings(rule.value)}
          onChange={(ids) => set(input === "principal" ? (ids[ids.length - 1] ?? "") : ids)}
        />
      );
    case "record":
    case "records":
      return relation ? (
        <RecordMultiPicker
          aria-label={label}
          single={input === "record"}
          entityType={relation}
          value={asStrings(rule.value)}
          onChange={(ids) => set(input === "record" ? (ids[ids.length - 1] ?? "") : ids)}
        />
      ) : (
        <TextValuesInput label={label} value={asStrings(rule.value)} onChange={set} />
      );
    case "actor":
      return <ActorValueInput value={rule.value} onChange={set} />;
  }
}

function RuleRow({
  rule,
  index,
  fields,
  markUnfinished,
  onChange,
  onRemove,
}: {
  rule: FilterRule;
  index: number;
  fields: FieldDescriptor[];
  markUnfinished?: boolean;
  onChange: (rule: FilterRule) => void;
  onRemove: () => void;
}) {
  const t = useT(recordMessages);
  const field = fields.find((candidate) => candidate.key === rule.field);
  const core = fields.filter((candidate) => candidate.source === "core");
  const custom = fields.filter((candidate) => candidate.source === "custom");
  const operators = field ? operatorsForKind(field.kind) : [];
  const unfinished = markUnfinished && field && !completeRule(rule, field.kind);
  const operatorList = operators.includes(rule.operator) ? operators : [rule.operator, ...operators];

  return (
    <li
      aria-label={t("conditionN", { number: index + 1 })}
      className="flex flex-col gap-2 rounded-md border p-2 sm:flex-row sm:flex-wrap sm:items-start sm:border-0 sm:p-0"
    >
      <Select
        value={field ? rule.field : undefined}
        onValueChange={(key) => {
          const next = fields.find((candidate) => candidate.key === key);
          if (next) onChange(newRule(next));
        }}
      >
        <SelectTrigger aria-label={t("fieldLabel")} className="w-full sm:w-48">
          <SelectValue placeholder={t("unknownField", { key: rule.field })} />
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            {custom.length ? <SelectLabel>{t("coreFields")}</SelectLabel> : null}
            {core.map((candidate) => (
              <SelectItem key={candidate.key} value={candidate.key}>
                {candidate.label}
              </SelectItem>
            ))}
          </SelectGroup>
          {custom.length ? (
            <SelectGroup>
              <SelectLabel>{t("customFields")}</SelectLabel>
              {custom.map((candidate) => (
                <SelectItem key={candidate.key} value={candidate.key}>
                  {candidate.label}
                </SelectItem>
              ))}
            </SelectGroup>
          ) : null}
        </SelectContent>
      </Select>
      {field ? (
        <>
          <Select
            value={rule.operator}
            onValueChange={(operator) => onChange(withOperator(rule, field.kind, operator as FilterOperator))}
          >
            <SelectTrigger aria-label={t("operatorLabel")} className="w-full sm:w-44">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {operatorList.map((operator) => (
                <SelectItem key={operator} value={operator}>
                  {operatorLabel(t, field.kind, operator)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <div className="min-w-0 flex-1 sm:min-w-48">
            <RuleValue field={field} rule={rule} onChange={onChange} />
            {unfinished ? (
              <p className="mt-1 text-sm text-amber-700 dark:text-amber-400">{t("unfinishedCondition")}</p>
            ) : null}
          </div>
        </>
      ) : (
        <div className="flex-1" />
      )}
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="self-end sm:self-auto"
        aria-label={t("removeCondition")}
        onClick={onRemove}
      >
        <X />
      </Button>
    </li>
  );
}

export type FilterBuilderProps = {
  /** The record type's field catalog; only filterable fields are offered. */
  fields: FieldDescriptor[];
  /** The draft: may hold incomplete rules (see `cleanFilter`). */
  value: FilterState;
  onChange: (value: FilterState) => void;
  /** Marks incomplete rules, where they must not be left out without a word. */
  markUnfinished?: boolean;
};

/**
 * Builds a filter: groups of conditions, each group joined with And/Or, and
 * the groups joined with And/Or. Operators and value inputs follow the field
 * kind (relative dates, option pickers with archived options, people, records).
 */
export function FilterBuilder({ fields, value, onChange, markUnfinished }: FilterBuilderProps) {
  const t = useT(recordMessages);
  const usable = filterableFields(fields);
  const first = usable[0];

  const setGroup = (index: number, group: FilterGroup | null) => {
    const groups = value.groups.flatMap((current, position) =>
      position === index ? (group && group.rules.length ? [group] : []) : [current],
    );
    onChange({ ...value, groups });
  };
  const addGroup = () => {
    if (!first) return;
    onChange({ ...value, groups: [...value.groups, { connector: "and", rules: [newRule(first)] }] });
  };

  return (
    <div className="flex flex-col gap-3">
      {value.groups.length === 0 ? <p className="text-muted-foreground text-sm">{t("noFilters")}</p> : null}
      {value.groups.length > 1 ? (
        <ConnectorToggle
          label={t("groupsJoin")}
          value={value.connector}
          onChange={(connector) => onChange({ ...value, connector })}
        />
      ) : null}
      {value.groups.map((group, groupIndex) => (
        <section
          key={groupIndex}
          aria-label={t("group", { number: groupIndex + 1 })}
          className={cn(
            "flex flex-col gap-2",
            value.groups.length > 1 && "bg-muted/40 rounded-md border p-2",
          )}
        >
          {value.groups.length > 1 ? (
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-medium">{t("group", { number: groupIndex + 1 })}</h3>
              <Button type="button" variant="ghost" size="sm" onClick={() => setGroup(groupIndex, null)}>
                <Trash2 />
                {t("removeGroup")}
              </Button>
            </div>
          ) : null}
          {group.rules.length > 1 ? (
            <ConnectorToggle
              label={t("rulesJoin")}
              value={group.connector}
              onChange={(connector) => setGroup(groupIndex, { ...group, connector })}
            />
          ) : null}
          <ul className="flex flex-col gap-2">
            {group.rules.map((rule, ruleIndex) => (
              <RuleRow
                key={ruleIndex}
                index={ruleIndex}
                rule={rule}
                fields={usable}
                markUnfinished={markUnfinished}
                onChange={(next) =>
                  setGroup(groupIndex, {
                    ...group,
                    rules: group.rules.map((current, position) => (position === ruleIndex ? next : current)),
                  })
                }
                onRemove={() =>
                  setGroup(groupIndex, {
                    ...group,
                    rules: group.rules.filter((_, position) => position !== ruleIndex),
                  })
                }
              />
            ))}
          </ul>
          <div>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={!first}
              onClick={() =>
                first && setGroup(groupIndex, { ...group, rules: [...group.rules, newRule(first)] })
              }
            >
              <Plus />
              {t("addCondition")}
            </Button>
          </div>
        </section>
      ))}
      <div className="flex flex-wrap gap-2">
        {value.groups.length === 0 ? (
          <Button type="button" variant="outline" size="sm" disabled={!first} onClick={addGroup}>
            <Plus />
            {t("addCondition")}
          </Button>
        ) : (
          <Button type="button" variant="outline" size="sm" disabled={!first} onClick={addGroup}>
            <Plus />
            {t("addGroup")}
          </Button>
        )}
      </div>
    </div>
  );
}

/**
 * The toolbar's filter button: edits a draft in a popover and applies the
 * complete rules (`onApply` receives a clean FilterState).
 */
export function FilterPopover({
  fields,
  value,
  onApply,
}: {
  fields: FieldDescriptor[];
  value: FilterState;
  onApply: (value: FilterState) => void;
}) {
  const t = useT(recordMessages);
  const headingId = useId();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<FilterState>(value);
  const count = ruleCount(value);
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) setDraft(value);
        setOpen(next);
      }}
    >
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" size="sm">
          <ListFilter />
          {t("filters")}
          {count ? (
            <Badge variant="secondary" className="ml-0.5 px-1.5">
              {count}
            </Badge>
          ) : null}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        aria-labelledby={headingId}
        className="max-h-[80vh] w-[min(calc(100vw-1rem),48rem)] overflow-y-auto p-3"
      >
        <h2 id={headingId} className="mb-3 text-sm font-semibold">
          {t("filters")}
        </h2>
        <FilterBuilder fields={fields} value={draft} onChange={setDraft} />
        <div className="mt-4 flex flex-wrap justify-end gap-2 border-t pt-3">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              setDraft(EMPTY_FILTER);
              onApply(EMPTY_FILTER);
              setOpen(false);
            }}
          >
            {t("clearFilters")}
          </Button>
          <Button
            type="button"
            size="sm"
            onClick={() => {
              onApply(cleanFilter(draft, fields));
              setOpen(false);
            }}
          >
            {t("apply")}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
