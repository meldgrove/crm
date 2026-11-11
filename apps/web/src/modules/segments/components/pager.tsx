import { useEffect, useState } from "react";
import { Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { useDebounced } from "@/components/records/hooks";
import { useT } from "@/i18n";
import { common } from "@/i18n/common";

/** Back/next for a paged list (segments, members, mailings, recipients). */
export function Pager(props: {
  page: number;
  pageSize: number;
  total: number;
  onPage: (page: number) => void;
}) {
  const tc = useT(common);
  const pages = Math.max(1, Math.ceil(props.total / props.pageSize));
  if (pages <= 1) return null;
  return (
    <nav
      className="flex items-center justify-between gap-2"
      aria-label={tc("page", { page: props.page, pages })}
    >
      <Button
        variant="outline"
        size="sm"
        disabled={props.page <= 1}
        onClick={() => props.onPage(props.page - 1)}
      >
        {tc("back")}
      </Button>
      <span className="text-muted-foreground text-sm">{tc("page", { page: props.page, pages })}</span>
      <Button
        variant="outline"
        size="sm"
        disabled={props.page >= pages}
        onClick={() => props.onPage(props.page + 1)}
      >
        {tc("next")}
      </Button>
    </nav>
  );
}

/** A search box that reports its text after a pause (and follows outside changes). */
export function SearchBox(props: {
  value: string;
  onSearch: (value: string) => void;
  placeholder: string;
  className?: string;
}) {
  const tc = useT(common);
  const [text, setText] = useState(props.value);
  const debounced = useDebounced(text.trim(), 300);
  const { onSearch, value } = props;
  useEffect(() => {
    if (debounced !== value) onSearch(debounced);
    // Only react to typing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debounced]);
  return (
    <InputGroup className={props.className ?? "sm:max-w-sm"}>
      <InputGroupAddon>
        <Search />
      </InputGroupAddon>
      <InputGroupInput
        type="search"
        aria-label={tc("search")}
        placeholder={props.placeholder}
        value={text}
        onChange={(event) => setText(event.target.value)}
      />
    </InputGroup>
  );
}
