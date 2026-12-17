import { useId, useState, type FormEvent } from "react";
import { ListPlus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@meldgrove/ui/button";
import {
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@meldgrove/ui/dialog";
import { Field, FieldError, FieldGroup, FieldLabel } from "@meldgrove/ui/field";
import { Input } from "@meldgrove/ui/input";
import { Spinner } from "@meldgrove/ui/spinner";
import { DraftDialog } from "@/components/draft";
import { SearchCombobox } from "@/components/records/pickers";
import { useFormatter, useHasRole } from "@/hooks/use-me";
import { useT } from "@/i18n";
import { common } from "@/i18n/common";
import { ApiError, errorMessage } from "@/lib/api";
import type { Ref } from "@/lib/records";
import { useUnsavedChanges } from "@/lib/unsaved";
import { useChangeMembers, useCreateSegment } from "./api";
import { segmentMessages } from "./messages";
import { useSegmentChoices } from "./use-segment-choices";

const NEW = "__new__";
type Selection = { contactIds: string[]; excludeIds?: string[] };

function AddToSegmentForm(props: Selection & { onDone: () => void }) {
  const t = useT(segmentMessages);
  const tc = useT(common);
  const format = useFormatter();
  const ids = useId();
  const { choices, empty, search, error } = useSegmentChoices({
    forAdding: true,
    excludeIds: props.excludeIds,
  });
  const change = useChangeMembers();
  const create = useCreateSegment();
  const [choice, setChoice] = useState<Ref | null>(null);
  const [name, setName] = useState("");
  const [nameError, setNameError] = useState<string | null>(null);
  const newOption = { id: NEW, label: t("newSegmentOption") };
  const selected = choice ?? (empty || name ? newOption : null);
  const pending = change.isPending || create.isPending;
  const count = props.contactIds.length;
  useUnsavedChanges(selected?.id === NEW && name !== "");

  const apply = async (event: FormEvent) => {
    event.preventDefault();
    if (!selected || pending) return;
    if (selected.id === NEW && !name.trim()) {
      setNameError(t("nameRequired"));
      return;
    }
    try {
      let added: number;
      let label: string;
      let skipped: boolean;
      if (selected.id === NEW) {
        const segment = await create.mutateAsync({
          name: name.trim(),
          type: "static",
          contactIds: props.contactIds,
        });
        added = segment.memberCount;
        label = segment.name;
        skipped = added < count;
      } else {
        const result = await change.mutateAsync({
          segmentId: selected.id,
          change: "add",
          contactIds: props.contactIds,
        });
        added = result.changed;
        label = selected.label;
        skipped = result.skipped.length > 0;
      }
      if (count === 1 && !added) {
        if (skipped) toast.warning(t("contactUnavailable"));
        else toast.info(t("alreadyAdded", { name: label }));
      } else {
        toast.success(t("addedToSegment", { count: format.number(added), name: label }));
        if (added < count) toast.warning(t("skippedContacts", { count: format.number(count - added) }));
      }
      props.onDone();
    } catch (error) {
      if (error instanceof ApiError && error.fields?.name) setNameError(error.fields.name.join(" "));
      toast.error(errorMessage(error));
    }
  };

  return (
    <form onSubmit={(event) => void apply(event)} className="grid gap-4" noValidate>
      <DialogHeader>
        <DialogTitle>{t("addToSegmentTitle", { count: format.number(count) })}</DialogTitle>
        {empty ? <DialogDescription>{t("noStaticSegments")}</DialogDescription> : null}
      </DialogHeader>
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor={`${ids}-segment`}>{t("segment")}</FieldLabel>
          <SearchCombobox
            {...search}
            id={`${ids}-segment`}
            value={selected}
            onChange={setChoice}
            disabled={pending}
            items={[
              ...(!search.query ? [newOption] : []),
              ...choices.map((item) => ({ id: item.id, label: item.name })),
            ]}
          />
          {error ? <FieldError>{errorMessage(error)}</FieldError> : null}
        </Field>
        {selected?.id === NEW ? (
          <Field data-invalid={nameError ? true : undefined}>
            <FieldLabel htmlFor={`${ids}-name`}>{t("newSegmentName")}</FieldLabel>
            <Input
              id={`${ids}-name`}
              value={name}
              disabled={pending}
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
        <DialogClose asChild>
          <Button type="button" variant="outline" disabled={pending}>
            {tc("cancel")}
          </Button>
        </DialogClose>
        <Button type="submit" disabled={pending || !selected}>
          {pending ? <Spinner /> : null}
          {t("add")}
        </Button>
      </DialogFooter>
    </form>
  );
}

/** Add from the contact overview or the contact list's bulk actions. */
export function AddToSegmentButton(props: Selection) {
  const t = useT(segmentMessages);
  const isMember = useHasRole("member");
  const [open, setOpen] = useState(false);
  if (!isMember || props.contactIds.length === 0) return null;
  return (
    <>
      <Button type="button" variant="outline" size="sm" onClick={() => setOpen(true)}>
        <ListPlus />
        {t("addToSegment")}
      </Button>
      <DraftDialog open={open} onClose={() => setOpen(false)}>
        <AddToSegmentForm {...props} onDone={() => setOpen(false)} />
      </DraftDialog>
    </>
  );
}
