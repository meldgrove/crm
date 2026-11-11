import { useId } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import { TriangleAlert, Users } from "lucide-react";
import {
  MAILING_EVENT_STATUSES,
  type MailingAudienceKind,
  type MailingAudiencePreview,
} from "@crm/shared/api/mailings";
import type { FieldDescriptor } from "@crm/shared/api/records";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { FilterBuilder } from "@/components/records/filter-builder";
import { RecordMultiPicker, RecordPicker } from "@/components/records/pickers";
import { useFormatter } from "@/hooks/use-me";
import { useT } from "@/i18n";
import { errorMessage } from "@/lib/api";
import { useSegments } from "@/modules/segments/api";
import type { AudienceDraft } from "../audience-draft";
import { mailingMessages } from "../messages";

const KINDS: MailingAudienceKind[] = ["segment", "event", "filter", "contacts"];

/** The live counts and warnings of the audience being edited. */
function AudienceSummary(props: { complete: boolean; preview: UseQueryResult<MailingAudiencePreview> }) {
  const t = useT(mailingMessages);
  const format = useFormatter();
  const { preview } = props;
  let content;
  if (!props.complete) {
    content = <p className="text-muted-foreground text-sm">{t("chooseAudience")}</p>;
  } else if (preview.isError) {
    content = (
      <Alert variant="destructive">
        <TriangleAlert />
        <AlertDescription>{errorMessage(preview.error)}</AlertDescription>
      </Alert>
    );
  } else if (!preview.data || preview.isFetching) {
    content = (
      <p className="text-muted-foreground flex items-center gap-2 text-sm">
        <Spinner />
        {t("counting")}
      </p>
    );
  } else {
    const data = preview.data;
    const warnings = [
      data.suppressed > 0 ? t("warnSuppressed", { count: format.number(data.suppressed) }) : null,
      data.withoutEmail > 0 ? t("warnWithoutEmail", { count: format.number(data.withoutEmail) }) : null,
      data.unreadable > 0 ? t("warnUnreadable", { count: format.number(data.unreadable) }) : null,
      data.duplicates > 0 ? t("warnDuplicates", { count: format.number(data.duplicates) }) : null,
    ].filter((warning): warning is string => warning !== null);
    content = (
      <div className="flex flex-col gap-3">
        <p className="text-2xl font-semibold">
          {data.recipients === 1
            ? t("recipientsLiveOne")
            : t("recipientsLive", { count: format.number(data.recipients) })}
        </p>
        {data.recipients === 0 ? <p className="text-sm">{t("recipientsNone")}</p> : null}
        {warnings.length > 0 ? (
          <Alert>
            <TriangleAlert />
            <AlertDescription>
              <ul className="list-disc pl-4">
                {warnings.map((warning) => (
                  <li key={warning}>{warning}</li>
                ))}
              </ul>
            </AlertDescription>
          </Alert>
        ) : null}
        {data.sample.length > 0 ? (
          <div className="flex flex-col gap-1">
            <h3 className="text-sm font-medium">{t("firstRecipients")}</h3>
            <ul className="text-sm">
              {data.sample.map((recipient) => (
                <li key={recipient.contactId} className="flex min-w-0 flex-wrap items-center gap-x-2">
                  <span className="truncate">{recipient.name}</span>
                  <span className="text-muted-foreground truncate">{recipient.email}</span>
                  {recipient.suppressed ? <Badge variant="outline">{t("suppressedMark")}</Badge> : null}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
    );
  }
  return (
    <section aria-live="polite" aria-label={t("recipients")} className="bg-muted/40 rounded-md border p-4">
      {content}
    </section>
  );
}

/** Step 2: who receives the mailing, with live counts and warnings. */
export function AudienceStep(props: {
  value: AudienceDraft;
  onChange: (value: AudienceDraft) => void;
  fields: FieldDescriptor[];
  complete: boolean;
  preview: UseQueryResult<MailingAudiencePreview>;
  error?: string | null;
}) {
  const t = useT(mailingMessages);
  const format = useFormatter();
  const ids = useId();
  const { value, onChange } = props;
  const segments = useSegments({ pageSize: 200 }, value.kind === "segment");
  const set = <K extends keyof AudienceDraft>(key: K, next: AudienceDraft[K]) =>
    onChange({ ...value, [key]: next });

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
      <FieldGroup>
        <FieldSet>
          <FieldLegend variant="label">{t("audienceKind")}</FieldLegend>
          <RadioGroup
            value={value.kind ?? ""}
            onValueChange={(next) => set("kind", next as MailingAudienceKind)}
            className="grid gap-2 sm:grid-cols-2"
          >
            {KINDS.map((kind) => (
              <FieldLabel key={kind} htmlFor={`${ids}-kind-${kind}`}>
                <Field orientation="horizontal">
                  <RadioGroupItem
                    value={kind}
                    id={`${ids}-kind-${kind}`}
                    aria-labelledby={`${ids}-kind-${kind}-label`}
                    aria-describedby={`${ids}-kind-${kind}-hint`}
                  />
                  <FieldContent>
                    <span id={`${ids}-kind-${kind}-label`} className="font-medium">
                      {t(`kind_${kind}`)}
                    </span>
                    <FieldDescription id={`${ids}-kind-${kind}-hint`}>
                      {t(`kindHint_${kind}`)}
                    </FieldDescription>
                  </FieldContent>
                </Field>
              </FieldLabel>
            ))}
          </RadioGroup>
        </FieldSet>

        {value.kind === "segment" ? (
          <Field>
            <FieldLabel htmlFor={`${ids}-segment`}>{t("kind_segment")}</FieldLabel>
            <Select value={value.segmentId ?? ""} onValueChange={(next) => set("segmentId", next)}>
              <SelectTrigger id={`${ids}-segment`} className="w-full">
                <SelectValue placeholder={t("chooseSegment")} />
              </SelectTrigger>
              <SelectContent>
                {(segments.data?.items ?? []).map((segment) => (
                  <SelectItem key={segment.id} value={segment.id}>
                    {t("segmentOption", { name: segment.name, count: format.number(segment.memberCount) })}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {segments.isSuccess && segments.data.items.length === 0 ? (
              <FieldDescription>{t("noSegments")}</FieldDescription>
            ) : null}
          </Field>
        ) : null}

        {value.kind === "event" ? (
          <>
            <Field>
              <FieldLabel htmlFor={`${ids}-event`}>{t("event")}</FieldLabel>
              <RecordPicker
                id={`${ids}-event`}
                entityType="event"
                value={value.event}
                onChange={(ref) => set("event", ref)}
                placeholder={t("chooseEvent")}
              />
            </Field>
            <FieldSet>
              <FieldLegend variant="label">{t("registrationStatuses")}</FieldLegend>
              <div className="grid gap-2 sm:grid-cols-2">
                {MAILING_EVENT_STATUSES.map((status) => (
                  <Field key={status} orientation="horizontal">
                    <Checkbox
                      id={`${ids}-status-${status}`}
                      checked={value.statuses.includes(status)}
                      onCheckedChange={(checked) =>
                        set(
                          "statuses",
                          checked
                            ? [...value.statuses, status]
                            : value.statuses.filter((current) => current !== status),
                        )
                      }
                    />
                    <FieldLabel htmlFor={`${ids}-status-${status}`} className="font-normal">
                      {t(`registration_${status}`)}
                    </FieldLabel>
                  </Field>
                ))}
              </div>
            </FieldSet>
          </>
        ) : null}

        {value.kind === "filter" ? (
          <FieldSet>
            <FieldLegend variant="label">{t("kind_filter")}</FieldLegend>
            <FilterBuilder
              fields={props.fields}
              value={value.filters}
              onChange={(next) => set("filters", next)}
            />
          </FieldSet>
        ) : null}

        {value.kind === "contacts" ? (
          <Field>
            <FieldLabel htmlFor={`${ids}-contacts`}>{t("contacts")}</FieldLabel>
            <RecordMultiPicker
              id={`${ids}-contacts`}
              entityType="contact"
              value={value.contactIds}
              onChange={(next) => set("contactIds", next)}
            />
          </Field>
        ) : null}
        {props.error ? <FieldError errors={[{ message: props.error }]} /> : null}
      </FieldGroup>
      <div className="flex flex-col gap-2">
        <h2 className="flex items-center gap-2 text-sm font-medium">
          <Users className="size-4" aria-hidden />
          {t("recipients")}
        </h2>
        <AudienceSummary complete={props.complete} preview={props.preview} />
      </div>
    </div>
  );
}
