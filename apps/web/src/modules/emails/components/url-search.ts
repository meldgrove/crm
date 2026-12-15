import { useEffect, useState } from "react";
import { useDebounced } from "./recipient-input";

/**
 * The text of a search box whose term lives in the URL (`value`). Typing
 * reports the term after a pause; an outside change of the URL (a link,
 * Back) replaces the text instead of being undone by it.
 */
export function useUrlSearchText(value: string | undefined, onSearch: (term: string | undefined) => void) {
  const [text, setText] = useState(value ?? "");
  const debounced = useDebounced(text, 300);
  const [seen, setSeen] = useState(value);
  if (value !== seen) {
    setSeen(value);
    // Not the term typing just sent: someone else changed the URL.
    if (value !== (debounced || undefined)) setText(value ?? "");
  }
  useEffect(() => {
    if ((debounced || undefined) !== value) onSearch(debounced || undefined);
    // Only typing searches; outside changes of the URL are followed above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debounced]);
  return [text, setText] as const;
}
