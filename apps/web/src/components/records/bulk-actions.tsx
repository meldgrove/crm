import { useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Share2, Tag, Tags, Trash2, UserRound, Users, X } from "lucide-react";
import { toast } from "sonner";
import { RECORD_PATHS, type RecordType } from "@crm/shared/entities";
import type { BulkAction, BulkResult } from "@crm/shared/api/records";
import { Button } from "@meldgrove/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@meldgrove/ui/dialog";
import { Field, FieldLabel } from "@meldgrove/ui/field";
import { Spinner } from "@meldgrove/ui/spinner";
import { useT } from "@/i18n";
import { common } from "@/i18n/common";
import { api, errorMessage } from "@/lib/api";
import { recordKeys, type Ref } from "@/lib/records";
import { ConfirmDialog } from "@meldgrove/ui/confirm-dialog";
import { ShareDialog } from "./share-dialog";
import { TagInput } from "./tag-input";
import { TeamPicker, UserPicker } from "./pickers";
import { recordMessages } from "./messages";

function BulkDialog({
  open,
  onOpenChange,
  title,
  children,
  disabled,
  onApply,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  children: ReactNode;
  disabled?: boolean;
  onApply: () => Promise<void>;
}) {
  const t = useT(recordMessages);
  const tc = useT(common);
  const [pending, setPending] = useState(false);
  return (
    <Dialog open={open} onOpenChange={(next) => !pending && onOpenChange(next)}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        {children}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={pending}>
            {tc("cancel")}
          </Button>
          <Button
            type="button"
            disabled={pending || disabled}
            onClick={async () => {
              setPending(true);
              try {
                await onApply();
                onOpenChange(false);
              } finally {
                setPending(false);
              }
            }}
          >
            {pending ? <Spinner /> : null}
            {t("apply")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export type BulkActionBarProps = {
  entityType: RecordType;
  /** Selected record ids (current page). */
  selected: string[];
  onClear: () => void;
  /** The person's role may change records. */
  canEdit: boolean;
  /** Extra buttons, e.g. "Add to segment". */
  extraActions?: ReactNode;
  /** Offer adding and removing tags (the type has tags). Default true. */
  tagActions?: boolean;
};

type Dialogs = "add_tags" | "remove_tags" | "owner" | "team" | "share" | "delete" | null;

/** Actions on the selected rows: tags, owner, team, sharing, delete. */
export function BulkActionBar({
  entityType,
  selected,
  onClear,
  canEdit,
  extraActions,
  tagActions = true,
}: BulkActionBarProps) {
  const t = useT(recordMessages);
  const tc = useT(common);
  const queryClient = useQueryClient();
  const [dialog, setDialog] = useState<Dialogs>(null);
  const [tags, setTags] = useState<string[]>([]);
  const [owner, setOwner] = useState<Ref | null>(null);
  const [team, setTeam] = useState<Ref | null>(null);
  const count = selected.length;

  const open = (next: Dialogs) => {
    setTags([]);
    setOwner(null);
    setTeam(null);
    setDialog(next);
  };

  const run = async (action: BulkAction["action"]) => {
    try {
      const result = await api.post<BulkResult>(`/${RECORD_PATHS[entityType]}/bulk`, {
        ids: selected,
        action,
      });
      toast.success(t("bulkDone", { count: result?.updated ?? count }));
      if (result?.skipped?.length) toast.warning(t("bulkSkipped", { count: result.skipped.length }));
      if (action.type === "delete") onClear();
    } catch (error) {
      toast.error(errorMessage(error));
      throw error;
    } finally {
      void queryClient.invalidateQueries({ queryKey: recordKeys.all(entityType) });
    }
  };

  if (!count) return null;
  return (
    <div
      role="region"
      aria-label={t("selected", { count })}
      className="bg-muted/60 flex flex-wrap items-center gap-2 rounded-md border px-2 py-1.5"
    >
      <span className="px-1 text-sm font-medium" aria-live="polite">
        {t("selected", { count })}
      </span>
      <Button type="button" variant="ghost" size="sm" onClick={onClear}>
        <X />
        {t("clearSelection")}
      </Button>
      {canEdit ? (
        <div className="flex flex-wrap items-center gap-1">
          {tagActions ? (
            <>
              <Button type="button" variant="outline" size="sm" onClick={() => open("add_tags")}>
                <Tag />
                {t("addTags")}
              </Button>
              <Button type="button" variant="outline" size="sm" onClick={() => open("remove_tags")}>
                <Tags />
                {t("removeTags")}
              </Button>
            </>
          ) : null}
          <Button type="button" variant="outline" size="sm" onClick={() => open("owner")}>
            <UserRound />
            {t("setOwner")}
          </Button>
          <Button type="button" variant="outline" size="sm" onClick={() => open("team")}>
            <Users />
            {t("setTeam")}
          </Button>
          <Button type="button" variant="outline" size="sm" onClick={() => open("share")}>
            <Share2 />
            {tc("share")}
          </Button>
          {extraActions}
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="text-destructive"
            onClick={() => open("delete")}
          >
            <Trash2 />
            {tc("delete")}
          </Button>
        </div>
      ) : (
        extraActions
      )}

      <BulkDialog
        open={dialog === "add_tags" || dialog === "remove_tags"}
        onOpenChange={(next) => !next && setDialog(null)}
        title={dialog === "remove_tags" ? t("removeTagsTitle", { count }) : t("addTagsTitle", { count })}
        disabled={!tags.length}
        onApply={() => run({ type: dialog === "remove_tags" ? "remove_tags" : "add_tags", tags })}
      >
        <Field>
          <FieldLabel htmlFor="bulk-tags">{t("tagsLabel")}</FieldLabel>
          <TagInput id="bulk-tags" value={tags} onChange={setTags} autoFocus />
        </Field>
      </BulkDialog>
      <BulkDialog
        open={dialog === "owner"}
        onOpenChange={(next) => !next && setDialog(null)}
        title={t("setOwnerTitle", { count })}
        onApply={() => run({ type: "set_owner", ownerId: owner?.id ?? null })}
      >
        <Field>
          <FieldLabel htmlFor="bulk-owner">{tc("owner")}</FieldLabel>
          <UserPicker
            id="bulk-owner"
            value={owner}
            onChange={setOwner}
            placeholder={t("noOwner")}
            noneLabel={t("noOwner")}
          />
        </Field>
      </BulkDialog>
      <BulkDialog
        open={dialog === "team"}
        onOpenChange={(next) => !next && setDialog(null)}
        title={t("setTeamTitle", { count })}
        onApply={() => run({ type: "set_team", teamId: team?.id ?? null })}
      >
        <Field>
          <FieldLabel htmlFor="bulk-team">{tc("team")}</FieldLabel>
          <TeamPicker
            id="bulk-team"
            value={team}
            onChange={setTeam}
            placeholder={t("noTeam")}
            noneLabel={t("noTeam")}
          />
        </Field>
      </BulkDialog>
      <ShareDialog
        entityType={entityType}
        ids={selected}
        bulk
        open={dialog === "share"}
        onOpenChange={(next) => !next && setDialog(null)}
      />
      <ConfirmDialog
        open={dialog === "delete"}
        onOpenChange={(next) => !next && setDialog(null)}
        title={t("bulkDeleteTitle", { count })}
        description={t("bulkDeleteText")}
        confirmLabel={tc("delete")}
        destructive
        onConfirm={() => run({ type: "delete" })}
      />
    </div>
  );
}
