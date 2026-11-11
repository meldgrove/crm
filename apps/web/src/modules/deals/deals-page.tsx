import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { createRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { Columns3, List, Plus, Search, Workflow } from "lucide-react";
import { ruleCount } from "@crm/shared/filters";
import type { Pipeline } from "@crm/shared/api/deals";
import { Button } from "@/components/ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Page, PageHeader } from "@/components/layout/page";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { FilterPopover } from "@/components/records/filter-builder";
import { useDebounced, useFieldCatalog } from "@/components/records/hooks";
import { RecordListPage } from "@/components/records/record-list-page";
import { useHasRole, useMe } from "@/hooks/use-me";
import { useT } from "@/i18n";
import { EMPTY_FILTER, parseListSearch, type ListSearch } from "@/lib/records";
import { appRoute } from "@/routes/app";
import { pipelinesQuery } from "./api";
import { DealBoardView } from "./deal-board";
import { dealMessages } from "./messages";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** `/deals` search params: the list's, plus the mode (board unless `list`) and the pipeline. */
export type DealsSearch = ListSearch & { mode?: "list"; pipelineId?: string };

export function parseDealsSearch(raw: Record<string, unknown>): DealsSearch {
  const search: DealsSearch = parseListSearch(raw);
  if (raw.mode === "list") search.mode = "list";
  if (typeof raw.pipelineId === "string" && UUID.test(raw.pipelineId)) search.pipelineId = raw.pipelineId;
  return search;
}

const storageKey = (userId: string) => `crm.deals.pipeline.${userId}`;

/** The pipeline a person last looked at, remembered in this browser. */
function useRememberedPipeline(userId: string): [string | null, (id: string) => void] {
  const [value, setValue] = useState<string | null>(() => {
    try {
      return window.localStorage.getItem(storageKey(userId));
    } catch {
      return null;
    }
  });
  const remember = useCallback(
    (id: string) => {
      setValue(id);
      try {
        window.localStorage.setItem(storageKey(userId), id);
      } catch {
        // Storage may be unavailable (private mode); the URL still holds the choice.
      }
    },
    [userId],
  );
  return [value, remember];
}

/** Chooses the pipeline: active pipelines first, inactive ones in their own group. */
export function PipelineSelect({
  pipelines,
  value,
  onChange,
  id,
}: {
  pipelines: Pipeline[];
  value: string;
  onChange: (id: string) => void;
  id?: string;
}) {
  const t = useT(dealMessages);
  const active = pipelines.filter((pipeline) => pipeline.isActive);
  const inactive = pipelines.filter((pipeline) => !pipeline.isActive);
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger id={id} size="sm" className="w-full min-w-40 sm:w-56" aria-label={t("pipeline")}>
        <Workflow className="text-muted-foreground" aria-hidden />
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {active.map((pipeline) => (
          <SelectItem key={pipeline.id} value={pipeline.id}>
            {pipeline.name}
          </SelectItem>
        ))}
        {inactive.length ? (
          <SelectGroup>
            <SelectLabel>{t("inactive")}</SelectLabel>
            {inactive.map((pipeline) => (
              <SelectItem key={pipeline.id} value={pipeline.id}>
                {pipeline.name}
              </SelectItem>
            ))}
          </SelectGroup>
        ) : null}
      </SelectContent>
    </Select>
  );
}

function ModeToggle({
  mode,
  onChange,
}: {
  mode: "board" | "list";
  onChange: (mode: "board" | "list") => void;
}) {
  const t = useT(dealMessages);
  return (
    <ToggleGroup
      type="single"
      variant="outline"
      size="sm"
      value={mode}
      aria-label={t("viewMode")}
      onValueChange={(next) => (next === "board" || next === "list") && onChange(next)}
    >
      <ToggleGroupItem value="board">
        <Columns3 aria-hidden />
        {t("board")}
      </ToggleGroupItem>
      <ToggleGroupItem value="list">
        <List aria-hidden />
        {t("list")}
      </ToggleGroupItem>
    </ToggleGroup>
  );
}

