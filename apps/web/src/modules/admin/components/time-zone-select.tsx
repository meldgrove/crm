import { useMemo, useState } from "react";
import { Check, ChevronsUpDown } from "lucide-react";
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
import { cn } from "@meldgrove/ui/utils";

type Zone = { id: string; offset: string; search: string };

let cache: Zone[] | undefined;

function offsetOf(zone: string, now: Date): string {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      timeZoneName: "shortOffset",
    }).formatToParts(now);
    return parts.find((part) => part.type === "timeZoneName")?.value ?? "";
  } catch {
    return "";
  }
}

/** Every IANA time zone the browser knows, with its current UTC offset. */
export function timeZones(): Zone[] {
  if (cache) return cache;
  const ids = new Set<string>(
    typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : ["UTC"],
  );
  ids.add("UTC");
  const now = new Date();
  cache = [...ids].sort().map((id) => ({
    id,
    offset: offsetOf(id, now),
    search: `${id} ${id.replace(/[_/]/g, " ")}`,
  }));
  return cache;
}

/** A searchable list of time zones (combobox). */
export function TimeZoneSelect(props: {
  id?: string;
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  empty: string;
  invalid?: boolean;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const zones = useMemo(() => timeZones(), []);
  const current = zones.find((zone) => zone.id === props.value);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          id={props.id}
          type="button"
          variant="outline"
          role="combobox"
          aria-expanded={open}
          aria-invalid={props.invalid}
          disabled={props.disabled}
          className="w-full justify-between font-normal"
        >
          <span className="truncate">
            {props.value}
            {current?.offset ? <span className="text-muted-foreground ml-2">{current.offset}</span> : null}
          </span>
          <ChevronsUpDown className="opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-(--radix-popover-trigger-width) min-w-64 p-0" align="start">
        <Command>
          <CommandInput placeholder={props.placeholder} />
          <CommandList>
            <CommandEmpty>{props.empty}</CommandEmpty>
            <CommandGroup>
              {zones.map((zone) => (
                <CommandItem
                  key={zone.id}
                  value={zone.search}
                  onSelect={() => {
                    props.onChange(zone.id);
                    setOpen(false);
                  }}
                >
                  <Check className={cn("size-4", zone.id === props.value ? "opacity-100" : "opacity-0")} />
                  <span className="truncate">{zone.id}</span>
                  <span className="text-muted-foreground ml-auto text-xs">{zone.offset}</span>
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
