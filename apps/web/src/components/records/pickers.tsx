import { useState, type ReactNode } from "react";
import { Building2, Check, ChevronsUpDown, Filter, HandCoins, KeyRound, User, Users, X } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type { SearchType } from "@crm/shared/api/search";
import type { SharePrincipal } from "@crm/shared/api/sharing";
import { isRecordType } from "@crm/shared/entities";
import { Button } from "@meldgrove/ui/button";
import { Badge } from "@meldgrove/ui/badge";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@meldgrove/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@meldgrove/ui/popover";
import { Spinner } from "@meldgrove/ui/spinner";
import { useT } from "@/i18n";
import { common } from "@/i18n/common";
import type { Ref } from "@/lib/records";
import { cn } from "@meldgrove/ui/utils";
import { useDebounced, usePrincipals, useRecordLabels, useSearchResults, type PrincipalType } from "./hooks";
import { recordMessages } from "./messages";

/** Icons of searchable record types. */
export const RECORD_ICONS: Record<SearchType, LucideIcon> = {
  contact: User,
  organization: Building2,
  deal: HandCoins,
  segment: Filter,
};

const PRINCIPAL_ICONS: Record<PrincipalType, LucideIcon> = { user: User, team: Users, api_key: KeyRound };

type ComboboxProps = {
  value: Ref | null;
  onChange: (value: Ref | null) => void;
  placeholder?: string;
  /** Shows a first item that clears the choice, with this label. */
  noneLabel?: string;
  disabled?: boolean;
  id?: string;
  "aria-label"?: string;
  "aria-invalid"?: boolean;
  "aria-describedby"?: string;
  /** Open on mount (inline editors). */
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  className?: string;
};

type Item = { id: string; label: string; detail?: string | null; icon?: LucideIcon };

