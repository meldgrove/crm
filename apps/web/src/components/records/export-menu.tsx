import { useState } from "react";
import { Download } from "lucide-react";
import { toast } from "sonner";
import { RECORD_PATHS, type RecordType } from "@crm/shared/entities";
import { EXPORT_ROW_LIMIT } from "@crm/shared/api/records";
import { Button } from "@meldgrove/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@meldgrove/ui/dropdown-menu";
import { Spinner } from "@meldgrove/ui/spinner";
import { useFormatter } from "@/hooks/use-me";
import { useT } from "@/i18n";
import { api, errorMessage } from "@/lib/api";
import { ruleCount, type ListState } from "@/lib/records";
import { recordMessages } from "./messages";

export type ExportMenuProps = {
  entityType: RecordType;
  /** The list as shown: search, filters, sort and column order. */
  state: ListState;
  /** Selected ids (export only these). */
  selected: string[];
  /** Rows of the current view (all pages). */
  total: number | undefined;
  /** Extra fields of the export request, e.g. `{ pipelineId }`. */
  scope?: Record<string, string>;
};

/** Export CSV: the current view (all pages) or the selected rows. */
export function ExportMenu({ entityType, state, selected, total, scope }: ExportMenuProps) {
  const t = useT(recordMessages);
  const format = useFormatter();
  const [pending, setPending] = useState(false);
  const tooLarge = (total ?? 0) > EXPORT_ROW_LIMIT;
  const run = async (ids?: string[]) => {
    setPending(true);
    const toastId = toast.loading(t("exporting"));
    try {
      const path = RECORD_PATHS[entityType];
      const body = {
        ...(state.q ? { q: state.q } : {}),
        ...(ruleCount(state.filter) ? { filter: JSON.stringify(state.filter) } : {}),
        ...(state.sort ? { sort: state.sort, direction: state.direction } : {}),
        columns: state.columns.map((column) => column.key),
        ...(ids ? { ids } : {}),
        ...scope,
      };
      await api.download(`/${path}/export`, body, `${path}.csv`);
      toast.success(t("exportDone"), { id: toastId });
    } catch (error) {
      toast.error(errorMessage(error), { id: toastId });
    } finally {
      setPending(false);
    }
  };
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="outline" size="sm" disabled={pending}>
          {pending ? <Spinner /> : <Download />}
          {t("exportCsv")}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        <DropdownMenuItem disabled={tooLarge} onSelect={() => void run()}>
          {t("exportView")}
        </DropdownMenuItem>
        {tooLarge ? (
          <DropdownMenuLabel className="text-muted-foreground text-xs font-normal">
            {t("exportTooLarge", { limit: format.number(EXPORT_ROW_LIMIT) })}
          </DropdownMenuLabel>
        ) : null}
        <DropdownMenuItem disabled={!selected.length} onSelect={() => void run(selected)}>
          {t("exportSelected", { count: selected.length })}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
