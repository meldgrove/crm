import { useState, type FormEvent, type ReactNode } from "react";
import { TEAM_COLORS, type CreateTeam } from "@crm/shared/api/teams";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ApiError, errorMessage } from "@/lib/api";
import { useT } from "@/i18n";
import { colorMessages, teamsMessages } from "../messages";
import { TeamDot } from "./team-dot";

const NONE = "none";

export type TeamValues = { name: string; description: string; color: string | null };

/** Name, description and color of a team. Renders its own submit area (`footer`). */
export function TeamForm(props: {
  id: string;
  initial: TeamValues;
  onSubmit: (values: CreateTeam) => Promise<unknown>;
  footer: (state: { pending: boolean; dirty: boolean; valid: boolean }) => ReactNode;
  disabled?: boolean;
}) {
  const t = useT(teamsMessages);
  const tColor = useT(colorMessages);
  const [values, setValues] = useState<TeamValues>(props.initial);
  const [fields, setFields] = useState<Record<string, string[]>>({});
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const dirty =
    values.name !== props.initial.name ||
    values.description !== props.initial.description ||
    values.color !== props.initial.color;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setPending(true);
    setFields({});
    setError(null);
    try {
      await props.onSubmit({
        name: values.name.trim(),
        description: values.description.trim() || null,
        color: (values.color as CreateTeam["color"]) ?? null,
      });
    } catch (cause) {
      if (cause instanceof ApiError && cause.fields) setFields(cause.fields);
      setError(errorMessage(cause));
    } finally {
      setPending(false);
    }
  };

  return (
    <form onSubmit={submit} noValidate>
      <FieldGroup>
        <Field data-invalid={Boolean(fields.name)}>
          <FieldLabel htmlFor={`${props.id}-name`}>{t("name")}</FieldLabel>
          <Input
            id={`${props.id}-name`}
            value={values.name}
            maxLength={100}
            disabled={props.disabled}
            aria-invalid={Boolean(fields.name)}
            onChange={(event) => setValues({ ...values, name: event.target.value })}
          />
          {fields.name ? <FieldError>{fields.name[0]}</FieldError> : null}
        </Field>
        <Field data-invalid={Boolean(fields.description)}>
          <FieldLabel htmlFor={`${props.id}-description`}>{t("descriptionLabel")}</FieldLabel>
          <Textarea
            id={`${props.id}-description`}
            value={values.description}
            rows={3}
            maxLength={2000}
            disabled={props.disabled}
            onChange={(event) => setValues({ ...values, description: event.target.value })}
          />
          {fields.description ? <FieldError>{fields.description[0]}</FieldError> : null}
        </Field>
        <Field>
          <FieldLabel htmlFor={`${props.id}-color`}>{t("color")}</FieldLabel>
          <Select
            value={values.color ?? NONE}
            disabled={props.disabled}
            onValueChange={(value) => setValues({ ...values, color: value === NONE ? null : value })}
          >
            <SelectTrigger id={`${props.id}-color`} className="w-full sm:w-56">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NONE}>
                <TeamDot color={null} />
                {t("noColor")}
              </SelectItem>
              {TEAM_COLORS.map((color) => (
                <SelectItem key={color} value={color}>
                  <TeamDot color={color} />
                  {tColor(color)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        {error && Object.keys(fields).length === 0 ? <FieldError>{error}</FieldError> : null}
        {props.footer({ pending, dirty, valid: values.name.trim().length > 0 })}
      </FieldGroup>
    </form>
  );
}