/** A button that opens a searchable list; the search runs on the server. */
export function SearchCombobox(
  props: ComboboxProps & {
    query: string;
    onQueryChange: (query: string) => void;
    items: Item[];
    loading: boolean;
    searchPlaceholder: string;
    hint?: string;
  },
) {
  const t = useT(recordMessages);
  const tc = useT(common);
  const [open, setOpen] = useState(!!props.defaultOpen);
  const setOpenState = (next: boolean) => {
    setOpen(next);
    if (!next) props.onQueryChange("");
    props.onOpenChange?.(next);
  };
  const choose = (value: Ref | null) => {
    props.onChange(value);
    setOpenState(false);
  };
  return (
    <Popover open={open} onOpenChange={setOpenState}>
      <PopoverTrigger asChild>
        <Button
          id={props.id}
          type="button"
          variant="outline"
          role="combobox"
          aria-expanded={open}
          aria-label={props["aria-label"]}
          aria-invalid={props["aria-invalid"]}
          aria-describedby={props["aria-describedby"]}
          disabled={props.disabled}
          className={cn("w-full justify-between font-normal", props.className)}
        >
          <span className={cn("truncate", !props.value && "text-muted-foreground")}>
            {props.value?.label ?? props.placeholder ?? t("chooseRecord")}
          </span>
          <ChevronsUpDown className="opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-(--radix-popover-trigger-width) min-w-64 p-0" align="start">
        <Command shouldFilter={false} label={props.searchPlaceholder}>
          <CommandInput
            value={props.query}
            onValueChange={props.onQueryChange}
            placeholder={props.searchPlaceholder}
          />
          <CommandList label={t("results")}>
            {props.loading ? (
              <div className="flex justify-center py-4" role="status" aria-label={tc("loading")}>
                <Spinner />
              </div>
            ) : (
              <CommandEmpty>{props.hint ?? tc("noResults")}</CommandEmpty>
            )}
            {/* Not while searching: Enter after a name must never clear the choice. */}
            {props.noneLabel && props.value && !props.query ? (
              <CommandGroup>
                <CommandItem value="__none__" onSelect={() => choose(null)}>
                  <X />
                  {props.noneLabel}
                </CommandItem>
              </CommandGroup>
            ) : null}
            {props.items.length ? (
              <CommandGroup>
                {props.items.map((item) => {
                  const Icon = item.icon;
                  return (
                    <CommandItem
                      key={item.id}
                      value={item.id}
                      onSelect={() => choose({ id: item.id, label: item.label })}
                    >
                      {Icon ? <Icon /> : null}
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span className="truncate">{item.label}</span>
                        {item.detail ? (
                          <span className="text-muted-foreground truncate text-xs">{item.detail}</span>
                        ) : null}
                      </span>
                      {props.value?.id === item.id ? <Check className="ml-auto" /> : null}
                    </CommandItem>
                  );
                })}
              </CommandGroup>
            ) : null}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

/** Picks a user, team or API key (`GET /sharing/principals`). */
export function PrincipalPicker({
  types,
  onPick,
  ...props
}: ComboboxProps & {
  types: PrincipalType[];
  /** Also called with the whole principal (its type) when one is chosen. */
  onPick?: (principal: SharePrincipal) => void;
}) {
  const t = useT(recordMessages);
  const [query, setQuery] = useState("");
  const debounced = useDebounced(query);
  const principals = usePrincipals(debounced, types);
  // Only results of the text now typed may be chosen.
  const searching = query !== debounced || principals.isPending;
  const items = (searching ? [] : (principals.data ?? [])).map((principal) => ({
    id: principal.id,
    label: principal.label,
    detail: principal.detail,
    icon: types.length > 1 ? PRINCIPAL_ICONS[principal.principalType] : undefined,
  }));
  return (
    <SearchCombobox
      {...props}
      onChange={(ref) => {
        props.onChange(ref);
        const principal = ref ? principals.data?.find((candidate) => candidate.id === ref.id) : undefined;
        if (principal) onPick?.(principal);
      }}
      query={query}
      onQueryChange={setQuery}
      items={items}
      loading={searching}
      searchPlaceholder={types.length === 1 && types[0] === "team" ? t("searchTeams") : t("searchPeople")}
    />
  );
}

export function UserPicker(props: ComboboxProps) {
  const t = useT(recordMessages);
  return <PrincipalPicker types={["user"]} placeholder={t("choosePerson")} {...props} />;
}

export function TeamPicker(props: ComboboxProps) {
  const t = useT(recordMessages);
  return <PrincipalPicker types={["team"]} placeholder={t("chooseTeam")} {...props} />;
}

/** Picks a record of one type through global search (at least 2 characters). */
export function RecordPicker({
  entityType,
  excludeIds,
  ...props
}: ComboboxProps & { entityType: SearchType; excludeIds?: string[] }) {
  const t = useT(recordMessages);
  const [query, setQuery] = useState("");
  const text = query.trim();
  const debounced = useDebounced(text);
  const results = useSearchResults(debounced, [entityType], 10);
  // Only results of the text now typed may be chosen.
  const searching =
    text.length >= 2 && (text !== debounced || results.isPending || results.isPlaceholderData);
  const items =
    text.length >= 2 && !searching
      ? (results.data ?? [])
          .filter((result) => !excludeIds?.includes(result.id))
          .map((result) => ({ id: result.id, label: result.title, detail: result.subtitle }))
      : [];
  const entities = t(`entities_${entityType}`);
  return (
    <SearchCombobox
      {...props}
      query={query}
      onQueryChange={setQuery}
      items={items}
      loading={searching}
      searchPlaceholder={t("searchFor", { entities })}
      hint={text.length < 2 ? t("typeMore") : undefined}
    />
  );
}

/** Chips with labelled remove buttons, shared by the multi pickers. */
export function Chips({
  items,
  onRemove,
  disabled,
}: {
  items: { id: string; label: ReactNode; text: string }[];
  onRemove: (id: string) => void;
  disabled?: boolean;
}) {
  const t = useT(recordMessages);
  if (!items.length) return null;
  return (
    <ul className="flex flex-wrap gap-1">
      {items.map((item) => (
        <li key={item.id}>
          <Badge variant="secondary" className="gap-1 pr-1">
            {item.label}
            {disabled ? null : (
              <button
                type="button"
                className="hover:bg-muted-foreground/20 focus-visible:ring-ring rounded-full p-0.5 outline-none focus-visible:ring-2"
                aria-label={t("removeOption", { label: item.text })}
                onClick={() => onRemove(item.id)}
              >
                <X className="size-3" />
              </button>
            )}
          </Badge>
        </li>
      ))}
    </ul>
  );
}

/** Several people/teams by id (filter values). Labels come from the principal list. */
export function PrincipalMultiPicker({
  types,
  single,
  value,
  onChange,
  id,
  "aria-label": ariaLabel,
}: {
  types: PrincipalType[];
  /** One choice: picking replaces it. */
  single?: boolean;
  value: string[];
  onChange: (ids: string[]) => void;
  id?: string;
  "aria-label"?: string;
}) {
  const known = usePrincipals("", types);
  const [labels, setLabels] = useState<Record<string, string>>({});
  const labelOf = (key: string) =>
    labels[key] ?? known.data?.find((principal) => principal.id === key)?.label ?? key;
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <Chips
        items={value.map((key) => ({ id: key, label: labelOf(key), text: labelOf(key) }))}
        onRemove={(key) => onChange(value.filter((item) => item !== key))}
      />
      <PrincipalPicker
        id={id}
        aria-label={ariaLabel}
        types={types}
        value={null}
        onChange={(ref) => {
          if (!ref || value.includes(ref.id)) return;
          setLabels((current) => ({ ...current, [ref.id]: ref.label }));
          onChange(single ? [ref.id] : [...value, ref.id]);
        }}
      />
    </div>
  );
}

/** Several records by id (relation filter values). */
export function RecordMultiPicker({
  entityType,
  single,
  value,
  onChange,
  id,
  "aria-label": ariaLabel,
}: {
  entityType: SearchType;
  /** One choice: picking replaces it. */
  single?: boolean;
  value: string[];
  onChange: (ids: string[]) => void;
  id?: string;
  "aria-label"?: string;
}) {
  const known = useRecordLabels(isRecordType(entityType) ? entityType : undefined, value);
  const [labels, setLabels] = useState<Record<string, string>>({});
  const labelOf = (key: string) => labels[key] ?? known.data?.[key] ?? key;
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <Chips
        items={value.map((key) => ({ id: key, label: labelOf(key), text: labelOf(key) }))}
        onRemove={(key) => onChange(value.filter((item) => item !== key))}
      />
      <RecordPicker
        id={id}
        aria-label={ariaLabel}
        entityType={entityType}
        excludeIds={value}
        value={null}
        onChange={(ref) => {
          if (!ref) return;
          setLabels((current) => ({ ...current, [ref.id]: ref.label }));
          onChange(single ? [ref.id] : [...value, ref.id]);
        }}
      />
    </div>
  );
}
