import { useMemo, useState, type FormEvent } from "react";
import { toast } from "sonner";
import {
  DATE_FORMATS,
  NUMBER_FORMATS,
  type DateFormat,
  type NumberFormat,
  type ResolvedPreferences,
} from "@crm/shared/preferences";
import { LOCALES, type Locale } from "@crm/shared/locales";
import { createFormatter } from "@crm/shared/format";
import { Button } from "@meldgrove/ui/button";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@meldgrove/ui/field";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@meldgrove/ui/select";
import { Spinner } from "@meldgrove/ui/spinner";
import { ApiError, errorMessage } from "@/lib/api";
import { useMe } from "@/hooks/use-me";
import { useT } from "@/i18n";
import { TimeZoneSelect } from "@/modules/admin/components/time-zone-select";
import { useUpdateMe } from "../api";
import { accountMessages } from "../messages";

const DATE_LABEL: Record<DateFormat, "dateIso" | "dateDayFirst" | "dateMonthFirst"> = {
  iso: "dateIso",
  "day-first": "dateDayFirst",
  "month-first": "dateMonthFirst",
};

/** A fixed moment for examples: 31 December, 2:30 pm UTC. */
const SAMPLE = new Date(Date.UTC(new Date().getUTCFullYear(), 11, 31, 14, 30));

/** What this form saves. Appearance has its own card, which saves a choice at once. */
type FormPreferences = Omit<ResolvedPreferences, "theme">;

/** Language, date and number formats and time zone, each with an example. */
export function PreferencesForm(props: { now?: Date }) {
  const t = useT(accountMessages);
  const me = useMe();
  const update = useUpdateMe();
  const [values, setValues] = useState<FormPreferences>(() => {
    const { locale, timeZone, dateFormat, numberFormat } = me.preferences;
    return { locale, timeZone, dateFormat, numberFormat };
  });
  const [fields, setFields] = useState<Record<string, string[]>>({});
  const [error, setError] = useState<string | null>(null);
  const sample = props.now ?? SAMPLE;
  const format = useMemo(() => createFormatter(values), [values]);
  const dirty = (Object.keys(values) as (keyof FormPreferences)[]).some(
    (key) => values[key] !== me.preferences[key],
  );

  const example = (dateFormat: DateFormat) => createFormatter({ ...values, dateFormat }).dateTime(sample);
  const numberExample = (numberFormat: NumberFormat) =>
    createFormatter({ ...values, numberFormat }).number(1234567.89, 2);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setFields({});
    setError(null);
    try {
      await update.mutateAsync({ preferences: values });
      toast.success(t("preferencesSaved"));
    } catch (cause) {
      if (cause instanceof ApiError && cause.fields) setFields(cause.fields);
      setError(errorMessage(cause));
    }
  };

  const timeZoneError = fields["preferences.timeZone"]?.[0];

  return (
    <form onSubmit={submit} noValidate className="max-w-xl">
      <FieldGroup>
        <FieldDescription>{t("preferencesHint")}</FieldDescription>
        <Field>
          <FieldLabel htmlFor="pref-locale">{t("language")}</FieldLabel>
          <Select
            value={values.locale}
            onValueChange={(locale) => setValues({ ...values, locale: locale as Locale })}
          >
            <SelectTrigger id="pref-locale" className="w-full sm:w-64">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {LOCALES.map((locale) => (
                <SelectItem key={locale} value={locale}>
                  {locale === "de" ? t("german") : t("english")}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <FieldDescription data-testid="locale-example">
            {t("example", { value: format.relative(new Date(sample.getTime() - 3 * 86_400_000), sample) })}
          </FieldDescription>
        </Field>
        <Field>
          <FieldLabel htmlFor="pref-date">{t("dateFormat")}</FieldLabel>
          <Select
            value={values.dateFormat}
            onValueChange={(dateFormat) => setValues({ ...values, dateFormat: dateFormat as DateFormat })}
          >
            <SelectTrigger id="pref-date" className="w-full sm:w-64">
              <SelectValue>{t(DATE_LABEL[values.dateFormat])}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              {DATE_FORMATS.map((dateFormat) => (
                <SelectItem key={dateFormat} value={dateFormat} textValue={t(DATE_LABEL[dateFormat])}>
                  <div className="grid">
                    <span>{t(DATE_LABEL[dateFormat])}</span>
                    <span className="text-muted-foreground text-xs">{example(dateFormat)}</span>
                  </div>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <FieldDescription data-testid="date-example">
            {t("example", { value: format.dateTime(sample) })}
          </FieldDescription>
        </Field>
        <Field>
          <FieldLabel htmlFor="pref-number">{t("numberFormat")}</FieldLabel>
          <Select
            value={values.numberFormat}
            onValueChange={(numberFormat) =>
              setValues({ ...values, numberFormat: numberFormat as NumberFormat })
            }
          >
            <SelectTrigger id="pref-number" className="w-full sm:w-64">
              <SelectValue>{numberExample(values.numberFormat)}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              {NUMBER_FORMATS.map((numberFormat) => (
                <SelectItem key={numberFormat} value={numberFormat}>
                  {numberExample(numberFormat)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <FieldDescription data-testid="number-example">
            {t("example", {
              value: `${format.number(1234567.89, 2)} · ${format.currency(1234.5, me.organization.defaultCurrency)}`,
            })}
          </FieldDescription>
        </Field>
        <Field data-invalid={Boolean(timeZoneError)}>
          <FieldLabel htmlFor="pref-zone">{t("timeZone")}</FieldLabel>
          <TimeZoneSelect
            id="pref-zone"
            value={values.timeZone}
            onChange={(timeZone) => setValues({ ...values, timeZone })}
            placeholder={t("searchTimeZone")}
            empty={t("noTimeZone")}
            invalid={Boolean(timeZoneError)}
          />
          <FieldDescription data-testid="zone-example">
            {t("example", { value: format.time(props.now ?? new Date()) })}
          </FieldDescription>
          {timeZoneError ? <FieldError>{timeZoneError}</FieldError> : null}
        </Field>
        {error && !timeZoneError ? <FieldError>{error}</FieldError> : null}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={!dirty || update.isPending}>
            {update.isPending ? <Spinner /> : null}
            {t("savePreferences")}
          </Button>
        </div>
      </FieldGroup>
    </form>
  );
}
