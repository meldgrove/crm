import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight, Search } from "lucide-react";
import type { FieldDescriptor, RecordRow } from "@crm/shared/api/records";
import type { RecordType } from "@crm/shared/entities";
import { Alert, AlertDescription } from "@meldgrove/ui/alert";
import { Button } from "@meldgrove/ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@meldgrove/ui/input-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@meldgrove/ui/select";
import { Page, PageHeader } from "@meldgrove/ui/page";
import { EmptyState, ErrorState, LoadingState } from "@meldgrove/ui/states";
import { useFormatter, useHasRole } from "@/hooks/use-me";
import { useT } from "@/i18n";
import {
  ALL_RECORDS_VIEW,
  EMPTY_FILTER,
  PAGE_SIZES,
  formatColumns,
  hasExplicitListParams,
  listQueryParams,
  nextSearch,
  overridesView,
  resolveListState,
  recordUnavailable,
  ruleCount,
  type ColumnSetting,
  type ListSearch,
} from "@/lib/records";
import { BulkActionBar } from "./bulk-actions";
import { ColumnSettings } from "./column-settings";
import { DataTable } from "./data-table";
import { ExportMenu } from "./export-menu";
import { FilterPopover } from "./filter-builder";
import { useDebounced, useFieldCatalog, usePatchField, useRecordList, useSavedViews } from "./hooks";
import { RecordPreviewSheet } from "./record-preview-sheet";
import { SavedViewsMenu } from "./saved-views-menu";
import { recordMessages } from "./messages";

