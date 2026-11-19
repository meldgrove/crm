import { useId, useState, type KeyboardEvent } from "react";
import { Input } from "@meldgrove/ui/input";
import { useT } from "@/i18n";
import { cn } from "@meldgrove/ui/utils";
import { Chips } from "./pickers";
import { useDebounced, useTagSuggestions } from "./hooks";
import { recordMessages } from "./messages";

export type TagInputProps = {
  value: string[];
  onChange: (tags: string[]) => void;
  id?: string;
  placeholder?: string;
  disabled?: boolean;
  autoFocus?: boolean;
  "aria-label"?: string;
  "aria-describedby"?: string;
  /** Called on Escape with an empty input (inline editors discard). */
  onEscape?: () => void;
  className?: string;
};

function normalizeTag(tag: string): string {
  return tag.trim().replace(/\s+/g, " ").slice(0, 100);
}

/**
 * Tags as chips with an input that suggests existing tags (`GET /tags`).
 * Enter or comma adds the typed tag, Backspace on an empty input removes the last.
 * The suggestions close after a tag is added and on Escape, so they don't
 * cover the buttons below; typing, an arrow key or focusing again reopens them.
 */
export function TagInput(props: TagInputProps) {
  const t = useT(recordMessages);
  const listId = useId();
  const [text, setText] = useState("");
  const [focused, setFocused] = useState(false);
  const [active, setActive] = useState(-1);
  const [dismissed, setDismissed] = useState(false);
  const debounced = useDebounced(text.trim(), 200);
  const suggestions = useTagSuggestions(debounced, focused && !props.disabled);
  const lowerValue = props.value.map((tag) => tag.toLowerCase());
  const options = (suggestions.data ?? [])
    .filter((tag) => !lowerValue.includes(tag.toLowerCase()))
    .slice(0, 8);
  const typed = normalizeTag(text);
  const showCreate = typed && !options.some((tag) => tag.toLowerCase() === typed.toLowerCase());
  const entries = [...options, ...(showCreate ? [typed] : [])];
  const open = focused && !dismissed && entries.length > 0 && (text.length > 0 || options.length > 0);

  const add = (tag: string) => {
    const clean = normalizeTag(tag);
    setText("");
    setActive(-1);
    setDismissed(true);
    if (!clean || lowerValue.includes(clean.toLowerCase())) return;
    props.onChange([...props.value, clean]);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown" && entries.length) {
      event.preventDefault();
      setDismissed(false);
      setActive((index) => (index + 1) % entries.length);
    } else if (event.key === "ArrowUp" && entries.length) {
      event.preventDefault();
      setDismissed(false);
      setActive((index) => (index <= 0 ? entries.length - 1 : index - 1));
    } else if (event.key === "Enter" || event.key === ",") {
      if (event.key === "Enter" && !text.trim()) return;
      event.preventDefault();
      add(active >= 0 && entries[active] ? entries[active] : text);
    } else if (event.key === "Backspace" && !text && props.value.length) {
      props.onChange(props.value.slice(0, -1));
    } else if (event.key === "Escape") {
      if (text) {
        event.stopPropagation();
        setText("");
      } else if (open) {
        event.stopPropagation();
        setDismissed(true);
        setActive(-1);
      } else {
        props.onEscape?.();
      }
    }
  };

  return (
    <div className={cn("relative flex flex-col gap-1.5", props.className)}>
      <Chips
        disabled={props.disabled}
        items={props.value.map((tag) => ({ id: tag, label: tag, text: tag }))}
        onRemove={(tag) => props.onChange(props.value.filter((item) => item !== tag))}
      />
      <Input
        id={props.id}
        value={text}
        disabled={props.disabled}
        autoFocus={props.autoFocus}
        placeholder={props.placeholder ?? t("tagPlaceholder")}
        aria-label={props["aria-label"]}
        aria-describedby={props["aria-describedby"]}
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls={listId}
        aria-activedescendant={active >= 0 ? `${listId}-${active}` : undefined}
        onChange={(event) => {
          setText(event.target.value);
          setActive(-1);
          setDismissed(false);
        }}
        onFocus={() => {
          setFocused(true);
          setDismissed(false);
        }}
        onBlur={() => {
          setFocused(false);
          if (text.trim()) add(text);
        }}
        onKeyDown={onKeyDown}
      />
      {open ? (
        <ul
          id={listId}
          role="listbox"
          className="bg-popover text-popover-foreground absolute top-full z-50 mt-1 max-h-56 w-full overflow-auto rounded-md border p-1 shadow-md"
        >
          {entries.map((entry, index) => (
            <li
              key={`${entry}-${index}`}
              id={`${listId}-${index}`}
              role="option"
              aria-selected={index === active}
              className={cn(
                "cursor-default rounded-sm px-2 py-1.5 text-sm",
                index === active ? "bg-accent text-accent-foreground" : "hover:bg-accent/60",
              )}
              onMouseDown={(event) => {
                event.preventDefault();
                add(entry);
              }}
            >
              {showCreate && index === entries.length - 1 ? t("addTag", { tag: entry }) : entry}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
