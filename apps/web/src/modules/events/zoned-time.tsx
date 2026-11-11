import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { useT } from "@/i18n";
import { isoToZonedInput, zonedInputToIso } from "@/lib/records";
import { eventMessages } from "./messages";

/**
 * Event times are entered as wall-clock time in the event's time zone
 * (`YYYY-MM-DDTHH:mm`), independent of the browser's own zone. Converting
 * to an instant happens on save: a time skipped by a clock change is an
 * error, an hour that occurs twice resolves to one of its instants.
 */

export function toZonedInput(iso: string | null | undefined, timeZone: string): string {
  return isoToZonedInput(iso, timeZone);
}

export type ZonedResult = { iso: string | null } | { error: "missing" | "skipped" };

/** Wall time in a zone → ISO instant; empty input is null (or "missing" when required). */
export function fromZonedInput(local: string, timeZone: string, required = false): ZonedResult {
  if (!local.trim()) return required ? { error: "missing" } : { iso: null };
  const iso = zonedInputToIso(local, timeZone);
  return iso ? { iso } : { error: /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(local) ? "skipped" : "missing" };
}

/** The zone's UTC offset at a moment, e.g. "GMT+2". */
export function zoneOffset(timeZone: string, at: Date = new Date()): string {
  try {
    const parts = new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "shortOffset" }).formatToParts(
      at,
    );
    return parts.find((part) => part.type === "timeZoneName")?.value ?? timeZone;
  } catch {
    return timeZone;
  }
}

/** A date and time input in the event's time zone, with the zone shown below it. */
export function ZonedDateTimeField(props: {
  id: string;
  label: string;
  value: string;
  timeZone: string;
  onChange: (value: string) => void;
  error?: string;
  required?: boolean;
  disabled?: boolean;
  className?: string;
}) {
  const t = useT(eventMessages);
  const at = zonedInputToIso(props.value, props.timeZone);
  const offset = zoneOffset(props.timeZone, at ? new Date(at) : new Date());
  const hintId = `${props.id}-zone`;
  const errorId = `${props.id}-error`;
  return (
    <Field data-invalid={Boolean(props.error)} className={props.className}>
      <FieldLabel htmlFor={props.id}>
        {props.label}
        {props.required ? <span aria-hidden> *</span> : null}
      </FieldLabel>
      <Input
        id={props.id}
        type="datetime-local"
        value={props.value}
        required={props.required}
        disabled={props.disabled}
        aria-invalid={props.error ? true : undefined}
        aria-describedby={props.error ? `${hintId} ${errorId}` : hintId}
        onChange={(event) => props.onChange(event.target.value)}
      />
      <FieldDescription id={hintId}>{t("inZone", { zone: props.timeZone, offset })}</FieldDescription>
      {props.error ? <FieldError id={errorId}>{props.error}</FieldError> : null}
    </Field>
  );
}
