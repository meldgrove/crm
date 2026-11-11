import { useEffect, useState, type FormEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  Bookmark,
  Check,
  ChevronDown,
  Pencil,
  Plus,
  Save,
  Share2,
  Star,
  StarOff,
  Trash2,
  Users,
} from "lucide-react";
import { toast } from "sonner";
import type { RecordType } from "@crm/shared/entities";
import type { SavedView } from "@crm/shared/api/views";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { useT } from "@/i18n";
import { common } from "@/i18n/common";
import { ApiError, api, errorMessage } from "@/lib/api";
import { ALL_RECORDS_VIEW, recordKeys, viewSettingsFromState, type ListState } from "@/lib/records";
import { ConfirmDialog } from "./confirm-dialog";
import { recordMessages } from "./messages";

function ViewNameDialog({
  open,
  onOpenChange,
  title,
  description,
  initialName,
  showShared,
  onSubmit,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  initialName: string;
  showShared: boolean;
  onSubmit: (name: string, shared: boolean) => Promise<void>;
}) {
  const t = useT(recordMessages);
  const tc = useT(common);
  const [name, setName] = useState(initialName);
  const [shared, setShared] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  useEffect(() => {
    if (!open) return;
    setName(initialName);
    setShared(false);
    setError(null);
  }, [open, initialName]);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim()) {
      setError(tc("required"));
      return;
    }
    setPending(true);
    setError(null);
    try {
      await onSubmit(name.trim(), shared);
      onOpenChange(false);
    } catch (failure) {
      setError(
        failure instanceof ApiError
          ? (failure.fields?.name?.join(" ") ?? failure.message)
          : errorMessage(failure),
      );
    } finally {
      setPending(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <form onSubmit={(event) => void submit(event)} className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            {description ? <DialogDescription>{description}</DialogDescription> : null}
          </DialogHeader>
          <FieldGroup>
            <Field data-invalid={!!error}>
              <FieldLabel htmlFor="view-name">{t("viewName")}</FieldLabel>
              <Input
                id="view-name"
                value={name}
                maxLength={200}
                autoFocus
                aria-invalid={!!error}
                aria-describedby={error ? "view-name-error" : undefined}
                onChange={(event) => setName(event.target.value)}
              />
              {error ? <FieldError id="view-name-error">{error}</FieldError> : null}
            </Field>
            {showShared ? (
              <div className="flex items-center gap-2">
                <Checkbox
                  id="view-shared"
                  checked={shared}
                  onCheckedChange={(checked) => setShared(checked === true)}
                />
                <Label htmlFor="view-shared" className="font-normal">
                  {t("viewShared")}
                </Label>
              </div>
            ) : null}
          </FieldGroup>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              {tc("cancel")}
            </Button>
            <Button type="submit" disabled={pending}>
              {pending ? <Spinner /> : null}
              {tc("save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export type SavedViewsMenuProps = {
  entityType: RecordType;
  views: SavedView[];
  /** The selected view, if any. */
  current: SavedView | undefined;
  /** The URL overrides the selected view's settings. */
  modified: boolean;
  /** What the list shows now (saved by "Save" and "Update"). */
  state: ListState;
  /** Selects a view id, or `all` for all records. */
  onSelect: (view: string) => void;
};

/**
 * The saved views of a list: All records, the person's and shared views
 * (star = personal default), and save / update / rename / share / delete /
 * make or remove my default.
 */
export function SavedViewsMenu({
  entityType,
  views,
  current,
  modified,
  state,
  onSelect,
}: SavedViewsMenuProps) {
  const t = useT(recordMessages);
  const tc = useT(common);
  const queryClient = useQueryClient();
  const [dialog, setDialog] = useState<"save" | "rename" | "delete" | null>(null);
  const refresh = () => queryClient.invalidateQueries({ queryKey: recordKeys.views(entityType) });
  const run = async (action: () => Promise<unknown>, message: string) => {
    try {
      await action();
      toast.success(message);
      await refresh();
    } catch (error) {
      toast.error(errorMessage(error));
    }
  };

  const create = async (name: string, isShared: boolean) => {
    const view = await api.post<SavedView>("/views", {
      entityType,
      name,
      isShared,
      ...viewSettingsFromState(state),
    });
    toast.success(t("viewSaved"));
    await refresh();
    if (view?.id) onSelect(view.id);
  };
  const rename = async (name: string) => {
    if (!current) return;
    await api.patch(`/views/${current.id}`, { name });
    toast.success(t("viewUpdated"));
    await refresh();
  };
  const remove = async () => {
    if (!current) return;
    try {
      await api.delete(`/views/${current.id}`);
    } catch (error) {
      toast.error(errorMessage(error));
      throw error;
    }
    toast.success(t("viewDeleted"));
    await refresh();
    onSelect(ALL_RECORDS_VIEW);
  };

  const label = current ? current.name : t("allRecords");
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button type="button" variant="outline" size="sm" className="max-w-full">
            <Bookmark />
            <span className="max-w-48 truncate">{label}</span>
            {current && modified ? (
              <span className="text-muted-foreground text-xs">({t("modified")})</span>
            ) : null}
            {current?.isDefault ? <Star className="fill-current" aria-label={t("myDefault")} /> : null}
            <ChevronDown className="opacity-60" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-72">
          <DropdownMenuItem onSelect={() => onSelect(ALL_RECORDS_VIEW)}>
            {current ? <span className="size-4" /> : <Check />}
            {t("allRecords")}
          </DropdownMenuItem>
          {views.length ? (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuLabel>{t("savedViews")}</DropdownMenuLabel>
              {views.map((view) => (
                <DropdownMenuItem key={view.id} onSelect={() => onSelect(view.id)}>
                  {current?.id === view.id ? <Check /> : <span className="size-4" />}
                  <span className="min-w-0 flex-1 truncate">{view.name}</span>
                  {view.isShared ? <Users aria-label={t("sharedView")} /> : null}
                  {view.isDefault ? <Star className="fill-current" aria-label={t("myDefault")} /> : null}
                </DropdownMenuItem>
              ))}
            </>
          ) : null}
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => setDialog("save")}>
            <Plus />
            {t("saveView")}
          </DropdownMenuItem>
          {current ? (
            <>
              {current.canEdit ? (
                <>
                  <DropdownMenuItem
                    disabled={!modified}
                    onSelect={() =>
                      void run(async () => {
                        await api.patch(`/views/${current.id}`, viewSettingsFromState(state));
                        onSelect(current.id);
                      }, t("viewUpdated"))
                    }
                  >
                    <Save />
                    {t("updateView")}
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => setDialog("rename")}>
                    <Pencil />
                    {t("renameView")}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onSelect={() =>
                      void run(
                        () => api.patch(`/views/${current.id}`, { isShared: !current.isShared }),
                        t("viewUpdated"),
                      )
                    }
                  >
                    <Share2 />
                    {current.isShared ? t("unshareView") : t("shareView")}
                  </DropdownMenuItem>
                </>
              ) : null}
              {current.isDefault ? (
                <DropdownMenuItem
                  onSelect={() =>
                    void run(() => api.delete(`/views/default/${entityType}`), t("defaultRemoved"))
                  }
                >
                  <StarOff />
                  {t("removeDefault")}
                </DropdownMenuItem>
              ) : (
                <DropdownMenuItem
                  onSelect={() => void run(() => api.put(`/views/${current.id}/default`), t("defaultSet"))}
                >
                  <Star />
                  {t("makeDefault")}
                </DropdownMenuItem>
              )}
              {current.canEdit ? (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem variant="destructive" onSelect={() => setDialog("delete")}>
                    <Trash2 />
                    {t("deleteView")}
                  </DropdownMenuItem>
                </>
              ) : null}
            </>
          ) : views.some((view) => view.isDefault) ? (
            <DropdownMenuItem
              onSelect={() => void run(() => api.delete(`/views/default/${entityType}`), t("defaultRemoved"))}
            >
              <StarOff />
              {t("removeDefault")}
            </DropdownMenuItem>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
      <ViewNameDialog
        open={dialog === "save"}
        onOpenChange={(open) => setDialog(open ? "save" : null)}
        title={t("newViewTitle")}
        description={t("newViewText")}
        initialName=""
        showShared
        onSubmit={create}
      />
      <ViewNameDialog
        open={dialog === "rename"}
        onOpenChange={(open) => setDialog(open ? "rename" : null)}
        title={t("renameViewTitle")}
        initialName={current?.name ?? ""}
        showShared={false}
        onSubmit={rename}
      />
      <ConfirmDialog
        open={dialog === "delete"}
        onOpenChange={(open) => setDialog(open ? "delete" : null)}
        title={t("deleteViewTitle", { name: current?.name ?? "" })}
        description={t("deleteViewText")}
        confirmLabel={tc("delete")}
        destructive
        onConfirm={remove}
      />
    </>
  );
}
