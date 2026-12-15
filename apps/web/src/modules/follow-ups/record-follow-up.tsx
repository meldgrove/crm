import { useId, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bell, Check, CalendarPlus } from "lucide-react";
import { toast } from "sonner";
import type { FollowUpRecord, RecordFollowUp, SaveFollowUp } from "@crm/shared/api/follow-ups";
import { Button } from "@meldgrove/ui/button";
import { Input } from "@meldgrove/ui/input";
import { Switch } from "@meldgrove/ui/switch";
import { Field, FieldLabel, FieldError } from "@meldgrove/ui/field";
import { ErrorState } from "@meldgrove/ui/states";
import { DateInput, dateErrorKey } from "@/components/records/field-input";
import { recordMessages } from "@/components/records/messages";
import { useFormatter } from "@/hooks/use-me";
import { useT } from "@/i18n";
import { api, ApiError, errorMessage } from "@/lib/api";
import { loadFailed } from "@/lib/records";
import { messages } from "./messages";

type Props = FollowUpRecord & { canWrite: boolean; owner: string | null };

export function RecordFollowUp({ entityType, entityId, canWrite, owner }: Props) {
  const t = useT(messages);
  const tr = useT(recordMessages);
  const format = useFormatter();
  const id = useId();
  const client = useQueryClient();
  const path = `/follow-ups/${entityType}/${entityId}`;
  const query = useQuery({
    queryKey: ["follow-ups", entityType, entityId],
    queryFn: ({ signal }) => api.get<RecordFollowUp>(path, undefined, signal),
    refetchInterval: 60000,
  });
  // Keep the original revision while editing, even if a background refetch sees a change.
  const [draft, setDraft] = useState<
    (NonNullable<SaveFollowUp["value"]> & { revision: string | null }) | null
  >(null);
  const [dateError, setDateError] = useState<ReturnType<typeof dateErrorKey>>(null);
  const save = useMutation({
    mutationFn: (input: SaveFollowUp) => api.put(path, input),
    onSuccess: (_, input) => {
      setDraft(null);
      toast.success(t(input.value ? "saved" : "completed"));
    },
    onError: (error) => toast.error(errorMessage(error)),
    onSettled: async () => {
      await Promise.all(
        ["follow-ups", "notifications"].map((key) => client.invalidateQueries({ queryKey: [key] })),
      );
    },
  });
  if (query.isPending) return null;
  if (loadFailed(query)) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
  const item = query.data.followUp;
  if (!canWrite && !item) return null;
  const fields = save.error instanceof ApiError ? save.error.fields : undefined;
  const changed = draft !== null && draft.revision !== (item?.revision ?? null);
  if (draft && canWrite && owner)
    return (
      <form
        className="space-y-3 rounded-lg border p-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (changed) return;
          const problem = dateErrorKey(draft.dueDate);
          setDateError(problem);
          if (problem) return;
          const { revision, ...value } = draft;
          save.mutate({ revision, value });
        }}
      >
        <div className="grid gap-3 sm:grid-cols-[1fr_auto]">
          <Field>
            <FieldLabel htmlFor={id}>{t("next")}</FieldLabel>
            <Input
              id={id}
              required
              maxLength={500}
              value={draft.action}
              onChange={(event) => setDraft({ ...draft, action: event.target.value })}
            />
            <FieldError>{fields?.["value.action"]?.[0]}</FieldError>
          </Field>
          <Field>
            <FieldLabel htmlFor={id + "-date"}>{t("due")}</FieldLabel>
            <DateInput
              id={id + "-date"}
              required
              value={draft.dueDate}
              onChange={(dueDate) => setDraft({ ...draft, dueDate })}
            />
            <FieldError>{dateError ? tr(dateError) : fields?.["value.dueDate"]?.[0]}</FieldError>
          </Field>
        </div>
        <p className="text-muted-foreground text-sm">{t("owner", { name: owner })}</p>
        <label className="flex items-center gap-2 text-sm">
          <Switch checked={draft.remind} onCheckedChange={(remind) => setDraft({ ...draft, remind })} />
          {t("remind")}
        </label>
        {changed && (
          <p role="alert" className="text-sm">
            {t("changed")}
          </p>
        )}
        <div className="flex gap-2">
          <Button type="submit" disabled={changed || !draft.action.trim() || save.isPending}>
            {t("save")}
          </Button>
          <Button type="button" variant="outline" disabled={save.isPending} onClick={() => setDraft(null)}>
            {t("cancel")}
          </Button>
        </div>
      </form>
    );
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
          <Button
            size="sm"
            variant="outline"
            disabled={save.isPending}
            onClick={() => {
              save.reset();
              setDateError(null);
              setDraft(item ?? { revision: null, action: "", dueDate: "", remind: false });
            }}
          >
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
