import { useId, useState } from "react";
import type { ReviewPage } from "@crm/shared/api/attendance";
import { Button } from "@meldgrove/ui/button";
import { Input } from "@meldgrove/ui/input";
import { Field, FieldLabel, FieldError } from "@meldgrove/ui/field";
import { ErrorState, LoadingState } from "@meldgrove/ui/states";
import { RecordPicker } from "@/components/records/pickers";
import type { Ref } from "@/lib/records";
import { ApiError } from "@/lib/api";
import { loadFailed } from "@/lib/records";
import { useT } from "@/i18n";
import { messages } from "./messages";
import { useDecision, useQueue, useReopen } from "./api";

function Match({ item }: { item: ReviewPage["items"][number] }) {
  const t = useT(messages);
  const id = useId();
  const decide = useDecision(item.id);
  const [contact, setContact] = useState<Ref | null>(null);
  const [firstName, setFirst] = useState("");
  const [lastName, setLast] = useState("");
  const fields = decide.error instanceof ApiError ? decide.error.fields : undefined;
  const version = item.version;
  return (
    <section className="grid gap-3 rounded-lg border p-3">
      <div>
        <p className="break-all font-medium">{item.email ?? t("missing")}</p>
        <p className="text-muted-foreground break-all font-mono text-xs">{item.participantRef}</p>
      </div>
      <div className="grid items-end gap-2 sm:grid-cols-[minmax(0,1fr)_auto]">
        <Field>
          <FieldLabel htmlFor={id}>{t("contact")}</FieldLabel>
          <RecordPicker id={id} entityType="contact" value={contact} onChange={setContact} />
        </Field>
        <Button
          disabled={!contact || decide.isPending}
          onClick={() => contact && decide.mutate({ action: "link", version, contactId: contact.id })}
        >
          {t("link")}
        </Button>
      </div>
      <details>
        <summary className="cursor-pointer text-sm font-medium">{t("create")}</summary>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            decide.mutate({ action: "create", version, firstName, lastName });
          }}
          className="mt-2 grid items-end gap-2 sm:grid-cols-[1fr_1fr_auto]"
        >
          <Field>
            <FieldLabel htmlFor={id + "first"}>{t("first")}</FieldLabel>
            <Input
              id={id + "first"}
              value={firstName}
              maxLength={200}
              onChange={(e) => setFirst(e.target.value)}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor={id + "last"}>{t("last")}</FieldLabel>
            <Input
              id={id + "last"}
              value={lastName}
              maxLength={200}
              onChange={(e) => setLast(e.target.value)}
            />
          </Field>
          <Button disabled={decide.isPending || !(firstName.trim() || lastName.trim())}>{t("create")}</Button>
        </form>
      </details>
      <FieldError>
        {Object.values(fields ?? {})
          .flat()
          .join(" ")}
      </FieldError>
      <Button
        className="justify-self-start"
        variant="outline"
        disabled={decide.isPending}
        onClick={() => decide.mutate({ action: "dismiss", version })}
      >
        {t("dismiss")}
      </Button>
    </section>
  );
}
export function Review({ occurrenceId }: { occurrenceId: string }) {
  const t = useT(messages);
  const [after, setAfter] = useState<string>();
  const query = useQueue(occurrenceId, after);
  if (query.isPending) return <LoadingState />;
  if (loadFailed(query)) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
  return (
    <div className="grid min-w-0 gap-3">
      <h3 className="font-medium">{t("privateReview")}</h3>
      <p className="text-muted-foreground text-sm">{t("reviewHelp")}</p>
      {query.data.items.map((item) => (
        <Match key={item.id + "-" + item.version} item={item} />
      ))}
      {!query.data.items.length ? <p>{t("emptyQueue")}</p> : null}
      <div className="flex flex-wrap gap-2">
        {after ? (
          <Button variant="outline" onClick={() => setAfter(undefined)}>
            {t("firstPage")}
          </Button>
        ) : null}
        {query.data.next ? (
          <Button variant="outline" onClick={() => setAfter(query.data.next ?? undefined)}>
            {t("next")}
          </Button>
        ) : null}
      </div>
    </div>
  );
}

export function CorrectLink({ occurrenceId }: { occurrenceId: string }) {
  const t = useT(messages);
  const [contact, setContact] = useState<Ref | null>(null);
  const reopen = useReopen(occurrenceId);
  return (
    <details>
      <summary className="cursor-pointer text-sm font-medium">{t("correct")}</summary>
      <p className="text-muted-foreground mt-2 text-sm">{t("correctHelp")}</p>
      <div className="mt-2 flex min-w-0 flex-wrap gap-2">
        <RecordPicker aria-label={t("contact")} entityType="contact" value={contact} onChange={setContact} />
        <Button
          variant="outline"
          disabled={!contact || reopen.isPending}
          onClick={() => contact && reopen.mutate(contact.id, { onSuccess: () => setContact(null) })}
        >
          {t("reopen")}
        </Button>
      </div>
    </details>
  );
}
