import { useEffect, useState, type FormEvent } from "react";
import { Link } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { Pencil, Plus, Trash2, User } from "lucide-react";
import { toast } from "sonner";
import type { Deal, DealContact } from "@crm/shared/api/deals";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { ConfirmDialog } from "@/components/records/confirm-dialog";
import { RecordPicker } from "@/components/records/pickers";
import { useT } from "@/i18n";
import { common } from "@/i18n/common";
import { ApiError, api, errorMessage } from "@/lib/api";
import type { Ref } from "@/lib/records";
import { dealKeys } from "./api";
import { dealMessages } from "./messages";

function ContactDialog({
  deal,
  link,
  open,
  onOpenChange,
}: {
  deal: Deal;
  /** Edit this link's role; add a contact when undefined. */
  link?: DealContact;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useT(dealMessages);
  const tc = useT(common);
  const queryClient = useQueryClient();
  const [contact, setContact] = useState<Ref | null>(null);
  const [role, setRole] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pending, setPending] = useState(false);

  useEffect(() => {
    if (!open) return;
    setErrors({});
    setContact(link?.contact ?? null);
    setRole(link?.role ?? "");
  }, [open, link]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!contact) {
      setErrors({ contactId: tc("required") });
      return;
    }
    setPending(true);
    setErrors({});
    try {
      const updated = link
        ? await api.patch<Deal>(`/deals/${deal.id}/contacts/${link.linkId}`, { role: role.trim() || null })
        : await api.post<Deal>(`/deals/${deal.id}/contacts`, {
            contactId: contact.id,
            role: role.trim() || null,
          });
      queryClient.setQueryData(dealKeys.detail(deal.id), updated);
      void queryClient.invalidateQueries({ queryKey: dealKeys.all });
      toast.success(link ? t("roleSaved") : t("contactAdded"));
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
            <DialogTitle>{link ? t("editRole", { name: link.contact.label }) : t("addContact")}</DialogTitle>
          </DialogHeader>
          <FieldGroup>
            <Field data-invalid={!!errors.contactId}>
              <FieldLabel htmlFor="deal-contact-picker">{t("contact")}</FieldLabel>
              <RecordPicker
                id="deal-contact-picker"
                entityType="contact"
                disabled={!!link}
                excludeIds={deal.contacts.map((entry) => entry.contact.id)}
                value={contact}
                aria-invalid={!!errors.contactId}
                onChange={setContact}
              />
              {errors.contactId ? <FieldError>{errors.contactId}</FieldError> : null}
            </Field>
            <Field data-invalid={!!errors.role}>
              <FieldLabel htmlFor="deal-contact-role">{t("role")}</FieldLabel>
              <Input
                id="deal-contact-role"
                value={role}
                maxLength={200}
                placeholder={t("rolePlaceholder")}
                onChange={(event) => setRole(event.target.value)}
              />
              {errors.role ? <FieldError>{errors.role}</FieldError> : null}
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

/** The contacts of a deal with their roles. */
export function DealContacts({ deal, canWrite }: { deal: Deal; canWrite: boolean }) {
  const t = useT(dealMessages);
  const tc = useT(common);
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState<DealContact | "new" | null>(null);
  const [removing, setRemoving] = useState<DealContact | null>(null);

  const remove = async () => {
    if (!removing) return;
    try {
      const updated = await api.delete<Deal>(`/deals/${deal.id}/contacts/${removing.linkId}`);
      queryClient.setQueryData(dealKeys.detail(deal.id), updated);
      void queryClient.invalidateQueries({ queryKey: dealKeys.all });
      toast.success(t("contactRemoved"));
    } catch (error) {
      toast.error(errorMessage(error));
      throw error;
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("contacts")}</CardTitle>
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
        {deal.contacts.length === 0 ? (
          <p className="text-muted-foreground text-sm">{t("noContacts")}</p>
        ) : (
          <ul className="divide-y">
            {deal.contacts.map((link) => (
              <li key={link.linkId} className="flex items-center gap-2 py-2">
                <User className="text-muted-foreground size-4 shrink-0" aria-hidden />
                <div className="min-w-0 flex-1">
                  <Link
                    to={`/contacts/${link.contact.id}`}
                    className="block truncate font-medium underline-offset-4 hover:underline"
                  >
                    {link.contact.label}
                  </Link>
                  {link.role ? <p className="text-muted-foreground truncate text-sm">{link.role}</p> : null}
                </div>
                {canWrite ? (
                  <div className="flex shrink-0 gap-1">
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={t("editRole", { name: link.contact.label })}
                      onClick={() => setEditing(link)}
                    >
                      <Pencil />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={t("removeContact", { name: link.contact.label })}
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
      <ContactDialog
        deal={deal}
        link={editing === "new" || editing === null ? undefined : editing}
        open={editing !== null}
        onOpenChange={(open) => !open && setEditing(null)}
      />
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => !open && setRemoving(null)}
        title={t("removeContactTitle", { name: removing?.contact.label ?? "" })}
        description={t("removeContactText")}
        confirmLabel={tc("remove")}
        destructive
        onConfirm={remove}
      />
    </Card>
  );
}
