import { useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { Link } from "@tanstack/react-router";
import {
  flexRender,
  rowSelectionFeature,
  tableFeatures,
  useTable,
  type ColumnDef,
  type RowSelectionState,
  type Updater,
} from "@tanstack/react-table";
import { ArrowDown, ArrowUp, ArrowUpDown, Eye } from "lucide-react";
import type { FieldDescriptor, RecordRow } from "@crm/shared/api/records";
import type { RecordType } from "@crm/shared/entities";
import { levelAtLeast } from "@crm/shared/roles";
import { Button } from "@meldgrove/ui/button";
import { Checkbox } from "@meldgrove/ui/checkbox";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@meldgrove/ui/table";
import { useT } from "@/i18n";
import {
  INLINE_EDIT_KINDS,
  MAX_COLUMN_WIDTH,
  MIN_COLUMN_WIDTH,
  columnWidth,
  recordPath,
  type ColumnSetting,
} from "@/lib/records";
import { cn } from "@meldgrove/ui/utils";
import { InlineField } from "./inline-field";
import { recordMessages } from "./messages";

// The server sorts and paginates. The table selects only the rows on this page.
const features = tableFeatures({ rowSelectionFeature });
type RecordColumn = ColumnDef<typeof features, RecordRow>;

const SELECT_WIDTH = 40;

/** The new width after a resize key: Left/Right ±16 px (Shift ±40), Home/End min/max. */
export function resizeByKey(width: number, key: string, shift: boolean): number | null {
  const step = shift ? 40 : 16;
  let next: number;
  if (key === "ArrowLeft") next = width - step;
  else if (key === "ArrowRight") next = width + step;
  else if (key === "Home") next = MIN_COLUMN_WIDTH;
  else if (key === "End") next = MAX_COLUMN_WIDTH;
  else return null;
  return Math.min(MAX_COLUMN_WIDTH, Math.max(MIN_COLUMN_WIDTH, next));
}

function ResizeHandle({
  label,
  width,
  onPreview,
  onCommit,
}: {
  label: string;
  width: number;
  onPreview: (width: number | null) => void;
  onCommit: (width: number) => void;
}) {
  const t = useT(recordMessages);
  const drag = useRef<{ x: number; width: number; current: number } | null>(null);
  const clamp = (value: number) => Math.min(MAX_COLUMN_WIDTH, Math.max(MIN_COLUMN_WIDTH, Math.round(value)));
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={t("resizeColumn", { label })}
      aria-valuenow={width}
      aria-valuemin={MIN_COLUMN_WIDTH}
      aria-valuemax={MAX_COLUMN_WIDTH}
      tabIndex={0}
      className="hover:bg-primary/40 focus-visible:bg-primary absolute top-0 right-0 z-[1] h-full w-1.5 cursor-col-resize touch-none outline-none select-none"
      onPointerDown={(event: PointerEvent<HTMLDivElement>) => {
        event.preventDefault();
        event.currentTarget.setPointerCapture?.(event.pointerId);
        drag.current = { x: event.clientX, width, current: width };
      }}
      onPointerMove={(event) => {
        if (!drag.current) return;
        drag.current.current = clamp(drag.current.width + event.clientX - drag.current.x);
        onPreview(drag.current.current);
      }}
      onPointerUp={() => {
        if (!drag.current) return;
        const next = drag.current.current;
        drag.current = null;
        onPreview(null);
        if (next !== width) onCommit(next);
      }}
      onKeyDown={(event: KeyboardEvent<HTMLDivElement>) => {
        const next = resizeByKey(width, event.key, event.shiftKey);
        if (next === null) return;
        event.preventDefault();
        if (next !== width) onCommit(next);
      }}
    />
  );
}

