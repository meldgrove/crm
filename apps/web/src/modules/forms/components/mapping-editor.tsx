import { useMemo } from "react";
import {
  contactMappingIssues,
  type FormContactMode,
  type FormField,
  type MappingIssue,
} from "@crm/shared/api/forms";
import type { FieldDescriptor } from "@crm/shared/api/records";
import { Badge } from "@meldgrove/ui/badge";
import { FieldError } from "@meldgrove/ui/field";
import { Label } from "@meldgrove/ui/label";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@meldgrove/ui/select";
import { useT } from "@/i18n";
import { messages, type FormsT } from "../messages";
import { contactTargets, customTargetTypes, targetsFor } from "../lib";

const NONE = "__none";

export type MappingEditorProps = {
  contactMode: FormContactMode;
  /** The saved questions of the form. */
  fields: readonly Pick<FormField, "id" | "type" | "label" | "required">[];
  mapping: Record<string, string>;
  onChange: (mapping: Record<string, string>) => void;
  /** The contact field catalog (`GET /metadata/contact/fields`). */
  catalog: readonly FieldDescriptor[];
  /** Field errors of the last save (`contactMapping`, `contactMapping.<fieldId>`). */
  serverErrors?: Record<string, string[]>;
  disabled?: boolean;
};

/** Problems of a mapping as translated messages: for the whole mapping and per question. */
export function mappingMessages(issues: readonly MappingIssue[], t: FormsT) {
  const general: string[] = [];
  const byField: Record<string, string[]> = {};
  for (const issue of issues) {
    const message = t(`issue_${issue.code}`);
    if (issue.fieldId === null || issue.code === "email_optional") general.push(message);
    else (byField[issue.fieldId] ??= []).push(message);
  }
  return { general, byField };
}

/** The current problems of a mapping (empty when it can be saved). */
export function useMappingIssues(
  contactMode: FormContactMode,
  fields: MappingEditorProps["fields"],
  mapping: Record<string, string>,
  catalog: readonly FieldDescriptor[],
): MappingIssue[] {
  return useMemo(
    () => contactMappingIssues({ contactMode, fields, mapping }, customTargetTypes(catalog)),
    [contactMode, fields, mapping, catalog],
  );
}

/**
 * Which contact field each question fills when a submission creates a
 * contact. Only compatible fields are offered; a field another question
 * already fills can't be chosen twice. Shows what still blocks saving.
 */
export function MappingEditor(props: MappingEditorProps) {
  const t = useT(messages);
  const types = useMemo(() => customTargetTypes(props.catalog), [props.catalog]);
  const targets = useMemo(() => contactTargets(props.catalog, t), [props.catalog, t]);
  const issues = useMappingIssues(props.contactMode, props.fields, props.mapping, props.catalog);
  const local = mappingMessages(issues, t);
  const server = props.serverErrors ?? {};
  const general = [...new Set([...local.general, ...(server.contactMapping ?? [])])];

  if (props.fields.length === 0)
    return <p className="text-muted-foreground text-sm">{t("noQuestionsToMap")}</p>;

  // The first question to fill a target owns it; later ones are the duplicates.
  const usedBy = new Map<string, string>();
  for (const [fieldId, target] of Object.entries(props.mapping))
    if (!usedBy.has(target)) usedBy.set(target, fieldId);
  const set = (fieldId: string, target: string) => {
    const next = { ...props.mapping };
    if (target === NONE) delete next[fieldId];
    else next[fieldId] = target;
    props.onChange(next);
  };

  return (
    <div className="flex flex-col gap-3">
      {general.length ? (
        <div role="alert" className="border-destructive/50 text-destructive rounded-md border p-3 text-sm">
          <ul className="list-disc pl-4">
            {general.map((message) => (
              <li key={message}>{message}</li>
            ))}
          </ul>
        </div>
      ) : null}
      <ul className="divide-y rounded-md border">
        {props.fields.map((field) => {
          const id = `mapping-${field.id}`;
          const options = targetsFor(field.type, targets, types);
          const fieldErrors = [
            ...new Set([...(local.byField[field.id] ?? []), ...(server[`contactMapping.${field.id}`] ?? [])]),
          ];
          const core = options.filter((target) => !target.custom);
          const custom = options.filter((target) => target.custom);
          const item = (target: (typeof options)[number]) => {
            const owner = usedBy.get(target.key);
            const current = props.mapping[field.id] === target.key;
            const taken = owner !== undefined && owner !== field.id && !current;
            return (
              <SelectItem
                key={target.key}
                value={target.key}
                disabled={taken || (!target.writable && !current)}
              >
                {taken ? t("alreadyUsed", { target: target.label }) : target.label}
              </SelectItem>
            );
          };
          return (
            <li
              key={field.id}
              className="flex flex-col gap-2 p-3 sm:flex-row sm:items-start sm:justify-between"
            >
              <div className="min-w-0">
                <Label htmlFor={id} className="break-words">
                  {field.label}
                  {field.required ? <span aria-hidden> *</span> : null}
                </Label>
                <Badge variant="secondary" className="mt-1">
                  {t(`type_${field.type}`)}
                </Badge>
              </div>
              <div className="flex w-full flex-col gap-1 sm:w-64">
                {options.length === 0 ? (
                  <p className="text-muted-foreground text-sm">{t("cannotFill")}</p>
                ) : (
                  <Select
                    value={props.mapping[field.id] ?? NONE}
                    disabled={props.disabled}
                    onValueChange={(value) => set(field.id, value)}
                  >
                    <SelectTrigger
                      id={id}
                      className="w-full"
                      aria-label={t("contactFieldOf", { label: field.label })}
                      aria-invalid={fieldErrors.length ? true : undefined}
                      aria-describedby={fieldErrors.length ? `${id}-error` : undefined}
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={NONE}>{t("notUsed")}</SelectItem>
                      {core.length ? (
                        <SelectGroup>
                          <SelectLabel>{t("coreFields")}</SelectLabel>
                          {core.map(item)}
                        </SelectGroup>
                      ) : null}
                      {custom.length ? (
                        <SelectGroup>
                          <SelectLabel>{t("customFields")}</SelectLabel>
                          {custom.map(item)}
                        </SelectGroup>
                      ) : null}
                      {props.mapping[field.id] &&
                      !options.some((target) => target.key === props.mapping[field.id]) ? (
                        <SelectItem value={props.mapping[field.id]!}>{props.mapping[field.id]}</SelectItem>
                      ) : null}
                    </SelectContent>
                  </Select>
                )}
                {fieldErrors.length ? (
                  <FieldError id={`${id}-error`}>{fieldErrors.join(" ")}</FieldError>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
