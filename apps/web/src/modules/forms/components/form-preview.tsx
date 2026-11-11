import { useId } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useT } from "@/i18n";
import { messages } from "../messages";
import type { DraftField } from "../lib";

const INPUT_TYPES: Partial<Record<DraftField["type"], string>> = {
  short_text: "text",
  email: "email",
  phone: "tel",
  number: "number",
  date: "date",
};

function Required({ required }: { required: boolean }) {
  return required ? (
    <span className="text-destructive" aria-hidden>
      {" *"}
    </span>
  ) : null;
}

function PreviewField({ field, prefix }: { field: DraftField; prefix: string }) {
  const t = useT(messages);
  const id = `${prefix}-${field.id}`;
  const hint = field.description.trim() ? (
    <FieldDescription id={`${id}-hint`}>{field.description}</FieldDescription>
  ) : null;
  const describedBy = field.description.trim() ? `${id}-hint` : undefined;
  const label = field.label.trim() || t("question");
  const options = field.options.filter((option) => option.label.trim());

  if (field.type === "single_choice" || field.type === "multiple_choice") {
    return (
      <FieldSet aria-describedby={describedBy}>
        <FieldLegend variant="label" className="mb-1">
          {label}
          <Required required={field.required} />
        </FieldLegend>
        {hint}
        {field.type === "single_choice" ? (
          <RadioGroup>
            {options.map((option) => (
              <Field key={option.key} orientation="horizontal">
                <RadioGroupItem id={`${id}-${option.key}`} value={option.key} />
                <FieldLabel htmlFor={`${id}-${option.key}`} className="font-normal">
                  {option.label}
                </FieldLabel>
              </Field>
            ))}
          </RadioGroup>
        ) : (
          <div className="flex flex-col gap-3">
            {options.map((option) => (
              <Field key={option.key} orientation="horizontal">
                <Checkbox id={`${id}-${option.key}`} />
                <FieldLabel htmlFor={`${id}-${option.key}`} className="font-normal">
                  {option.label}
                </FieldLabel>
              </Field>
            ))}
          </div>
        )}
      </FieldSet>
    );
  }

  if (field.type === "checkbox") {
    return (
      <Field orientation="horizontal">
        <Checkbox id={id} aria-describedby={describedBy} />
        <div className="flex flex-col gap-1">
          <FieldLabel htmlFor={id} className="font-normal">
            {label}
            <Required required={field.required} />
          </FieldLabel>
          {hint}
        </div>
      </Field>
    );
  }

  return (
    <Field>
      <FieldLabel htmlFor={id}>
        {label}
        <Required required={field.required} />
      </FieldLabel>
      {hint}
      {field.type === "long_text" ? (
        <Textarea id={id} rows={4} aria-describedby={describedBy} />
      ) : field.type === "dropdown" ? (
        <Select>
          <SelectTrigger id={id} className="w-full" aria-describedby={describedBy}>
            <SelectValue placeholder={t("choose")} />
          </SelectTrigger>
          <SelectContent>
            {options.map((option) => (
              <SelectItem key={option.key} value={option.key}>
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : (
        <Input id={id} type={INPUT_TYPES[field.type] ?? "text"} aria-describedby={describedBy} />
      )}
    </Field>
  );
}

/** How the public page shows the questions (inputs work; nothing is sent). */
export function FormPreview(props: { title: string; description: string | null; fields: DraftField[] }) {
  const t = useT(messages);
  const prefix = useId();
  return (
    <section aria-label={t("preview")} className="bg-card flex flex-col gap-4 rounded-lg border p-4 sm:p-6">
      <div className="space-y-1">
        <h3 className="text-xl font-semibold break-words">{props.title}</h3>
        {props.description ? (
          <p className="text-muted-foreground text-sm whitespace-pre-line">{props.description}</p>
        ) : null}
      </div>
      <form onSubmit={(event) => event.preventDefault()} noValidate>
        <FieldGroup>
          {props.fields.map((field) => (
            <PreviewField key={field.id} field={field} prefix={prefix} />
          ))}
          <div>
            <Button type="submit" disabled>
              {t("submit")}
            </Button>
          </div>
        </FieldGroup>
      </form>
    </section>
  );
}
