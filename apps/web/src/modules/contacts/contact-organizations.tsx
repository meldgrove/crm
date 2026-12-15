import { useEffect, useState, type FormEvent } from "react";
import { Link } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { Building2, Pencil, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import type { Contact } from "@crm/shared/api/contacts";
import { Badge } from "@meldgrove/ui/badge";
import { Button } from "@meldgrove/ui/button";
import { Card, CardAction, CardContent, CardHeader, CardTitle } from "@meldgrove/ui/card";
import { Checkbox } from "@meldgrove/ui/checkbox";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@meldgrove/ui/dialog";
import { Field, FieldError, FieldGroup, FieldLabel } from "@meldgrove/ui/field";
import { Input } from "@meldgrove/ui/input";
import { Label } from "@meldgrove/ui/label";
import { Spinner } from "@meldgrove/ui/spinner";
import { ConfirmDialog } from "@meldgrove/ui/confirm-dialog";
import { DateInput, dateErrors } from "@/components/records/field-input";
import { recordMessages } from "@/components/records/messages";
import { RecordPicker } from "@/components/records/pickers";
import { useFormatter } from "@/hooks/use-me";
import { useT } from "@/i18n";
import { common } from "@/i18n/common";
import { ApiError, api, errorMessage } from "@/lib/api";
import type { Ref } from "@/lib/records";
import { refreshContactLinks } from "@/modules/organizations/api";
import { contactMessages } from "./messages";

type OrganizationLink = Contact["organizations"][number];

type LinkDraft = {
  organization: Ref | null;
  role: string;
  isPrimary: boolean;
  startDate: string;
  endDate: string;
};

function LinkDialog({
  contactId,
  link,
  excludeIds,
  open,
  onOpenChange,
}: {
  contactId: string;
  /** Edit this link; add a new one when undefined. */
  link?: OrganizationLink;
  excludeIds: string[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useT(contactMessages);
  const tc = useT(common);
  const tr = useT(recordMessages);
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<LinkDraft>({
    organization: null,
    role: "",
    isPrimary: false,
    startDate: "",
    endDate: "",
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pending, setPending] = useState(false);

  useEffect(() => {
    if (!open) return;
    setErrors({});
    setDraft(
      link
        ? {
            organization: link.organization,
            role: link.role ?? "",
            isPrimary: link.isPrimary,
            startDate: link.startDate ?? "",
            endDate: link.endDate ?? "",
          }
        : { organization: null, role: "", isPrimary: false, startDate: "", endDate: "" },
    );
  }, [open, link]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!draft.organization) {
      setErrors({ organizationId: tc("required") });
      return;
    }
    const saved = link && { startDate: link.startDate ?? "", endDate: link.endDate ?? "" };
    const invalid = dateErrors(draft, saved, ["startDate", "endDate"], tr);
    if (Object.keys(invalid).length) {
      setErrors(invalid);
      return;
    }
    setPending(true);
    setErrors({});
    const body = {
      role: draft.role.trim() || null,
      isPrimary: draft.isPrimary,
      ...(draft.startDate === saved?.startDate ? {} : { startDate: draft.startDate || null }),
      ...(draft.endDate === saved?.endDate ? {} : { endDate: draft.endDate || null }),
    };
    try {
      if (link) await api.patch(`/contacts/${contactId}/organizations/${link.linkId}`, body);
      else
        await api.post(`/contacts/${contactId}/organizations`, {
          organizationId: draft.organization.id,
          ...body,
        });
      toast.success(link ? t("linkSaved") : t("linkAdded"));
      // The organization's contact list shows the link too.
      await refreshContactLinks(queryClient, contactId);
      onOpenChange(false);
    } catch (error) {
      if (error instanceof ApiError && error.fields) {
        setErrors(
          Object.fromEntries(
            Object.entries(error.fields).map(([key, messages]) => [key, messages.join(" ")]),
          ),
        );
      }
      toast.error(errorMessage(error));
    } finally {
      setPending(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !pending && onOpenChange(next)}>
      <DialogContent>
        <form onSubmit={(event) => void submit(event)} className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>
              {link ? t("editLink", { name: link.organization.label }) : t("addOrganization")}
            </DialogTitle>
          </DialogHeader>
          <FieldGroup>
            <Field data-invalid={!!errors.organizationId}>
              <FieldLabel htmlFor="link-organization">{t("organization")}</FieldLabel>
              <RecordPicker
                id="link-organization"
                entityType="organization"
                disabled={!!link}
                excludeIds={excludeIds}
                value={draft.organization}
                aria-invalid={!!errors.organizationId}
                onChange={(organization) => setDraft((current) => ({ ...current, organization }))}
              />
              {errors.organizationId ? <FieldError>{errors.organizationId}</FieldError> : null}
            </Field>
            <Field data-invalid={!!errors.role}>
              <FieldLabel htmlFor="link-role">{t("role")}</FieldLabel>
              <Input
                id="link-role"
                value={draft.role}
                maxLength={200}
                onChange={(event) => setDraft((current) => ({ ...current, role: event.target.value }))}
              />
              {errors.role ? <FieldError>{errors.role}</FieldError> : null}
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field data-invalid={!!errors.startDate}>
                <FieldLabel htmlFor="link-start">{t("startDate")}</FieldLabel>
                <DateInput
                  id="link-start"
                  value={draft.startDate}
                  onChange={(startDate) => setDraft((current) => ({ ...current, startDate }))}
                />
                {errors.startDate ? <FieldError>{errors.startDate}</FieldError> : null}
              </Field>
              <Field data-invalid={!!errors.endDate}>
                <FieldLabel htmlFor="link-end">{t("endDate")}</FieldLabel>
                <DateInput
                  id="link-end"
                  value={draft.endDate}
                  onChange={(endDate) => setDraft((current) => ({ ...current, endDate }))}
                />
                {errors.endDate ? <FieldError>{errors.endDate}</FieldError> : null}
              </Field>
            </div>
            <div className="flex items-center gap-2">
              <Checkbox
                id="link-primary"
                checked={draft.isPrimary}
                onCheckedChange={(checked) =>
                  setDraft((current) => ({ ...current, isPrimary: checked === true }))
                }
              />
              <Label htmlFor="link-primary" className="font-normal">
                {t("makePrimary")}
              </Label>
            </div>
          </FieldGroup>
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

/** The organizations a contact belongs to, with role, primary flag and dates. */
export function ContactOrganizations({ contact, canWrite }: { contact: Contact; canWrite: boolean }) {
  const t = useT(contactMessages);
  const tc = useT(common);
  const format = useFormatter();
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState<OrganizationLink | "new" | null>(null);
  const [removing, setRemoving] = useState<OrganizationLink | null>(null);
  const links = [...contact.organizations].sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary));

  const remove = async () => {
    if (!removing) return;
    try {
      await api.delete(`/contacts/${contact.id}/organizations/${removing.linkId}`);
      toast.success(t("linkRemoved"));
      await refreshContactLinks(queryClient, contact.id);
    } catch (error) {
      toast.error(errorMessage(error));
      throw error;
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("organizations")}</CardTitle>
        {canWrite ? (
          <CardAction>
            <Button type="button" variant="outline" size="sm" onClick={() => setEditing("new")}>
              <Plus />
              {t("addOrganization")}
            </Button>
          </CardAction>
        ) : null}
      </CardHeader>
      <CardContent>
        {links.length === 0 ? (
          <p className="text-muted-foreground text-sm">{t("noOrganizations")}</p>
        ) : (
          <ul className="divide-y">
            {links.map((link) => (
              <li key={link.linkId} className="flex flex-wrap items-center gap-2 py-2">
                <Building2 className="text-muted-foreground size-4 shrink-0" aria-hidden />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <Link
                      to={`/organizations/${link.organization.id}`}
                      className="font-medium underline-offset-4 hover:underline"
                    >
                      {link.organization.label}
                    </Link>
                    {link.isPrimary ? <Badge variant="secondary">{t("primary")}</Badge> : null}
                  </div>
                  <p className="text-muted-foreground text-sm">
                    {[
                      link.role,
                      link.startDate ? t("since", { date: format.date(link.startDate) }) : null,
                      link.endDate ? t("until", { date: format.date(link.endDate) }) : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                </div>
                {canWrite ? (
                  <div className="flex gap-1">
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={t("editLink", { name: link.organization.label })}
                      onClick={() => setEditing(link)}
                    >
                      <Pencil />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={t("removeLink", { name: link.organization.label })}
                      onClick={() => setRemoving(link)}
                    >
                      <Trash2 />
                    </Button>
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </CardContent>
      <LinkDialog
        contactId={contact.id}
        link={editing === "new" || editing === null ? undefined : editing}
        excludeIds={contact.organizations.map((link) => link.organization.id)}
        open={editing !== null}
        onOpenChange={(open) => !open && setEditing(null)}
      />
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => !open && setRemoving(null)}
        title={t("removeLinkTitle", { name: removing?.organization.label ?? "" })}
        description={t("removeLinkText")}
        confirmLabel={tc("remove")}
        destructive
        onConfirm={remove}
      />
    </Card>
  );
}
