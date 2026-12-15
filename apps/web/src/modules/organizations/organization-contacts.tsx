import { useEffect, useId, useState, type FormEvent } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Pencil, Plus, Trash2, User } from "lucide-react";
import { toast } from "sonner";
import type { OrganizationContact } from "@crm/shared/api/organizations";
import { Badge } from "@meldgrove/ui/badge";
import { Button } from "@meldgrove/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@meldgrove/ui/card";
import { Checkbox } from "@meldgrove/ui/checkbox";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@meldgrove/ui/dialog";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@meldgrove/ui/field";
import { Input } from "@meldgrove/ui/input";
import { Label } from "@meldgrove/ui/label";
import { Spinner } from "@meldgrove/ui/spinner";
import { ErrorState, LoadingState } from "@meldgrove/ui/states";
import { ConfirmDialog } from "@meldgrove/ui/confirm-dialog";
import { DateInput, dateErrors } from "@/components/records/field-input";
import { recordMessages } from "@/components/records/messages";
import { RecordPicker } from "@/components/records/pickers";
import { useFormatter } from "@/hooks/use-me";
import { useT } from "@/i18n";
import { common } from "@/i18n/common";
import { ApiError, api, errorMessage } from "@/lib/api";
import type { Ref } from "@/lib/records";
import { linkedContactsFilter, organizationContactsQuery, refreshContactLinks } from "./api";
import { organizationMessages } from "./messages";

type LinkDraft = {
  contact: Ref | null;
  role: string;
  isPrimary: boolean;
  startDate: string;
  endDate: string;
};

const EMPTY_DRAFT: LinkDraft = { contact: null, role: "", isPrimary: false, startDate: "", endDate: "" };

