import { useId, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bell, Check, CalendarPlus } from "lucide-react";
import { toast } from "sonner";
import type {
  FollowUpRecord,
  RecordFollowUp as RecordFollowUpData,
  SaveFollowUp,
} from "@crm/shared/api/follow-ups";
import { Button } from "@meldgrove/ui/button";
import { Input } from "@meldgrove/ui/input";
import { Switch } from "@meldgrove/ui/switch";
import { Field, FieldLabel, FieldError } from "@meldgrove/ui/field";
import { ErrorState } from "@meldgrove/ui/states";
import { DraftConflict, useDraft } from "@/components/draft";
import { DateInput, dateErrorKey } from "@/components/records/field-input";
import { recordMessages } from "@/components/records/messages";
import { useFormatter } from "@/hooks/use-me";
import { useT } from "@/i18n";
import { api, errorMessage } from "@/lib/api";
import { loadFailed } from "@/lib/records";
import { messages } from "./messages";

type Props = FollowUpRecord & { canWrite: boolean; owner: string | null };

function useSaveFollowUp(path: string) {
  const t = useT(messages);
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: SaveFollowUp) => api.put(path, input),
    onSuccess: (_, input) => toast.success(t(input.value ? "saved" : "completed")),
    onError: (error) => toast.error(errorMessage(error)),
    onSettled: async () => {
      await Promise.all(
        ["follow-ups", "notifications"].map((key) => client.invalidateQueries({ queryKey: [key] })),
      );
    },
  });
}

function FollowUpForm(props: { path: string; saved: RecordFollowUpData; owner: string; onDone: () => void }) {
  const t = useT(messages);
  const tr = useT(recordMessages);
  const id = useId();
  const save = useSaveFollowUp(props.path);
  // The revision is part of the draft: the server takes a change only to the one it was made from.
  const draft = useDraft(props.saved, (saved = props.saved) => ({
    revision: saved.followUp?.revision ?? null,
    action: saved.followUp?.action ?? "",
    dueDate: saved.followUp?.dueDate ?? "",
    remind: saved.followUp?.remind ?? false,
  }));
  const { values, set, errors, setErrors, conflict } = draft;
  return (
    <form
      className="space-y-3 rounded-lg border p-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (conflict) return;
        const problem = dateErrorKey(values.dueDate);
        if (problem) return setErrors({ "value.dueDate": [tr(problem)] });
        const { revision, ...value } = values;
        void draft
          .save(async () => void (await save.mutateAsync({ revision, value })))
          .then(props.onDone, () => undefined);
      }}
    >
      <div className="grid gap-3 sm:grid-cols-[1fr_auto]">
        <Field>
          <FieldLabel htmlFor={id}>{t("next")}</FieldLabel>
          <Input
            id={id}
            required
            maxLength={500}
            value={values.action}
            onChange={(event) => set("action", event.target.value)}
          />
          <FieldError>{errors["value.action"]?.[0]}</FieldError>
        </Field>
        <Field>
          <FieldLabel htmlFor={id + "-date"}>{t("due")}</FieldLabel>
          <DateInput
            id={id + "-date"}
            required
            value={values.dueDate}
            onChange={(dueDate) => set("dueDate", dueDate)}
          />
          <FieldError>{errors["value.dueDate"]?.[0]}</FieldError>
        </Field>
      </div>
      <p className="text-muted-foreground text-sm">{t("owner", { name: props.owner })}</p>
      <label className="flex items-center gap-2 text-sm">
        <Switch checked={values.remind} onCheckedChange={(remind) => set("remind", remind)} />
        {t("remind")}
      </label>
      {conflict ? <DraftConflict onReload={draft.reload} /> : null}
      <div className="flex gap-2">
        <Button type="submit" disabled={conflict || !values.action.trim() || save.isPending}>
          {t("save")}
        </Button>
        <Button type="button" variant="outline" disabled={save.isPending} onClick={props.onDone}>
          {t("cancel")}
        </Button>
      </div>
    </form>
  );
}

export function RecordFollowUp({ entityType, entityId, canWrite, owner }: Props) {
  const t = useT(messages);
  const format = useFormatter();
  const path = `/follow-ups/${entityType}/${entityId}`;
  const query = useQuery({
    queryKey: ["follow-ups", entityType, entityId],
    queryFn: ({ signal }) => api.get<RecordFollowUpData>(path, undefined, signal),
    refetchInterval: 60000,
  });
  const [editing, setEditing] = useState(false);
  const save = useSaveFollowUp(path);
  if (query.isPending) return null;
  if (loadFailed(query)) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
  const item = query.data.followUp;
  if (!canWrite && !item) return null;
  if (editing && canWrite && owner)
    return <FollowUpForm path={path} saved={query.data} owner={owner} onDone={() => setEditing(false)} />;
  return (
    <section aria-label={t("next")} className="flex flex-wrap items-center gap-2">
      {item && (
        <div className="min-w-0 flex-1 basis-60 break-words">
          <p className="text-muted-foreground flex flex-wrap items-center gap-2 text-sm">
            {t("next")} · <time dateTime={item.dueDate}>{format.date(item.dueDate)}</time>
            {owner && <span>· {t("owner", { name: owner })}</span>}
            {owner && item.remind && (
              <span className="inline-flex items-center gap-1">
                <Bell className="size-3" />
                {t("active")}
              </span>
            )}
          </p>
          <p className="font-medium">{item.action}</p>
        </div>
      )}
      {canWrite &&
        (owner ? (
          <Button size="sm" variant="outline" disabled={save.isPending} onClick={() => setEditing(true)}>
            <CalendarPlus />
            {t(item ? "edit" : "add")}
          </Button>
        ) : (
          <p className="text-muted-foreground text-sm">{t("noOwner")}</p>
        ))}
      {item && canWrite && (
        <Button
          size="sm"
          disabled={save.isPending}
          onClick={() => save.mutate({ revision: item.revision, value: null })}
        >
          <Check />
          {t("done")}
        </Button>
      )}
    </section>
  );
}