export type DataTableProps = {
  entityType: RecordType;
  /** The record type's field catalog. */
  fields: FieldDescriptor[];
  /** Shown columns in order (primary first). */
  columns: ColumnSetting[];
  rows: RecordRow[];
  /** Accessible name of the table. */
  label: string;
  sort?: string;
  direction: "asc" | "desc";
  /** Next sort: asc → desc → none. */
  onSort: (sort: string | undefined, direction: "asc" | "desc" | undefined) => void;
  selected: string[];
  onSelectedChange: (ids: string[]) => void;
  onColumnWidth: (key: string, width: number) => void;
  /** Opens the preview sheet (eye button beside the name). */
  onPreview?: (id: string) => void;
  /** Detail page of a row (default `/{path}/{id}`). */
  detailHref?: (row: RecordRow) => string;
  /** The person's role may edit records (viewers may not). */
  canEdit: boolean;
  onSaveCell: (row: RecordRow, field: FieldDescriptor, value: unknown) => Promise<void>;
  onReload: () => Promise<unknown>;
  busy?: boolean;
};

/**
 * The record table: sortable headers, page selection, sticky checkbox and
 * name columns, resizable columns (drag or keyboard), inline cell editing.
 */
export function DataTable(props: DataTableProps) {
  const t = useT(recordMessages);
  const { fields, columns, rows } = props;
  const [previewWidths, setPreviewWidths] = useState<Record<string, number>>({});
  const byKey = useMemo(() => new Map(fields.map((field) => [field.key, field])), [fields]);
  const primaryKey = columns[0]?.key;
  const widthOf = (column: ColumnSetting) =>
    previewWidths[column.key] ?? columnWidth(column, byKey.get(column.key));
  const rowLabel = (row: RecordRow) => {
    const value = primaryKey ? row.values[primaryKey] : undefined;
    return typeof value === "string" && value.trim() ? value : t("untitled");
  };

  const rowSelection: RowSelectionState = Object.fromEntries(props.selected.map((id) => [id, true]));
  const onRowSelectionChange = (updater: Updater<RowSelectionState>) => {
    const next = typeof updater === "function" ? updater(rowSelection) : updater;
    props.onSelectedChange(Object.keys(next).filter((id) => next[id]));
  };

  const columnDefs: RecordColumn[] = [
    {
      id: "__select",
      header: ({ table }) => (
        <Checkbox
          aria-label={t("selectAll")}
          checked={
            table.getIsAllRowsSelected() ? true : table.getIsSomeRowsSelected() ? "indeterminate" : false
          }
          onCheckedChange={(checked) => table.toggleAllRowsSelected(checked === true)}
        />
      ),
      cell: ({ row }) => (
        <Checkbox
          aria-label={t("selectRow", { label: rowLabel(row.original) })}
          checked={row.getIsSelected()}
          onCheckedChange={(checked) => row.toggleSelected(checked === true)}
        />
      ),
    },
    ...columns.map((column): RecordColumn => ({
      id: column.key,
      header: () => {
        const field = byKey.get(column.key);
        const label = field?.label ?? column.key;
        const sorted = props.sort === column.key ? props.direction : undefined;
        const SortIcon = sorted === "asc" ? ArrowUp : sorted === "desc" ? ArrowDown : ArrowUpDown;
        return (
          <>
            {field?.sortable ? (
              <button
                type="button"
                className="hover:text-foreground focus-visible:ring-ring -ml-1 flex max-w-full items-center gap-1 rounded-sm px-1 outline-none focus-visible:ring-2"
                aria-label={t("sortBy", { label })}
                onClick={() =>
                  sorted === "asc"
                    ? props.onSort(column.key, "desc")
                    : sorted === "desc"
                      ? props.onSort(undefined, undefined)
                      : props.onSort(column.key, "asc")
                }
              >
                <span className="truncate">{label}</span>
                <SortIcon className={cn("size-3.5 shrink-0", !sorted && "opacity-40")} aria-hidden />
              </button>
            ) : (
              <span className="block truncate">{label}</span>
            )}
            <ResizeHandle
              label={label}
              width={widthOf(column)}
              onPreview={(width) =>
                setPreviewWidths((current) => {
                  const next = { ...current };
                  if (width === null) delete next[column.key];
                  else next[column.key] = width;
                  return next;
                })
              }
              onCommit={(width) => props.onColumnWidth(column.key, width)}
            />
          </>
        );
      },
    })),
  ];

  // A fresh component passed to flexRender on each render would remount the active editor.
  const renderRecordCell = (record: RecordRow, key: string) => {
    const field = byKey.get(key);
    const value = record.values[key];
    if (key === primaryKey) {
      const label = rowLabel(record);
      return (
        <div className="flex min-w-0 items-center gap-1">
          <Link
            to={props.detailHref?.(record) ?? recordPath(props.entityType, record.id)}
            className="min-w-0 flex-1 truncate font-medium underline-offset-4 hover:underline"
          >
            {label}
          </Link>
          {props.onPreview ? (
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              data-preview-trigger={record.id}
              aria-label={t("preview", { label })}
              onClick={() => props.onPreview?.(record.id)}
            >
              <Eye />
            </Button>
          ) : null}
        </div>
      );
    }
    if (!field) return null;
    const rowWritable = props.canEdit && levelAtLeast(record.access, "write");
    const kindEditable = INLINE_EDIT_KINDS.includes(field.kind);
    const editable = rowWritable && kindEditable && field.editable && field.writable;
    return (
      <InlineField
        field={field}
        value={value}
        values={record.values}
        editable={editable}
        locked={rowWritable && kindEditable && !editable}
        version={record.version}
        onSave={(next, version) => props.onSaveCell({ ...record, version }, field, next)}
        onReload={props.onReload}
      />
    );
  };

  const table = useTable({
    features,
    data: rows,
    columns: columnDefs,
    getRowId: (row) => row.id,
    enableRowSelection: true,
    state: { rowSelection },
    onRowSelectionChange,
  });

  const totalWidth = SELECT_WIDTH + columns.reduce((sum, column) => sum + widthOf(column), 0);
  const sticky =
    "sticky z-[2] bg-background group-hover:bg-[color-mix(in_oklab,var(--muted)_50%,var(--background))] group-data-[state=selected]:bg-muted";
  const stickyClass = (id: string) =>
    id === "__select" ? `${sticky} left-0` : id === primaryKey ? sticky : "";
  const stickyStyle = (id: string) => (id === primaryKey ? { left: SELECT_WIDTH } : undefined);

  return (
    <div
      className={cn("rounded-md border", props.busy && "opacity-70 transition-opacity")}
      aria-busy={props.busy}
    >
      <Table aria-label={props.label} className="table-fixed" style={{ width: totalWidth, minWidth: "100%" }}>
        <colgroup>
          <col style={{ width: SELECT_WIDTH }} />
          {columns.map((column) => (
            <col key={column.key} style={{ width: widthOf(column) }} />
          ))}
        </colgroup>
        <TableHeader>
          {table.getHeaderGroups().map((group) => (
            <TableRow key={group.id} className="hover:bg-transparent">
              {group.headers.map((header) => (
                <TableHead
                  key={header.id}
                  aria-sort={
                    props.sort === header.id
                      ? props.direction === "asc"
                        ? "ascending"
                        : "descending"
                      : undefined
                  }
                  className={cn("relative", stickyClass(header.id), header.id === primaryKey && "border-r")}
                  style={stickyStyle(header.id)}
                >
                  {flexRender(header.column.columnDef.header, header.getContext())}
                </TableHead>
              ))}
            </TableRow>
          ))}
        </TableHeader>
        <TableBody>
          {table.getRowModel().rows.map((row) => (
            <TableRow
              key={row.id}
              data-state={row.getIsSelected() ? "selected" : undefined}
              className="group"
            >
              {row.getAllCells().map((cell) => (
                <TableCell
                  key={cell.id}
                  className={cn(
                    "max-w-0 align-top",
                    stickyClass(cell.column.id),
                    cell.column.id !== "__select" && cell.column.id !== primaryKey && "whitespace-normal",
                    cell.column.id === primaryKey && "border-r",
                  )}
                  style={stickyStyle(cell.column.id)}
                >
                  {cell.column.id === "__select"
                    ? flexRender(cell.column.columnDef.cell, cell.getContext())
                    : renderRecordCell(row.original, cell.column.id)}
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
