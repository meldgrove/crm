import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import type { CustomFieldEntity } from "@crm/shared/entities";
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
import { FieldLegend, FieldSet } from "@/components/ui/field";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { ErrorState, LoadingState } from "@/components/states";
import { Chips, TeamPicker } from "@/components/records/pickers";
import { useT } from "@/i18n";
import { common } from "@/i18n/common";
import { api, errorMessage } from "@/lib/api";
import { fieldPermissionsQuery, propertyKeys } from "./api";
import { propertyMessages } from "./messages";

const ROLES = ["member", "manager"] as const;

export type PermissionsDialogProps = {
  entityType: CustomFieldEntity;
  /** Field key as in the catalog: `custom.<key>` or a core key. */
  fieldKey: string;
  label: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
};

/** Chooses the roles and teams that may change a field. */
export function PermissionsDialog({
  entityType,
  fieldKey,
  label,
  open,
  onOpenChange,
}: PermissionsDialogProps) {
  const t = useT(propertyMessages);
  const tc = useT(common);
  const queryClient = useQueryClient();
  const permissions = useQuery({ ...fieldPermissionsQuery(entityType), enabled: open });
  const [roles, setRoles] = useState<string[]>([]);
  const [teams, setTeams] = useState<{ id: string; label: string }[]>([]);
  const [pending, setPending] = useState(false);

  useEffect(() => {
    if (!open || !permissions.data) return;
    const entry = permissions.data.find((item) => item.fieldKey === fieldKey);
    setRoles(
      entry?.principals.filter((principal) => principal.type === "role").map((principal) => principal.id) ??
        [],
    );
    setTeams(
      entry?.principals
        .filter((principal) => principal.type === "team")
        .map((principal) => ({ id: principal.id, label: principal.label ?? principal.id })) ?? [],
    );
  }, [open, permissions.data, fieldKey]);

  const save = async () => {
    setPending(true);
    try {
      await api.put(`/metadata/${entityType}/field-permissions/${encodeURIComponent(fieldKey)}`, {
        principals: [
          ...roles.map((id) => ({ type: "role" as const, id })),
          ...teams.map((team) => ({ type: "team" as const, id: team.id })),
        ],
      });
      toast.success(t("permissionsSaved"));
      await queryClient.invalidateQueries({ queryKey: propertyKeys.entity(entityType) });
      onOpenChange(false);
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setPending(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !pending && onOpenChange(next)}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("permissionsTitle", { label })}</DialogTitle>
          <DialogDescription>{t("permissionsText")}</DialogDescription>
        </DialogHeader>
        {permissions.isPending ? (
          <LoadingState />
        ) : permissions.isError ? (
          <ErrorState error={permissions.error} onRetry={() => void permissions.refetch()} />
        ) : (
          <div className="flex flex-col gap-5">
            <FieldSet>
              <FieldLegend>{t("roles")}</FieldLegend>
              <div className="flex flex-col gap-2">
                {ROLES.map((role) => (
                  <div key={role} className="flex items-center gap-2">
                    <Checkbox
                      id={`permission-role-${role}`}
                      checked={roles.includes(role)}
                      onCheckedChange={(checked) =>
                        setRoles((current) =>
                          checked === true ? [...current, role] : current.filter((item) => item !== role),
                        )
                      }
                    />
                    <Label htmlFor={`permission-role-${role}`} className="font-normal">
                      {t(`role_${role}`)}
                    </Label>
                  </div>
                ))}
              </div>
            </FieldSet>
            <FieldSet>
              <FieldLegend>{t("teams")}</FieldLegend>
              <Chips
                items={teams.map((team) => ({ id: team.id, label: team.label, text: team.label }))}
                onRemove={(id) => setTeams((current) => current.filter((team) => team.id !== id))}
              />
              <TeamPicker
                aria-label={t("addTeam")}
                placeholder={t("addTeam")}
                value={null}
                onChange={(team) => {
                  if (team && !teams.some((item) => item.id === team.id))
                    setTeams((current) => [...current, team]);
                }}
              />
            </FieldSet>
          </div>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={pending}>
            {tc("cancel")}
          </Button>
          <Button type="button" disabled={pending || !permissions.data} onClick={() => void save()}>
            {pending ? <Spinner /> : null}
            {tc("save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
