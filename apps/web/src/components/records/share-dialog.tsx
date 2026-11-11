import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Building, KeyRound, User, Users, X } from "lucide-react";
import { toast } from "sonner";
import type { ShareableType } from "@crm/shared/entities";
import type { ShareGrant, Sharing } from "@crm/shared/api/sharing";
import { ACCESS_LEVELS, type AccessLevel } from "@crm/shared/roles";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { ErrorState, LoadingState } from "@/components/states";
import { useT } from "@/i18n";
import { common } from "@/i18n/common";
import { api, errorMessage } from "@/lib/api";
import { recordKeys } from "@/lib/records";
import { PrincipalPicker } from "./pickers";
import { recordMessages } from "./messages";

const GRANT_ICONS = { user: User, team: Users, api_key: KeyRound, organization: Building } as const;

type Grant = Pick<ShareGrant, "principalType" | "principalId" | "label" | "level">;

const grantKey = (grant: Pick<Grant, "principalType" | "principalId">) =>
  `${grant.principalType}:${grant.principalId ?? ""}`;

function GrantList({
  grants,
  editable,
  onChange,
}: {
  grants: Grant[];
  editable: boolean;
  onChange: (grants: Grant[]) => void;
}) {
  const t = useT(recordMessages);
  if (!grants.length) return <p className="text-muted-foreground text-sm">{t("noGrants")}</p>;
  return (
    <ul className="divide-y rounded-md border" aria-label={t("sharedWith")}>
      {grants.map((grant) => {
        const Icon = GRANT_ICONS[grant.principalType];
        const label = grant.principalType === "organization" ? t("everyone") : grant.label;
        return (
          <li key={grantKey(grant)} className="flex flex-wrap items-center gap-2 p-2">
            <Icon className="text-muted-foreground size-4 shrink-0" aria-hidden />
            <span className="min-w-0 flex-1 truncate text-sm">{label}</span>
            <Badge variant="outline" className="hidden sm:inline-flex">
              {t(`principal_${grant.principalType}`)}
            </Badge>
            {editable ? (
              <>
                <Select
                  value={grant.level}
                  onValueChange={(level) =>
                    onChange(
                      grants.map((item) =>
                        grantKey(item) === grantKey(grant) ? { ...item, level: level as AccessLevel } : item,
                      ),
                    )
                  }
                >
                  <SelectTrigger size="sm" className="w-36" aria-label={t("accessOf", { label })}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {ACCESS_LEVELS.map((level) => (
                      <SelectItem key={level} value={level}>
                        {t(`level_${level}`)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t("removeGrant", { label })}
                  onClick={() => onChange(grants.filter((item) => grantKey(item) !== grantKey(grant)))}
                >
                  <X />
                </Button>
              </>
            ) : (
              <span className="text-muted-foreground text-sm">{t(`level_${grant.level}`)}</span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function GrantAdder({ grants, onChange }: { grants: Grant[]; onChange: (grants: Grant[]) => void }) {
  const t = useT(recordMessages);
  const add = (grant: Grant) => {
    if (grants.some((item) => grantKey(item) === grantKey(grant))) return;
    onChange([...grants, grant]);
  };
  return (
    <div className="flex flex-col gap-2 sm:flex-row">
      <PrincipalPicker
        types={["user", "team", "api_key"]}
        value={null}
        placeholder={t("addPeople")}
        aria-label={t("addPeople")}
        onChange={() => undefined}
        onPick={(principal) =>
          add({
            principalType: principal.principalType,
            principalId: principal.id,
            label: principal.label,
            level: "read",
          })
        }
      />
      <Button
        type="button"
        variant="outline"
        className="shrink-0"
        disabled={grants.some((grant) => grant.principalType === "organization")}
        onClick={() =>
          add({ principalType: "organization", principalId: null, label: t("everyone"), level: "read" })
        }
      >
        <Building />
        {t("everyone")}
      </Button>
    </div>
  );
}

export type ShareDialogProps = {
  entityType: ShareableType;
  /** One id: shows and replaces the record's grants. Several (or `bulk`): adds grants to each. */
  ids: string[];
  /** Add grants to the records instead of editing one record's grants. */
  bulk?: boolean;
  /** The record's name (title of the single-record dialog). */
  name?: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onShared?: () => void;
};

/** Who can see and change a record, beyond its owner and team. */
export function ShareDialog(props: ShareDialogProps) {
  const t = useT(recordMessages);
  const tc = useT(common);
  const queryClient = useQueryClient();
  const single = !props.bulk && props.ids.length === 1;
  const id = props.ids[0] ?? "";
  const sharing = useQuery({
    queryKey: recordKeys.sharing(props.entityType, id),
    queryFn: ({ signal }) => api.get<Sharing>(`/sharing/${props.entityType}/${id}`, undefined, signal),
    enabled: props.open && single,
  });
  const [grants, setGrants] = useState<Grant[]>([]);
  useEffect(() => {
    if (!props.open) return;
    setGrants(single ? (sharing.data?.grants ?? []) : []);
  }, [props.open, single, sharing.data]);

  const save = useMutation({
    mutationFn: async () => {
      const body = grants.map(({ principalType, principalId, level }) => ({
        principalType,
        principalId,
        level,
      }));
      if (single) return api.put(`/sharing/${props.entityType}/${id}`, { grants: body });
      return api.post<{ updated?: number; skipped?: string[] }>(`/sharing/${props.entityType}/bulk`, {
        ids: props.ids,
        grants: body,
      });
    },
    onSuccess: (result) => {
      toast.success(t("sharingSaved"));
      const skipped = (result as { skipped?: string[] } | undefined)?.skipped?.length;
      if (skipped) toast.warning(t("bulkSkipped", { count: skipped }));
      void queryClient.invalidateQueries({ queryKey: ["sharing", props.entityType] });
      props.onShared?.();
      props.onOpenChange(false);
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  const canManage = single ? !!sharing.data?.canManage : true;
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>
            {single
              ? t("shareTitle", { name: props.name ?? "" })
              : t("shareBulkTitle", { count: props.ids.length })}
          </DialogTitle>
          <DialogDescription>{single ? t("shareText") : t("shareBulkText")}</DialogDescription>
        </DialogHeader>
        {single && sharing.isPending ? (
          <LoadingState />
        ) : single && sharing.isError ? (
          <ErrorState error={sharing.error} onRetry={() => void sharing.refetch()} />
        ) : (
          <div className="flex min-w-0 flex-col gap-4">
            {single && sharing.data ? (
              <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
                <dt className="text-muted-foreground">{tc("owner")}</dt>
                <dd>{sharing.data.owner?.label ?? t("noOwner")}</dd>
                <dt className="text-muted-foreground">{tc("team")}</dt>
                <dd>{sharing.data.team?.label ?? t("noTeam")}</dd>
              </dl>
            ) : null}
            {canManage ? (
              <GrantAdder grants={grants} onChange={setGrants} />
            ) : (
              <p className="text-muted-foreground text-sm">{t("cannotManage")}</p>
            )}
            <GrantList grants={grants} editable={canManage} onChange={setGrants} />
          </div>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => props.onOpenChange(false)}>
            {canManage ? tc("cancel") : tc("close")}
          </Button>
          {canManage ? (
            <Button
              type="button"
              disabled={save.isPending || (!single && grants.length === 0)}
              onClick={() => save.mutate()}
            >
              {save.isPending ? <Spinner /> : null}
              {tc("save")}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
