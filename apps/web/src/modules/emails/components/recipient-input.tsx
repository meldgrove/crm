import { useEffect, useId, useState, type KeyboardEvent } from "react";
import { AtSign, TriangleAlert, User, X } from "lucide-react";
import type { RecipientSuggestion, SuppressionReason } from "@crm/shared/api/email";
import { useT } from "@/i18n";
import { common } from "@/i18n/common";
import { Spinner } from "@meldgrove/ui/spinner";
import { cn } from "@meldgrove/ui/utils";
import { useRecipientSuggestions } from "../api";
import { messages } from "../messages";

/** A recipient in the compose form: a contact or a typed address. */
export type Recipient = {
  key: string;
  contactId: string | null;
  email: string;
  name: string | null;
  suppressed: SuppressionReason | null;
};

const ADDRESS = /^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[^\s@<>()",;:]+$/;

export function isEmailAddress(value: string): boolean {
  return ADDRESS.test(value.trim());
}

/** The value after `delay` ms without change. */
export function useDebounced<T>(value: T, delay = 250): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(value), delay);
    return () => window.clearTimeout(timer);
  }, [value, delay]);
  return debounced;
}

const POPOVER =
  "bg-popover text-popover-foreground absolute top-full right-0 left-0 z-50 mt-1 max-h-72 overflow-y-auto rounded-md border p-1 shadow-md";

type Option = { kind: "address"; email: string } | { kind: "contact"; item: RecipientSuggestion };

/**
 * Recipient chips with a contact search (an ARIA combobox): pick a contact
 * with an address, or type an address and press Enter. Suppressed addresses
 * are marked.
 */
