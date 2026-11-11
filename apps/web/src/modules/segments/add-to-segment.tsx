import { useId, useState } from "react";
import { ListPlus } from "lucide-react";
import { toast } from "sonner";
import { levelAtLeast } from "@crm/shared/roles";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { useHasRole } from "@/hooks/use-me";
import { useT } from "@/i18n";
import { common } from "@/i18n/common";
import { errorMessage } from "@/lib/api";
import { useAddToSegment, useCreateSegment, useSegments } from "./api";
import { segmentMessages } from "./messages";

const NEW = "__new__";

function AddToSegmentDialog(props: {
  contactIds: string[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useT(segmentMessages);
  const tc = useT(common);
  const ids = useId();
  const segments = useSegments({ type: "static", pageSize: 200 }, props.open);
  const add = useAddToSegment();
  const create = useCreateSegment();
  const writable = (segments.data?.items ?? []).filter((segment) => levelAtLeast(segment.access, "write"));
  const [choice, setChoice] = useState<string>("");
  const [name, setName] = useState("");
  const [nameError, setNameError] = useState<string | null>(null);
  const selected = choice || (segments.isSuccess && writable.length === 0 ? NEW : "");
  const pending = add.isPending || create.isPending;
  const count = props.contactIds.length;

  const apply = async () => {
    try {
      if (selected === NEW) {
        if (!name.trim()) {
          setNameError(t("nameRequired"));
          return;
        }
        const segment = await create.mutateAsync({
          name: name.trim(),
          type: "static",
          contactIds: props.contactIds,
        });
        toast.success(t("addedToSegment", { count: segment.memberCount, name: segment.name }));
        if (segment.memberCount < count)
          toast.warning(t("skippedContacts", { count: count - segment.memberCount }));
      } else {
        const segment = writable.find((item) => item.id === selected);
        if (!segment) return;
        const result = await add.mutateAsync({ segmentId: segment.id, contactIds: props.contactIds });
        toast.success(t("addedToSegment", { count: result.changed, name: segment.name }));
        if (result.changed < count) toast.warning(t("skippedContacts", { count: count - result.changed }));
      }
      setChoice("");
      setName("");
      props.onOpenChange(false);
    } catch (error) {
      toast.error(errorMessage(error));
    }
  };

  return (
    <Dialog open={props.open} onOpenChange={(open) => !pending && props.onOpenChange(open)}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("addToSegmentTitle", { count })}</DialogTitle>
          {segments.isSuccess && writable.length === 0 ? (
            <DialogDescription>{t("noStaticSegments")}</DialogDescription>
          ) : null}
        </DialogHeader>
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor={`${ids}-segment`}>{t("segment")}</FieldLabel>
            <Select value={selected} onValueChange={setChoice} disabled={segments.isPending}>
              <SelectTrigger id={`${ids}-segment`} className="w-full">
                <SelectValue placeholder={segments.isPending ? tc("loading") : t("chooseSegment")} />
              </SelectTrigger>
              <SelectContent>
                {writable.map((segment) => (
                  <SelectItem key={segment.id} value={segment.id}>
                    {segment.name}
                  </SelectItem>
                ))}
                <SelectItem value={NEW}>{t("newSegmentOption")}</SelectItem>
              </SelectContent>
            </Select>
          </Field>
          {selected === NEW ? (
            <Field data-invalid={nameError ? true : undefined}>
              <FieldLabel htmlFor={`${ids}-name`}>{t("newSegmentName")}</FieldLabel>
              <Input
                id={`${ids}-name`}
                value={name}
                maxLength={200}
                onChange={(event) => {
                  setName(event.target.value);
                  setNameError(null);
                }}
                aria-invalid={nameError ? true : undefined}
              />
              <FieldError errors={nameError ? [{ message: nameError }] : undefined} />
            </Field>
          ) : null}
        </FieldGroup>
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            onClick={() => props.onOpenChange(false)}
            disabled={pending}
          >
            {tc("cancel")}
          </Button>
          <Button type="button" onClick={() => void apply()} disabled={pending || !selected}>
            {pending ? <Spinner /> : null}
            {t("add")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** "Add to segment" for the contact list's bulk actions: an existing static segment or a new one. */
export function AddToSegmentButton({ contactIds }: { contactIds: string[] }) {
  const t = useT(segmentMessages);
  const isMember = useHasRole("member");
  const [open, setOpen] = useState(false);
  if (!isMember || contactIds.length === 0) return null;
  return (
    <>
      <Button type="button" variant="outline" size="sm" onClick={() => setOpen(true)}>
        <ListPlus />
        {t("addToSegment")}
      </Button>
      <AddToSegmentDialog contactIds={contactIds} open={open} onOpenChange={setOpen} />
    </>
  );
}
