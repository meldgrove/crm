import { useEffect, useState, type FormEvent } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Building2, CornerDownRight, Pencil, Plus } from "lucide-react";
import { toast } from "sonner";
import type { Organization } from "@crm/shared/api/organizations";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Spinner } from "@/components/ui/spinner";
import { ErrorState, LoadingState } from "@/components/states";
import { RecordPicker } from "@/components/records/pickers";
import { useFormatter, useHasRole } from "@/hooks/use-me";
import { useT } from "@/i18n";
import { common } from "@/i18n/common";
import { ApiError, api, errorMessage } from "@/lib/api";
import type { Ref } from "@/lib/records";
import { organizationChildrenQuery, organizationKeys } from "./api";
import { organizationMessages } from "./messages";

function ParentDialog({
  organization,
  open,
  onOpenChange,
}: {
  organization: Organization;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useT(organizationMessages);
  const tc = useT(common);
  const queryClient = useQueryClient();
  const [parent, setParent] = useState<Ref | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setParent(organization.parent ? { id: organization.parent.id, label: organization.parent.label } : null);
  }, [open, organization.parent]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setPending(true);
    setError(null);
    try {
      await api.patch(`/organizations/${organization.id}`, {
        parentId: parent?.id ?? null,
        version: organization.version,
      });
      toast.success(t("parentSaved"));
      await queryClient.invalidateQueries({ queryKey: organizationKeys.all });
      onOpenChange(false);
    } catch (caught) {
      const message = caught instanceof ApiError ? caught.fields?.parentId?.join(" ") : undefined;
      if (message) setError(message);
      else if (caught instanceof ApiError && caught.status === 409) {
        // Changed elsewhere: show the current state.
        void queryClient.invalidateQueries({ queryKey: organizationKeys.detail(organization.id) });
      }
      toast.error(errorMessage(caught));
    } finally {
      setPending(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !pending && onOpenChange(next)}>
      <DialogContent>
        <form onSubmit={(event) => void submit(event)} noValidate className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>{t("changeParentTitle", { name: organization.name })}</DialogTitle>
          </DialogHeader>
          <Field data-invalid={!!error}>
            <FieldLabel htmlFor="organization-parent-picker">{t("parent")}</FieldLabel>
            <RecordPicker
              id="organization-parent-picker"
              entityType="organization"
              value={parent}
              excludeIds={[organization.id]}
              noneLabel={tc("none")}
              aria-invalid={error ? true : undefined}
              aria-describedby={
                error ? "organization-parent-picker-error" : "organization-parent-picker-hint"
              }
              onChange={setParent}
            />
            <FieldDescription id="organization-parent-picker-hint">{t("parentHint")}</FieldDescription>
            {error ? <FieldError id="organization-parent-picker-error">{error}</FieldError> : null}
          </Field>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={pending}>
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

/**
 * Where the organization sits: its parent (shown as deleted when it is) and
 * the child organizations the person can read.
 */
export function OrganizationStructure({
  organization,
  canWrite,
  canChangeParent,
}: {
  organization: Organization;
  canWrite: boolean;
  /** The person may change the parent field (field permissions). */
  canChangeParent: boolean;
}) {
  const t = useT(organizationMessages);
  const format = useFormatter();
  const isMember = useHasRole("member");
  const children = useQuery(organizationChildrenQuery(organization.id));
  const [dialog, setDialog] = useState(false);
  const { parent } = organization;
  const editable = canWrite && canChangeParent && !organization.deletedAt;

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("structure")}</CardTitle>
        {editable ? (
          <CardAction>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={t("changeParent")}
              onClick={() => setDialog(true)}
            >
              <Pencil />
            </Button>
          </CardAction>
        ) : null}
      </CardHeader>
      <CardContent className="flex flex-col gap-4 text-sm">
        <section aria-label={t("parent")} className="flex flex-col gap-1">
          <h3 className="text-muted-foreground text-xs font-medium">{t("parent")}</h3>
          {parent ? (
            <div className="flex flex-wrap items-center gap-2">
              <Building2 className="text-muted-foreground size-4 shrink-0" aria-hidden />
              <Link
                to="/organizations/$id"
                params={{ id: parent.id }}
                className="font-medium break-words underline-offset-4 hover:underline"
              >
                {parent.label}
              </Link>
              {parent.deleted ? <Badge variant="destructive">{t("deletedBadge")}</Badge> : null}
            </div>
          ) : (
            <p className="text-muted-foreground">{t("noParent")}</p>
          )}
        </section>
        <section aria-label={t("children")} className="flex flex-col gap-1">
          <h3 className="text-muted-foreground text-xs font-medium">{t("children")}</h3>
          {children.isPending ? (
            <LoadingState />
          ) : children.isError ? (
            <ErrorState error={children.error} onRetry={() => void children.refetch()} />
          ) : children.data.items.length === 0 ? (
            <p className="text-muted-foreground">{t("noChildren")}</p>
          ) : (
            <ul className="flex flex-col gap-1">
              {children.data.items.map((child) => (
                <li key={child.id} className="flex min-w-0 items-start gap-2">
                  <CornerDownRight className="text-muted-foreground mt-0.5 size-4 shrink-0" aria-hidden />
                  <div className="min-w-0">
                    <Link
                      to="/organizations/$id"
                      params={{ id: child.id }}
                      className="break-words underline-offset-4 hover:underline"
                    >
                      {child.name}
                    </Link>
                    {child.type || child.addressCity ? (
                      <span className="text-muted-foreground ml-2 text-xs">
                        {[child.type, child.addressCity].filter(Boolean).join(" · ")}
                      </span>
                    ) : null}
                  </div>
                </li>
              ))}
            </ul>
          )}
          {children.data && children.data.total > children.data.items.length ? (
            <p className="text-muted-foreground text-xs">
              {t("moreChildren", {
                shown: format.number(children.data.items.length),
                total: format.number(children.data.total),
              })}
            </p>
          ) : null}
        </section>
        {isMember && !organization.deletedAt ? (
          <Button asChild variant="outline" size="sm" className="self-start">
            <Link to="/organizations/new" search={{ parent: organization.id }}>
              <Plus />
              {t("addChild")}
            </Link>
          </Button>
        ) : null}
      </CardContent>
      {editable ? <ParentDialog organization={organization} open={dialog} onOpenChange={setDialog} /> : null}
    </Card>
  );
}