export function RecipientInput(props: {
  id: string;
  value: Recipient[];
  onChange: (recipients: Recipient[]) => void;
  invalid?: boolean;
  describedBy?: string;
  autoFocus?: boolean;
}) {
  const t = useT(messages);
  const tc = useT(common);
  const listId = useId();
  const [query, setQuery] = useState("");
  const [focused, setFocused] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [active, setActive] = useState(0);
  const [refused, setRefused] = useState(false);
  const text = query.trim();
  const search = useDebounced(text, 250);
  const suggestions = useRecipientSuggestions({ q: search }, focused && search.length >= 2);
  const taken = new Set(props.value.map((recipient) => recipient.email));
  const typed = text.toLowerCase();
  // Only suggestions for the text now typed may be chosen.
  const searching =
    focused &&
    text.length >= 2 &&
    (text !== search || suggestions.isPending || suggestions.isPlaceholderData);
  const options: Option[] = [
    ...(isEmailAddress(typed) && !taken.has(typed) ? [{ kind: "address" as const, email: typed }] : []),
    ...(text.length >= 2 && !searching ? (suggestions.data?.items ?? []) : [])
      .filter((item) => !taken.has(item.email))
      .map((item) => ({ kind: "contact" as const, item })),
  ];
  const open = focused && !dismissed && options.length > 0;
  const activeIndex = Math.min(active, options.length - 1);
  // Enter during a search: say so only once nothing was found.
  const error = refused && !searching && !open;

  const add = (recipient: Omit<Recipient, "key">) => {
    props.onChange([...props.value, { ...recipient, key: `${recipient.email}-${Date.now()}` }]);
    setQuery("");
    setRefused(false);
    setActive(0);
  };
  const addAddress = (email: string) => {
    const known = suggestions.data?.address?.email === email ? suggestions.data.address : null;
    add({ contactId: null, email, name: null, suppressed: known?.suppressed ?? null });
  };
  const choose = (option: Option) =>
    option.kind === "address"
      ? addAddress(option.email)
      : add({
          contactId: option.item.contactId,
          email: option.item.email,
          name: option.item.name,
          suppressed: option.item.suppressed,
        });
  const commitTyped = () => {
    if (!typed) return;
    if (!isEmailAddress(typed)) setRefused(true);
    else if (taken.has(typed)) setQuery("");
    else addAddress(typed);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      if (options.length === 0) return;
      event.preventDefault();
      setDismissed(false);
      const step = event.key === "ArrowDown" ? 1 : -1;
      setActive((activeIndex + step + options.length) % options.length);
    } else if (event.key === "Enter") {
      if (open && options[activeIndex]) {
        event.preventDefault();
        choose(options[activeIndex]);
      } else if (typed) {
        event.preventDefault();
        commitTyped();
      }
    } else if (event.key === "," || event.key === ";") {
      if (typed) {
        event.preventDefault();
        commitTyped();
      }
    } else if (event.key === "Escape" && open) {
      event.preventDefault();
      event.stopPropagation();
      setDismissed(true);
    } else if (event.key === "Backspace" && query === "" && props.value.length > 0) {
      props.onChange(props.value.slice(0, -1));
    }
  };

  const describedBy = [props.describedBy, error ? `${props.id}-invalid` : null].filter(Boolean).join(" ");

  return (
    <div className="relative">
      <div
        className={cn(
          "border-input dark:bg-input/30 flex min-h-9 w-full flex-wrap items-center gap-1 rounded-md border px-2 py-1 shadow-xs",
          "focus-within:border-ring focus-within:ring-ring/50 focus-within:ring-[3px]",
          (props.invalid || error) && "border-destructive",
        )}
      >
        {props.value.map((recipient) => {
          const label = recipient.name || recipient.email;
          return (
            <span
              key={recipient.key}
              className={cn(
                "bg-secondary text-secondary-foreground inline-flex max-w-full items-center gap-1 rounded-md px-2 py-0.5 text-sm",
                recipient.suppressed && "bg-amber-100 text-amber-950 dark:bg-amber-950 dark:text-amber-100",
              )}
              title={recipient.name ? recipient.email : undefined}
            >
              {recipient.suppressed ? (
                <TriangleAlert className="size-3.5 shrink-0" aria-hidden />
              ) : recipient.contactId ? (
                <User className="size-3.5 shrink-0 opacity-60" aria-hidden />
              ) : (
                <AtSign className="size-3.5 shrink-0 opacity-60" aria-hidden />
              )}
              <span className="truncate">{label}</span>
              {recipient.suppressed ? (
                <span className="sr-only">({t(`reason_${recipient.suppressed}`)})</span>
              ) : null}
              <button
                type="button"
                className="hover:bg-background/60 focus-visible:ring-ring/50 -mr-1 rounded p-0.5 outline-none focus-visible:ring-2"
                aria-label={t("removeRecipient", { name: label })}
                onClick={() => props.onChange(props.value.filter((item) => item.key !== recipient.key))}
              >
                <X className="size-3.5" />
              </button>
            </span>
          );
        })}
        <input
          id={props.id}
          role="combobox"
          aria-expanded={open}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={open ? `${listId}-${activeIndex}` : undefined}
          aria-invalid={props.invalid || error || undefined}
          aria-describedby={describedBy || undefined}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setRefused(false);
            setDismissed(false);
            setActive(0);
          }}
          onFocus={() => setFocused(true)}
          onBlur={() => {
            setFocused(false);
            if (typed && isEmailAddress(typed) && !taken.has(typed)) addAddress(typed);
          }}
          onKeyDown={onKeyDown}
          placeholder={props.value.length === 0 ? t("recipientPlaceholder") : undefined}
          autoFocus={props.autoFocus}
          autoComplete="off"
          spellCheck={false}
          className="placeholder:text-muted-foreground h-7 min-w-40 flex-1 bg-transparent text-base outline-none md:text-sm"
        />
      </div>
      {error ? (
        <p id={`${props.id}-invalid`} className="text-destructive mt-1 text-sm">
          {t("invalidAddress")}
        </p>
      ) : null}
      {searching && !dismissed && !open ? (
        <div role="status" aria-label={tc("loading")} className={cn(POPOVER, "flex justify-center py-3")}>
          <Spinner />
        </div>
      ) : null}
      <ul
        id={listId}
        role="listbox"
        aria-label={t("recipientPlaceholder")}
        className={cn(POPOVER, !open && "hidden")}
      >
        {open
          ? options.map((option, index) => (
              <li
                key={option.kind === "address" ? `address:${option.email}` : option.item.contactId}
                id={`${listId}-${index}`}
                role="option"
                aria-selected={index === activeIndex}
                onMouseDown={(event) => event.preventDefault()}
                onMouseEnter={() => setActive(index)}
                onClick={() => choose(option)}
                className={cn(
                  "flex cursor-default items-center gap-2 rounded-sm px-2 py-1.5 text-sm select-none [&_svg]:size-4 [&_svg]:shrink-0",
                  index === activeIndex && "bg-accent text-accent-foreground",
                )}
              >
                {option.kind === "address" ? (
                  <>
                    <AtSign className="text-muted-foreground" aria-hidden />
                    {t("useAddress", { email: option.email })}
                  </>
                ) : (
                  <>
                    {option.item.suppressed ? (
                      <TriangleAlert className="text-amber-600" aria-hidden />
                    ) : (
                      <User className="text-muted-foreground" aria-hidden />
                    )}
                    <span className="flex min-w-0 flex-col">
                      <span className="truncate">{option.item.name}</span>
                      <span className="text-muted-foreground truncate text-xs">
                        {option.item.email}
                        {option.item.suppressed ? ` · ${t(`reason_${option.item.suppressed}`)}` : ""}
                      </span>
                    </span>
                  </>
                )}
              </li>
            ))
          : null}
      </ul>
    </div>
  );
}
