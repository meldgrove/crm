import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { Command as CommandPrimitive } from "cmdk";
import { Search } from "lucide-react";
import { SEARCH_TYPES, type SearchResult } from "@crm/shared/api/search";
import { roleAtLeast } from "@crm/shared/roles";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Kbd } from "@/components/ui/kbd";
import { Spinner } from "@/components/ui/spinner";
import { RECORD_ICONS } from "@/components/records/pickers";
import { useDebounced, useSearchResults } from "@/components/records/hooks";
import { recordMessages } from "@/components/records/messages";
import { NAVIGATION, navMessages } from "@/app/navigation";
import { useMe } from "@/hooks/use-me";
import { useT } from "@/i18n";
import { recordPath } from "@/lib/records";
import { searchMessages } from "./messages";

function isMac(): boolean {
  return (
    typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)
  );
}

/** Groups results by type in the order of SEARCH_TYPES. */
export function groupResults(results: SearchResult[]) {
  return SEARCH_TYPES.map((type) => ({
    type,
    items: results.filter((result) => result.type === type),
  })).filter((group) => group.items.length > 0);
}

/**
 * Global search (⌘K / Ctrl+K): records the person can open, grouped by
 * type, and the pages of the navigation.
 */
export function CommandMenu() {
  const t = useT(searchMessages);
  const tn = useT(navMessages);
  const tr = useT(recordMessages);
  const me = useMe();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const term = useDebounced(query.trim(), 250);
  const results = useSearchResults(term, undefined, 30, open);
  const mac = useMemo(isMac, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setOpen((current) => !current);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const lower = query.trim().toLowerCase();
  const pages = NAVIGATION.filter((group) => !group.minRole || roleAtLeast(me.user.role, group.minRole))
    .flatMap((group) =>
      group.items.filter((item) => !item.minRole || roleAtLeast(me.user.role, item.minRole)),
    )
    .map((item) => ({ ...item, label: tn(item.key) }))
    .filter((item) => !lower || item.label.toLowerCase().includes(lower));
  const searching = term.length >= 2;
  const groups = searching ? groupResults(results.data ?? []) : [];
  const loading = searching && results.isFetching;

  const go = (to: string) => {
    setOpen(false);
    setQuery("");
    void navigate({ to });
  };

  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="text-muted-foreground w-full max-w-sm justify-start gap-2"
        aria-keyshortcuts="Meta+K Control+K"
        onClick={() => setOpen(true)}
      >
        <Search className="size-4" />
        <span className="flex-1 truncate text-left">{t("search")}</span>
        <Kbd className="hidden sm:inline-flex">{mac ? "⌘K" : "Ctrl K"}</Kbd>
      </Button>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) setQuery("");
        }}
      >
        <DialogContent
          className="top-4 translate-y-0 overflow-hidden p-0 sm:top-[15vh]"
          showCloseButton={false}
        >
          <DialogHeader className="sr-only">
            <DialogTitle>{t("title")}</DialogTitle>
            <DialogDescription>{t("description")}</DialogDescription>
          </DialogHeader>
          <CommandPrimitive
            shouldFilter={false}
            loop
            label={t("title")}
            className="bg-popover text-popover-foreground flex h-full w-full flex-col overflow-hidden rounded-md **:data-[slot=command-input-wrapper]:h-12 [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-muted-foreground"
          >
            <CommandInput value={query} onValueChange={setQuery} placeholder={t("placeholder")} />
            <CommandList className="max-h-[min(60vh,28rem)]" label={t("results")}>
              {!searching && pages.length === 0 ? <CommandEmpty>{t("typeMore")}</CommandEmpty> : null}
              {searching && !loading && groups.length === 0 && pages.length === 0 ? (
                <CommandEmpty>{t("nothingFound", { query: term })}</CommandEmpty>
              ) : null}
              {loading && groups.length === 0 ? (
                <div
                  className="text-muted-foreground flex items-center gap-2 px-4 py-3 text-sm"
                  role="status"
                >
                  <Spinner />
                  {t("searching")}
                </div>
              ) : null}
              {groups.map((group) => {
                const Icon = RECORD_ICONS[group.type];
                return (
                  <CommandGroup key={group.type} heading={tr(`entities_${group.type}`)}>
                    {group.items.map((result) => (
                      <CommandItem
                        key={`${result.type}:${result.id}`}
                        value={`${result.type}:${result.id}`}
                        onSelect={() => go(recordPath(result.type, result.id))}
                      >
                        <Icon />
                        <span className="flex min-w-0 flex-1 flex-col">
                          <span className="truncate">{result.title}</span>
                          {result.subtitle ? (
                            <span className="text-muted-foreground truncate text-xs">{result.subtitle}</span>
                          ) : null}
                        </span>
                        <Badge variant="outline" className="ml-auto shrink-0">
                          {tr(`entity_${result.type}`)}
                        </Badge>
                      </CommandItem>
                    ))}
                  </CommandGroup>
                );
              })}
              {pages.length ? (
                <CommandGroup heading={t("pages")}>
                  {pages.map((page) => (
                    <CommandItem key={page.key} value={`page:${page.key}`} onSelect={() => go(page.to)}>
                      <page.icon />
                      <span>{page.label}</span>
                    </CommandItem>
                  ))}
                </CommandGroup>
              ) : null}
              {!searching && query.trim().length > 0 ? (
                <p className="text-muted-foreground px-4 py-2 text-xs">{t("typeMore")}</p>
              ) : null}
            </CommandList>
          </CommandPrimitive>
        </DialogContent>
      </Dialog>
    </>
  );
}