export function ListPagination({
  page,
  pageSize,
  total,
  onPage,
  onPageSize,
}: {
  page: number;
  pageSize: number;
  total: number;
  onPage: (page: number) => void;
  onPageSize: (pageSize: number) => void;
}) {
  const t = useT(recordMessages);
  const format = useFormatter();
  const labelId = useId();
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const from = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const to = Math.min(total, page * pageSize);
  return (
    <nav aria-label={t("pagination")} className="flex flex-wrap items-center justify-between gap-2 text-sm">
      <div className="flex items-center gap-2">
        <span className="text-muted-foreground" id={labelId}>
          {t("rowsPerPage")}
        </span>
        <Select value={String(pageSize)} onValueChange={(value) => onPageSize(Number(value))}>
          <SelectTrigger size="sm" className="w-20" aria-labelledby={labelId}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {PAGE_SIZES.map((size) => (
              <SelectItem key={size} value={String(size)}>
                {size}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="flex items-center gap-2">
        <span className="text-muted-foreground" aria-live="polite">
          {t("range", { from: format.number(from), to: format.number(to), total: format.number(total) })}
        </span>
        <Button
          type="button"
          variant="outline"
          size="icon-sm"
          aria-label={t("previousPage")}
          disabled={page <= 1}
          onClick={() => onPage(page - 1)}
        >
          <ChevronLeft />
        </Button>
        <Button
          type="button"
          variant="outline"
          size="icon-sm"
          aria-label={t("nextPage")}
          disabled={page >= pages}
          onClick={() => onPage(page + 1)}
        >
          <ChevronRight />
        </Button>
      </div>
    </nav>
  );
}

export type RecordListPageProps = {
  entityType: RecordType;
  title: string;
  description?: ReactNode;
  /** The route's validated search params (`parseListSearch`). */
  search: ListSearch;
  /** Navigates to new search params (the route's `navigate({ search, replace })`). */
  onSearchChange: (search: ListSearch, options?: { replace?: boolean }) => void;
  /** Header actions, e.g. a "New contact" button. */
  actions?: ReactNode;
  /** Shown in the empty state of a list without records. */
  emptyAction?: ReactNode;
  /** Detail page of a record (default `/{path}/{id}`). */
  detailHref?: (id: string) => string;
  /** More buttons in the bulk action bar for the selected ids. */
  bulkActions?: (selected: string[]) => ReactNode;
  /** More content in the preview sheet. */
  previewExtra?: (id: string) => ReactNode;
  /** Extra query parameters of the list and its export, e.g. `{ pipelineId }`. */
  scope?: Record<string, string>;
};

/**
 * A complete record list page: search, filters, saved views (with the
 * personal default), columns, export, the table with inline editing and
 * selection, bulk actions, pagination and the preview sheet. All list state
 * lives in the URL.
 */
export function RecordListPage(props: RecordListPageProps) {
  const { entityType, search, onSearchChange } = props;
  const t = useT(recordMessages);
  const isMember = useHasRole("member");
  const catalog = useFieldCatalog(entityType);
  const views = useSavedViews(entityType);
  const fields = useMemo(() => catalog.data?.fields ?? [], [catalog.data]);
  const explicit = hasExplicitListParams(search);
  const wantsView = search.view !== undefined && search.view !== ALL_RECORDS_VIEW;
  const view = wantsView ? views.data?.find((candidate) => candidate.id === search.view) : undefined;
  const viewMissing = wantsView && views.isSuccess && !view;
  const defaultView = !explicit ? views.data?.find((candidate) => candidate.isDefault) : undefined;
  const waiting = (!explicit || wantsView) && views.isPending;

  // The personal default view applies when the URL does not say what to show.
  const navigate = useRef(onSearchChange);
  navigate.current = onSearchChange;
  useEffect(() => {
    if (defaultView) navigate.current({ view: defaultView.id, preview: search.preview }, { replace: true });
  }, [defaultView, search.preview]);

  const state = resolveListState(search, fields, view);
  const query = { ...listQueryParams(state), ...props.scope };
  const list = useRecordList(entityType, query, catalog.isSuccess && !waiting && !defaultView);
  const patch = usePatchField(entityType);
  const rows = useMemo(() => list.data?.items ?? [], [list.data]);

  // Selection is per page: it resets when the page or what the list shows changes.
  const [selected, setSelected] = useState<string[]>([]);
  const selectionKey = JSON.stringify([
    query.page,
    query.pageSize,
    query.q,
    query.filter,
    query.sort,
    query.direction,
    props.scope,
  ]);
  useEffect(() => setSelected([]), [selectionKey]);
  const visibleSelected = selected.filter((id) => rows.some((row) => row.id === id));

  // The search box follows the URL and writes to it after a pause.
  const [text, setText] = useState(state.q);
  const pushed = useRef(state.q);
  useEffect(() => {
    if (state.q !== pushed.current) {
      pushed.current = state.q;
      setText(state.q);
    }
  }, [state.q]);
  const debounced = useDebounced(text.trim(), 300);
  useEffect(() => {
    if (debounced === pushed.current) return;
    pushed.current = debounced;
    onSearchChange(nextSearch(search, { q: debounced || undefined }), { replace: true });
    // Only react to typing; `search` is read at that moment.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debounced]);

  const update = (
    patchSearch: Partial<ListSearch>,
    options: { keepPage?: boolean; replace?: boolean } = {},
  ) => onSearchChange(nextSearch(search, patchSearch, options), { replace: options.replace });
  const setColumns = (columns: ColumnSetting[] | undefined) =>
    update({ columns: columns ? formatColumns(columns) : undefined }, { keepPage: true, replace: true });
  const onSaveCell = async (row: RecordRow, field: FieldDescriptor, value: unknown) => {
    await patch(row, field, value);
  };

  const filtered = !!state.q || ruleCount(state.filter) > 0;
  const total = list.data?.total ?? 0;
  const entities = t(`entities_${entityType}`);

  let body: ReactNode;
  if (catalog.isError) body = <ErrorState error={catalog.error} onRetry={() => void catalog.refetch()} />;
  else if (list.isError && (!list.data || recordUnavailable(list.error)))
    body = <ErrorState error={list.error} onRetry={() => void list.refetch()} />;
  else if (!list.data) body = <LoadingState />;
  else if (rows.length === 0 && total === 0)
    body = filtered ? (
      <EmptyState
        title={t("noMatches")}
        description={t("noMatchesText")}
        action={
          <Button variant="outline" onClick={() => onSearchChange({ view: ALL_RECORDS_VIEW })}>
            {t("resetList")}
          </Button>
        }
      />
    ) : (
      <EmptyState title={t("noRecords")} action={props.emptyAction} />
    );
  else
    body = (
      <>
        <DataTable
          entityType={entityType}
          fields={fields}
          columns={state.columns}
          rows={rows}
          label={t("listLabel", { entities })}
          sort={state.sort}
          direction={state.direction}
          onSort={(sort, direction) => update({ sort, direction })}
          selected={visibleSelected}
          onSelectedChange={setSelected}
          onColumnWidth={(key, width) =>
            setColumns(state.columns.map((column) => (column.key === key ? { key, width } : column)))
          }
          onPreview={(id) => onSearchChange({ ...search, preview: id })}
          detailHref={props.detailHref ? (row) => props.detailHref!(row.id) : undefined}
          canEdit={isMember}
          onSaveCell={onSaveCell}
          onReload={() => list.refetch({ throwOnError: true })}
          busy={list.isFetching && list.isPlaceholderData}
        />
        <ListPagination
          page={state.page}
          pageSize={state.pageSize}
          total={total}
          onPage={(page) => update({ page })}
          onPageSize={(pageSize) => update({ pageSize, page: undefined })}
        />
      </>
    );

  return (
    <Page wide>
      <PageHeader title={props.title} description={props.description} actions={props.actions} />
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <InputGroup className="w-full sm:w-72">
            <InputGroupAddon>
              <Search />
            </InputGroupAddon>
            <InputGroupInput
              type="search"
              value={text}
              aria-label={t("searchList")}
              placeholder={t("searchFor", { entities })}
              onChange={(event) => setText(event.target.value)}
            />
          </InputGroup>
          <FilterPopover
            fields={fields}
            value={state.filter}
            onApply={(filter) => {
              if (ruleCount(filter) > 0) update({ filter });
              else if (view) update({ filter: EMPTY_FILTER });
              else update({ filter: undefined, view: ALL_RECORDS_VIEW });
            }}
          />
          <SavedViewsMenu
            entityType={entityType}
            views={views.data ?? []}
            current={view}
            modified={!!view && overridesView(search)}
            state={state}
            onSelect={(id) =>
              onSearchChange(id === ALL_RECORDS_VIEW ? { view: ALL_RECORDS_VIEW } : { view: id })
            }
          />
          <ColumnSettings fields={fields} columns={state.columns} onChange={setColumns} />
          {isMember ? (
            <ExportMenu
              entityType={entityType}
              state={state}
              selected={visibleSelected}
              total={list.data?.total}
              scope={props.scope}
            />
          ) : null}
        </div>
        {viewMissing ? (
          <Alert>
            <AlertDescription>{t("viewUnavailable")}</AlertDescription>
          </Alert>
        ) : null}
        <BulkActionBar
          entityType={entityType}
          selected={visibleSelected}
          onClear={() => setSelected([])}
          canEdit={isMember}
          tagActions={fields.some((field) => field.kind === "tags")}
          extraActions={props.bulkActions?.(visibleSelected)}
        />
        {body}
      </div>
      <RecordPreviewSheet
        entityType={entityType}
        id={search.preview}
        catalog={catalog.data}
        onClose={() => onSearchChange(nextSearch(search, { preview: undefined }, { keepPage: true }))}
        detailHref={props.detailHref}
      >
        {props.previewExtra}
      </RecordPreviewSheet>
    </Page>
  );
}
