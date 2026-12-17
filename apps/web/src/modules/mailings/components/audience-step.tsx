import { useId } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import { TriangleAlert, Users } from "lucide-react";
import { type MailingAudienceKind, type MailingAudiencePreview } from "@crm/shared/api/mailings";
import type { FieldDescriptor } from "@crm/shared/api/records";
import { Alert, AlertDescription } from "@meldgrove/ui/alert";
import { Badge } from "@meldgrove/ui/badge";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@meldgrove/ui/field";
import { RadioGroup, RadioGroupItem } from "@meldgrove/ui/radio-group";
import { Spinner } from "@meldgrove/ui/spinner";
import { FilterBuilder } from "@/components/records/filter-builder";
import { RecordMultiPicker, SearchCombobox } from "@/components/records/pickers";
import { useFormatter } from "@/hooks/use-me";
import { useT } from "@/i18n";
import { errorMessage } from "@/lib/api";
import { useSegment } from "@/modules/segments/api";
import { useSegmentChoices } from "@/modules/segments/use-segment-choices";
import type { AudienceDraft } from "../audience-draft";
import { mailingMessages } from "../messages";

const KINDS: MailingAudienceKind[] = ["segment", "filter", "contacts"];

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
        <p className="text-muted-foreground text-sm">{t("unreadableHint")}</p>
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

function SegmentField(props: { id: string; value: string | null; onChange: (id: string | null) => void }) {
  const t = useT(mailingMessages);
  const format = useFormatter();
  const { choices, empty, search } = useSegmentChoices();
  const option = (segment: { id: string; name: string; memberCount: number }) => ({
    id: segment.id,
    label: t("segmentOption", { name: segment.name, count: format.number(segment.memberCount) }),
  });
  const items = choices.map(option);
  const selected = items.find((item) => item.id === props.value);
  // A saved audience can be outside the current search results.
  const detail = useSegment(selected ? null : props.value);
  const fallback = detail.isSuccess ? option(detail.data) : null;
  return (
    <Field>
      <FieldLabel htmlFor={props.id}>{t("kind_segment")}</FieldLabel>
      <SearchCombobox
        {...search}
        id={props.id}
        value={selected ?? fallback}
        onChange={(next) => props.onChange(next?.id ?? null)}
        items={items}
      />
      {empty ? <FieldDescription>{t("noSegments")}</FieldDescription> : null}
    </Field>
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
  const ids = useId();
  const { value, onChange } = props;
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
          <SegmentField
            id={`${ids}-segment`}
            value={value.segmentId}
            onChange={(next) => set("segmentId", next)}
          />
        ) : null}

        {value.kind === "filter" ? (
          <FieldSet>
            <FieldLegend variant="label">{t("kind_filter")}</FieldLegend>
            <FilterBuilder
              fields={props.fields}
              value={value.filters}
              onChange={(next) => set("filters", next)}
              markUnfinished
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