/** Search box and filters of the board; both live in the URL like the list's. */
function BoardToolbar({
  search,
  onChange,
}: {
  search: DealsSearch;
  onChange: (patch: Partial<DealsSearch>) => void;
}) {
  const t = useT(dealMessages);
  const catalog = useFieldCatalog("deal");
  const [text, setText] = useState(search.q ?? "");
  const pushed = useRef(search.q ?? "");
  useEffect(() => {
    if ((search.q ?? "") !== pushed.current) {
      pushed.current = search.q ?? "";
      setText(search.q ?? "");
    }
  }, [search.q]);
  const debounced = useDebounced(text.trim(), 300);
  const change = useRef(onChange);
  change.current = onChange;
  useEffect(() => {
    if (debounced === pushed.current) return;
    pushed.current = debounced;
    change.current({ q: debounced || undefined });
  }, [debounced]);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <InputGroup className="w-full sm:w-72">
        <InputGroupAddon>
          <Search />
        </InputGroupAddon>
        <InputGroupInput
          type="search"
          value={text}
          aria-label={t("searchDeals")}
          placeholder={t("searchPlaceholder")}
          onChange={(event) => setText(event.target.value)}
        />
      </InputGroup>
      <FilterPopover
        fields={catalog.data?.fields ?? []}
        value={search.filter ?? EMPTY_FILTER}
        onApply={(filter) => onChange({ filter: ruleCount(filter) ? filter : undefined })}
      />
    </div>
  );
}

function DealsPage() {
  const t = useT(dealMessages);
  const search = dealsRoute.useSearch();
  const navigate = dealsRoute.useNavigate();
  const me = useMe();
  const isMember = useHasRole("member");
  const isAdmin = useHasRole("admin");
  const selectId = useId();
  const pipelines = useQuery(pipelinesQuery);
  const [remembered, remember] = useRememberedPipeline(me.user.id);
  const list = useMemo(() => pipelines.data ?? [], [pipelines.data]);
  const pipeline =
    list.find((candidate) => candidate.id === search.pipelineId) ??
    list.find((candidate) => candidate.id === remembered) ??
    list.find((candidate) => candidate.isActive) ??
    list[0];
  const mode = search.mode === "list" ? "list" : "board";
  const { mode: _mode, pipelineId: _pipelineId, ...listSearch } = search;

  const onListChange = useCallback(
    (next: ListSearch, options?: { replace?: boolean }) =>
      void navigate({
        search: { ...next, mode: "list", ...(pipeline ? { pipelineId: pipeline.id } : {}) },
        replace: options?.replace,
      }),
    [navigate, pipeline],
  );

  if (pipelines.isPending) {
    return (
      <Page>
        <LoadingState />
      </Page>
    );
  }
  if (pipelines.isError) {
    return (
      <Page>
        <ErrorState error={pipelines.error} onRetry={() => void pipelines.refetch()} />
      </Page>
    );
  }
  if (!pipeline) {
    return (
      <Page>
        <PageHeader title={t("title")} />
        <EmptyState
          title={t("noPipelines")}
          description={t("noPipelinesText")}
          icon={<Workflow />}
          action={
            isAdmin ? (
              <Button asChild>
                <Link to="/admin/pipelines">{t("setUpPipelines")}</Link>
              </Button>
            ) : null
          }
        />
      </Page>
    );
  }

  const setPipeline = (id: string) => {
    remember(id);
    void navigate({
      search: {
        ...(mode === "list" ? { mode: "list" as const } : {}),
        pipelineId: id,
        ...(search.q ? { q: search.q } : {}),
        ...(search.filter ? { filter: search.filter } : {}),
      },
    });
  };
  const setMode = (next: "board" | "list") =>
    void navigate({
      search: {
        ...listSearch,
        pipelineId: pipeline.id,
        ...(next === "list" ? { mode: "list" as const } : {}),
      },
    });

  const newButton: ReactNode =
    isMember && pipeline.isActive ? (
      <Button asChild size="sm">
        <Link to="/deals/new" search={{ pipelineId: pipeline.id }}>
          <Plus />
          {t("newDeal")}
        </Link>
      </Button>
    ) : null;
  const controls = (
    <>
      <PipelineSelect id={selectId} pipelines={list} value={pipeline.id} onChange={setPipeline} />
      <ModeToggle mode={mode} onChange={setMode} />
      {newButton}
    </>
  );

  if (mode === "list") {
    return (
      <RecordListPage
        entityType="deal"
        title={t("title")}
        search={listSearch}
        onSearchChange={onListChange}
        actions={controls}
        emptyAction={newButton}
        scope={{ pipelineId: pipeline.id }}
      />
    );
  }

  const filter = search.filter && ruleCount(search.filter) ? JSON.stringify(search.filter) : "";
  return (
    <Page wide>
      <PageHeader title={t("title")} actions={controls} />
      <BoardToolbar
        search={search}
        onChange={(patch) =>
          void navigate({ search: { ...search, ...patch, pipelineId: pipeline.id }, replace: "q" in patch })
        }
      />
      <DealBoardView pipeline={pipeline} q={search.q ?? ""} filter={filter} />
    </Page>
  );
}

export const dealsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/deals",
  validateSearch: parseDealsSearch,
  component: DealsPage,
});
