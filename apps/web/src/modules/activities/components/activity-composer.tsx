import { useId, useState, type FormEvent, type KeyboardEvent } from "react";
import { Phone, StickyNote } from "lucide-react";
import { toast } from "sonner";
import type { ManualActivityType } from "@crm/shared/api/activities";
import type { RecordType } from "@crm/shared/entities";
import { Button } from "@meldgrove/ui/button";
import { Input } from "@meldgrove/ui/input";
import { Textarea } from "@meldgrove/ui/textarea";
import { Field, FieldDescription, FieldError, FieldLabel } from "@meldgrove/ui/field";
import { ToggleGroup, ToggleGroupItem } from "@meldgrove/ui/toggle-group";
import { Spinner } from "@meldgrove/ui/spinner";
import { DateInput, dateErrorKey } from "@/components/records/field-input";
import { recordMessages } from "@/components/records/messages";
import { useMe } from "@/hooks/use-me";
import { ApiError, errorMessage } from "@/lib/api";
import { useT } from "@/i18n";
import { common } from "@/i18n/common";
import { useUnsavedChanges } from "@/lib/unsaved";
import { messages } from "../messages";
import { useCreateActivity } from "../api";
import { fromZonedInput, toZonedInput } from "../lib/zoned-time";

type FieldErrors = Record<string, string[] | undefined>;

/** Ctrl/⌘ + Enter sends the form from a text area. */
export function submitOnModEnter(event: KeyboardEvent<HTMLTextAreaElement>) {
  if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
    event.preventDefault();
    event.currentTarget.form?.requestSubmit();
  }
}

/** Adds a note or call to a record's timeline. Times are in the person's time zone. */
export function ActivityComposer(props: { entityType: RecordType; entityId: string }) {
  const t = useT(messages);
  const c = useT(common);
  const tr = useT(recordMessages);
  const timeZone = useMe().preferences.timeZone;
  const id = useId();
  const [type, setType] = useState<ManualActivityType>("note");
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [when, setWhen] = useState(() => toZonedInput(new Date(), timeZone));
  // Untouched, the entry gets the moment it is saved.
  const [whenChanged, setWhenChanged] = useState(false);
  const [errors, setErrors] = useState<FieldErrors>({});
  const create = useCreateActivity(props.entityType, props.entityId);
  useUnsavedChanges(Boolean(title.trim() || body.trim()), { inTab: true });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    // Ctrl/⌘ + Enter submits even while the button is disabled.
    if (create.isPending) return;
    if (!title.trim() && !body.trim()) {
      setErrors({ title: [t("contentRequired")] });
      return;
    }
    const problem = whenChanged ? dateErrorKey(when) : null;
    if (problem) {
      setErrors({ occurredAt: [tr(problem)] });
      return;
    }
    const occurredAt = whenChanged ? fromZonedInput(when, timeZone) : null;
    create.mutate(
      {
        entityType: props.entityType,
        entityId: props.entityId,
        type,
        title: title.trim() || null,
        body: body.trim() || null,
        ...(occurredAt ? { occurredAt: occurredAt.toISOString() } : {}),
      },
      {
        onSuccess: () => {
          toast.success(t("added"));
          setTitle("");
          setBody("");
          setWhen(toZonedInput(new Date(), timeZone));
          setWhenChanged(false);
          setErrors({});
        },
        onError: (error) => {
          setErrors(error instanceof ApiError && error.fields ? error.fields : {});
          toast.error(errorMessage(error));
        },
      },
    );
  };

  const errorId = (field: string) => (errors[field]?.length ? `${id}-${field}-error` : undefined);

  return (
    <form onSubmit={submit} className="bg-card space-y-3 rounded-lg border p-3" noValidate>
      <ToggleGroup
        type="single"
        value={type}
        onValueChange={(value) => value && setType(value as ManualActivityType)}
        variant="outline"
        size="sm"
        aria-label={t("entryType")}
      >
        <ToggleGroupItem value="note">
          <StickyNote aria-hidden />
          {t("type_note")}
        </ToggleGroupItem>
        <ToggleGroupItem value="call">
          <Phone aria-hidden />
          {t("type_call")}
        </ToggleGroupItem>
      </ToggleGroup>
      <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto]">
        <Field>
          <FieldLabel htmlFor={`${id}-title`}>
            {t("title")} <span className="text-muted-foreground font-normal">({c("optional")})</span>
          </FieldLabel>
          <Input
            id={`${id}-title`}
            value={title}
            maxLength={500}
            onChange={(event) => setTitle(event.target.value)}
            aria-invalid={errors.title?.length ? true : undefined}
            aria-describedby={errorId("title")}
          />
          {errors.title?.length ? <FieldError id={`${id}-title-error`}>{errors.title[0]}</FieldError> : null}
        </Field>
        <Field>
          <FieldLabel htmlFor={`${id}-when`}>{t("occurredAt")}</FieldLabel>
          <DateInput
            id={`${id}-when`}
            type="datetime-local"
            value={when}
            onChange={(next) => {
              setWhen(next);
              setWhenChanged(true);
            }}
            aria-invalid={errors.occurredAt?.length ? true : undefined}
            aria-describedby={`${id}-zone`}
          />
          <FieldDescription id={`${id}-zone`}>{t("timeZoneHint", { zone: timeZone })}</FieldDescription>
          {errors.occurredAt?.length ? <FieldError>{errors.occurredAt[0]}</FieldError> : null}
        </Field>
      </div>
      <Field>
        <FieldLabel htmlFor={`${id}-body`}>{t("text")}</FieldLabel>
        <Textarea
          id={`${id}-body`}
          value={body}
          rows={3}
          maxLength={50_000}
          placeholder={t("notePlaceholder")}
          onChange={(event) => setBody(event.target.value)}
          onKeyDown={submitOnModEnter}
          aria-invalid={errors.body?.length ? true : undefined}
          aria-describedby={errorId("body")}
        />
        {errors.body?.length ? <FieldError id={`${id}-body-error`}>{errors.body[0]}</FieldError> : null}
      </Field>
      <div className="flex justify-end">
        <Button type="submit" disabled={create.isPending}>
          {create.isPending ? <Spinner /> : null}
          {type === "note" ? t("addNote") : t("logCall")}
        </Button>
      </div>
    </form>
  );
}
