import { useState } from "react";
import { Check, ChevronsUpDown, X } from "lucide-react";
import { Button } from "@meldgrove/ui/button";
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
import { cn } from "@meldgrove/ui/utils";
import { useUsers } from "../api";

/** Picks a person by name or email (administrators: uses the user list). */
export function PersonPicker(props: {
  id: string;
  value: string | null;
  /** Shown while the chosen person's name is not known yet. */
  label?: string | null;
  onChange: (person: { id: string; name: string } | null) => void;
  placeholder: string;
  empty: string;
  clearLabel?: string;
  exclude?: Set<string>;
  excludeSuperadmins?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [chosen, setChosen] = useState<string | null>(props.label ?? null);
  const users = useUsers({ q: q.trim() || undefined, pageSize: 20 });
  const options = (users.data?.items ?? []).filter(
    (user) => !props.exclude?.has(user.id) && !(props.excludeSuperadmins && user.role === "superadmin"),
  );
  const label = props.value ? (chosen ?? props.label ?? props.value) : null;
  return (
    <div className="flex gap-1">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            id={props.id}
            type="button"
            variant="outline"
            role="combobox"
            aria-expanded={open}
            className="min-w-0 flex-1 justify-between font-normal"
          >
            <span className={cn("truncate", !label && "text-muted-foreground")}>
              {label ?? props.placeholder}
            </span>
            <ChevronsUpDown className="opacity-50" />
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-(--radix-popover-trigger-width) min-w-64 p-0" align="start">
          <Command shouldFilter={false}>
            <CommandInput value={q} onValueChange={setQ} placeholder={props.placeholder} />
            <CommandList>
              {users.isFetching && options.length === 0 ? (
                <div className="flex justify-center py-4">
                  <Spinner />
                </div>
              ) : (
                <CommandEmpty>{props.empty}</CommandEmpty>
              )}
              <CommandGroup>
                {options.map((user) => (
                  <CommandItem
                    key={user.id}
                    value={user.id}
                    onSelect={() => {
                      props.onChange({ id: user.id, name: user.name });
                      setChosen(user.name);
                      setOpen(false);
                    }}
                  >
                    <Check className={cn("size-4", props.value === user.id ? "opacity-100" : "opacity-0")} />
                    <div className="min-w-0">
                      <div className="truncate">{user.name}</div>
                      <div className="text-muted-foreground truncate text-xs">{user.email}</div>
                    </div>
                  </CommandItem>
                ))}
              </CommandGroup>
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
      {props.value && props.clearLabel ? (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label={props.clearLabel}
          title={props.clearLabel}
          onClick={() => {
            setChosen(null);
            props.onChange(null);
          }}
        >
          <X />
        </Button>
      ) : null}
    </div>
  );
}