function LinkDialog({
  organizationId,
  link,
  excludeIds,
  open,
  onOpenChange,
}: {
  organizationId: string;
  /** Edit this link; add a new one when undefined. */
  link?: OrganizationContact;
  excludeIds: string[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useT(organizationMessages);
  const tc = useT(common);
  const tr = useT(recordMessages);
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<LinkDraft>(EMPTY_DRAFT);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pending, setPending] = useState(false);
  const primaryHintId = useId();

  useEffect(() => {
    if (!open) return;
    setErrors({});
    setDraft(
      link
        ? {
            contact: link.contact,
            role: link.role ?? "",
            isPrimary: link.isPrimary,
            startDate: link.startDate ?? "",
            endDate: link.endDate ?? "",
          }
        : EMPTY_DRAFT,
    );
  }, [open, link]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!draft.contact) {
      setErrors({ contactId: tc("required") });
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
      if (link) await api.patch(`/organizations/${organizationId}/contacts/${link.linkId}`, body);
      else
        await api.post(`/organizations/${organizationId}/contacts`, { contactId: draft.contact.id, ...body });
      toast.success(link ? t("linkSaved") : t("linkAdded"));
      await refreshContactLinks(queryClient, draft.contact.id);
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
        <form onSubmit={(event) => void submit(event)} noValidate className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>
              {link ? t("editLinkTitle", { name: link.contact.label }) : t("addContactTitle")}
            </DialogTitle>
          </DialogHeader>
          <FieldGroup>
            {link ? null : (
              <Field data-invalid={!!errors.contactId}>
                <FieldLabel htmlFor="organization-link-contact">{t("contact")}</FieldLabel>
                <RecordPicker
                  id="organization-link-contact"
                  entityType="contact"
                  excludeIds={excludeIds}
                  value={draft.contact}
                  aria-invalid={!!errors.contactId}
                  aria-describedby={errors.contactId ? "organization-link-contact-error" : undefined}
                  onChange={(contact) => setDraft((current) => ({ ...current, contact }))}
                />
                {errors.contactId ? (
                  <FieldError id="organization-link-contact-error">{errors.contactId}</FieldError>
                ) : null}
              </Field>
            )}
            <Field data-invalid={!!errors.role}>
              <FieldLabel htmlFor="organization-link-role">{t("role")}</FieldLabel>
              <Input
                id="organization-link-role"
                value={draft.role}
                maxLength={200}
                aria-invalid={errors.role ? true : undefined}
                onChange={(event) => setDraft((current) => ({ ...current, role: event.target.value }))}
              />
              {errors.role ? <FieldError>{errors.role}</FieldError> : null}
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field data-invalid={!!errors.startDate}>
                <FieldLabel htmlFor="organization-link-start">{t("startDate")}</FieldLabel>
                <DateInput
                  id="organization-link-start"
                  value={draft.startDate}
                  onChange={(startDate) => setDraft((current) => ({ ...current, startDate }))}
                />
                {errors.startDate ? <FieldError>{errors.startDate}</FieldError> : null}
              </Field>
              <Field data-invalid={!!errors.endDate}>
                <FieldLabel htmlFor="organization-link-end">{t("endDate")}</FieldLabel>
                <DateInput
                  id="organization-link-end"
                  value={draft.endDate}
                  aria-invalid={errors.endDate ? true : undefined}
                  onChange={(endDate) => setDraft((current) => ({ ...current, endDate }))}
                />
                {errors.endDate ? <FieldError>{errors.endDate}</FieldError> : null}
              </Field>
            </div>
            <Field>
              <div className="flex items-center gap-2">
                <Checkbox
                  id="organization-link-primary"
                  checked={draft.isPrimary}
                  aria-describedby={primaryHintId}
                  onCheckedChange={(checked) =>
                    setDraft((current) => ({ ...current, isPrimary: checked === true }))
                  }
                />
                <Label htmlFor="organization-link-primary" className="font-normal">
                  {t("makePrimary")}
                </Label>
              </div>
              <FieldDescription id={primaryHintId}>{t("makePrimaryHint")}</FieldDescription>
            </Field>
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

/**
 * The contacts linked to an organization, with role, dates and whether this
 * is their primary organization. People who may change the organization
 * add contacts, change links and remove them.
 */
export function OrganizationContacts({
  organizationId,
  canWrite,
}: {
  organizationId: string;
  canWrite: boolean;
}) {
  const t = useT(organizationMessages);
  const tc = useT(common);
  const format = useFormatter();
  const queryClient = useQueryClient();
  const query = useQuery(organizationContactsQuery(organizationId));
  const [editing, setEditing] = useState<OrganizationContact | "new" | null>(null);
  const [removing, setRemoving] = useState<OrganizationContact | null>(null);
  const items = query.data?.items ?? [];
  const total = query.data?.total ?? 0;

  const remove = async () => {
    if (!removing) return;
    try {
      await api.delete(`/organizations/${organizationId}/contacts/${removing.linkId}`);
      toast.success(t("linkRemoved"));
      await refreshContactLinks(queryClient, removing.contact.id);
    } catch (error) {
      toast.error(errorMessage(error));
      throw error;
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("contacts")}</CardTitle>
        {total > 0 ? (
          <CardDescription>{t("contactCount", { count: format.number(total) })}</CardDescription>
        ) : null}
        {canWrite ? (
          <CardAction>
            <Button type="button" variant="outline" size="sm" onClick={() => setEditing("new")}>
              <Plus />
              {t("addContact")}
            </Button>
          </CardAction>
        ) : null}
      </CardHeader>
      <CardContent>
        {query.isPending ? (
          <LoadingState />
        ) : query.isError ? (
          <ErrorState error={query.error} onRetry={() => void query.refetch()} />
        ) : items.length === 0 ? (
          <p className="text-muted-foreground text-sm">{t("noContacts")}</p>
        ) : (
          <ul className="divide-y">
            {items.map((link) => (
              <li key={link.linkId} className="flex flex-wrap items-center gap-2 py-2">
                <User className="text-muted-foreground size-4 shrink-0" aria-hidden />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <Link
                      to="/contacts/$id"
                      params={{ id: link.contact.id }}
                      className="font-medium break-words underline-offset-4 hover:underline"
                    >
                      {link.contact.label}
                    </Link>
                    {link.isPrimary ? <Badge variant="secondary">{t("primary")}</Badge> : null}
                  </div>
                  <p className="text-muted-foreground text-sm break-words">
                    {[
                      link.role ?? link.jobTitle,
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
                      aria-label={t("editLink", { name: link.contact.label })}
                      onClick={() => setEditing(link)}
                    >
                      <Pencil />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={t("removeLink", { name: link.contact.label })}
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
        {total > items.length ? (
          <Button asChild variant="link" className="mt-2 h-auto px-0">
            <Link to="/contacts" search={{ filter: linkedContactsFilter(organizationId) }}>
              {t("showAllContacts", { count: format.number(total) })}
            </Link>
          </Button>
        ) : null}
      </CardContent>
      <LinkDialog
        organizationId={organizationId}
        link={editing === "new" || editing === null ? undefined : editing}
        excludeIds={items.map((link) => link.contact.id)}
        open={editing !== null}
        onOpenChange={(open) => !open && setEditing(null)}
      />
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => !open && setRemoving(null)}
        title={t("removeLinkTitle", { name: removing?.contact.label ?? "" })}
        description={t("removeLinkText")}
        confirmLabel={tc("remove")}
        destructive
        onConfirm={remove}
      />
    </Card>
  );
}
