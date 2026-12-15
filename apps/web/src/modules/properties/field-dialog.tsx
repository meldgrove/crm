import { useEffect, useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  CUSTOM_FIELD_TYPES,
  hasOptions,
  isSearchableType,
  typeChangeKeepsValues,
  type CustomFieldDefinition,
  type CustomFieldType,
} from "@crm/shared/custom-fields";
import type { CustomFieldEntity } from "@crm/shared/entities";
import type { PropertyGroup } from "@crm/shared/api/metadata";
import type { CustomFieldInput } from "@crm/shared/api/records";
import { Alert, AlertDescription, AlertTitle } from "@meldgrove/ui/alert";
import { Button } from "@meldgrove/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@meldgrove/ui/dialog";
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
import { Input } from "@meldgrove/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@meldgrove/ui/select";
import { Spinner } from "@meldgrove/ui/spinner";
import { Switch } from "@meldgrove/ui/switch";
import { Textarea } from "@meldgrove/ui/textarea";
import { NumberInput } from "@/components/records/field-input";
import { recordMessages } from "@/components/records/messages";
import { useFormatter } from "@/hooks/use-me";
import { useT } from "@/i18n";
import { common } from "@/i18n/common";
import { ApiError, api, errorMessage } from "@/lib/api";
import { keyFromLabel, propertyKeys, usageQuery } from "./api";
import { draftOptions, optionProblems, OptionsEditor, type DraftOption } from "./options-editor";
import { propertyMessages } from "./messages";

const NO_GROUP = "__none__";

type Draft = {
  label: string;
  key: string;
  keyEdited: boolean;
  type: CustomFieldType;
  description: string;
  options: DraftOption[];
  min: number | null;
  max: number | null;
  maxLength: number | null;
  pattern: string;
  isRequired: boolean;
  isFilterable: boolean;
  isSearchable: boolean;
  isVisibleInTable: boolean;
  groupId: string | null;
};

function draftOf(field: CustomFieldDefinition | undefined, groupId: string | null): Draft {
  return {
    label: field?.label ?? "",
    key: field?.key ?? "",
    keyEdited: !!field,
    type: field?.type ?? "text",
    description: field?.description ?? "",
    options: draftOptions(field?.options ?? []),
    min: field?.validation.min ?? null,
    max: field?.validation.max ?? null,
    maxLength: field?.validation.maxLength ?? null,
    pattern: field?.validation.pattern ?? "",
    isRequired: field?.isRequired ?? false,
    isFilterable: field?.isFilterable ?? true,
    isSearchable: field?.isSearchable ?? false,
    isVisibleInTable: field?.isVisibleInTable ?? false,
    groupId: field ? field.groupId : groupId,
  };
}

/** The API body of a draft. Validation only holds what fits the type. */
export function fieldInputOf(draft: Draft): CustomFieldInput {
  const numeric = draft.type === "number" || draft.type === "currency";
  const textual = draft.type === "text" || draft.type === "textarea" || draft.type === "phone";
  const validation: CustomFieldInput["validation"] = {
    ...(numeric && draft.min !== null ? { min: draft.min } : {}),
    ...(numeric && draft.max !== null ? { max: draft.max } : {}),
    ...(textual && draft.maxLength ? { maxLength: Math.round(draft.maxLength) } : {}),
    ...(textual && draft.pattern.trim() ? { pattern: draft.pattern.trim() } : {}),
  };
  return {
    key: draft.key,
    label: draft.label.trim(),
    description: draft.description.trim() || null,
    type: draft.type,
    ...(hasOptions(draft.type)
      ? {
          options: draft.options.map(({ value, label, color, archived }) => ({
            value: value.trim(),
            label: label.trim(),
            color,
            archived,
          })),
        }
      : {}),
    validation,
    isRequired: draft.isRequired,
    isFilterable: draft.isFilterable,
    isSearchable: isSearchableType(draft.type) && draft.isSearchable,
    isVisibleInTable: draft.isVisibleInTable,
    groupId: draft.groupId,
  };
}

function TypeImpact({ field, type }: { field: CustomFieldDefinition; type: CustomFieldType }) {
  const t = useT(propertyMessages);
  const format = useFormatter();
  const usage = useQuery(usageQuery(field.id));
  if (usage.isPending) return <p className="text-muted-foreground text-sm">{t("usageLoading")}</p>;
  if (usage.isError) return null;
  const blocked = usage.data.recordCount > 0 && !typeChangeKeepsValues(field.type, type);
  return (
    <Alert variant={blocked ? "destructive" : "default"}>
      <AlertTitle>{t("usageTitle")}</AlertTitle>
      <AlertDescription>
        <p>
          {t("usageCounts", {
            records: format.number(usage.data.recordCount),
            views: format.number(usage.data.savedViews),
            segments: format.number(usage.data.segments),
            forms: format.number(usage.data.forms),
          })}
        </p>
        {blocked ? <p>{t("usageBlocked")}</p> : null}
      </AlertDescription>
    </Alert>
  );
}

export type FieldDialogProps = {
  entityType: CustomFieldEntity;
  /** Edit this field; create a new one when undefined. */
  field?: CustomFieldDefinition;
  /** The group of a new field. */
  defaultGroupId?: string | null;
  groups: PropertyGroup[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
};

/** Creates or edits a custom field (label, permanent key, type, options, validation, behavior, group). */
export function FieldDialog({
  entityType,
  field,
  defaultGroupId = null,
  groups,
  open,
  onOpenChange,
}: FieldDialogProps) {
  const t = useT(propertyMessages);
  const tc = useT(common);
  const tr = useT(recordMessages);
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<Draft>(() => draftOf(field, defaultGroupId));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pending, setPending] = useState(false);
  const usage = useQuery({
    ...usageQuery(field?.id ?? ""),
    enabled: !!field && open && draft.type !== field.type,
  });

  useEffect(() => {
    if (!open) return;
    setDraft(draftOf(field, defaultGroupId));
    setErrors({});
  }, [open, field, defaultGroupId]);

  const set = <K extends keyof Draft>(key: K, value: Draft[K]) =>
    setDraft((current) => ({ ...current, [key]: value }));
  const typeBlocked =
    !!field &&
    draft.type !== field.type &&
    (usage.data?.recordCount ?? 0) > 0 &&
    !typeChangeKeepsValues(field.type, draft.type);
  const optionIssues = hasOptions(draft.type) ? optionProblems(draft.options) : { byIndex: {} };
  const optionErrors = Object.fromEntries(
    Object.entries(errors)
      .map(([key, message]) => [/^options\.(\d+)/.exec(key)?.[1], message] as const)
      .filter((entry): entry is readonly [string, string] => entry[0] !== undefined)
      .map(([index, message]) => [Number(index), message]),
  );

  const numeric = draft.type === "number" || draft.type === "currency";
  const textual = draft.type === "text" || draft.type === "textarea" || draft.type === "phone";

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const local: Record<string, string> = {};
    if (!draft.label.trim()) local.label = tc("required");
    if (!field && !/^[a-z][a-z0-9_]*$/.test(draft.key)) local.key = t("keyInvalid");
    if (hasOptions(draft.type) && (optionIssues.list || Object.keys(optionIssues.byIndex).length))
      local.options = t("noOptions");
    for (const key of numeric ? (["min", "max"] as const) : textual ? (["maxLength"] as const) : [])
      if (Number.isNaN(draft[key])) local[`validation.${key}`] = tr("invalidNumber");
    if (Object.keys(local).length) {
      setErrors(local);
      return;
    }
    setPending(true);
    setErrors({});
    try {
      const body = fieldInputOf(draft);
      if (field) {
        const { key: _key, ...patch } = body;
        await api.patch(`/metadata/custom-fields/${field.id}`, patch);
      } else {
        await api.post(`/metadata/${entityType}/custom-fields`, body);
      }
      toast.success(field ? t("saved") : t("created"));
      await queryClient.invalidateQueries({ queryKey: propertyKeys.entity(entityType) });
      onOpenChange(false);
    } catch (error) {
      if (error instanceof ApiError && error.fields) {
        setErrors(
          Object.fromEntries(
            Object.entries(error.fields).map(([key, messages]) => [key, messages.join(" ")]),
          ),
        );
      }
      toast.error(errorMessage(error));
    } finally {
      setPending(false);
    }
  };

  const error = (key: string) =>
    errors[key] ? <FieldError id={`property-${key}-error`}>{errors[key]}</FieldError> : null;
  const toggle = (
    key: "isRequired" | "isFilterable" | "isSearchable" | "isVisibleInTable",
    label: string,
    hint: string,
    disabled = false,
  ) => (
    <Field orientation="horizontal">
      <Switch
        id={`property-${key}`}
        checked={draft[key] && !disabled}
        disabled={disabled}
        onCheckedChange={(checked) => set(key, checked)}
        aria-describedby={`property-${key}-hint`}
      />
      <FieldContent>
        <FieldLabel htmlFor={`property-${key}`}>{label}</FieldLabel>
        <FieldDescription id={`property-${key}-hint`}>{hint}</FieldDescription>
      </FieldContent>
    </Field>
  );

  return (
    <Dialog open={open} onOpenChange={(next) => !pending && onOpenChange(next)}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <form onSubmit={(event) => void submit(event)} noValidate className="flex min-w-0 flex-col gap-5">
          <DialogHeader>
            <DialogTitle>
              {field ? t("editPropertyTitle", { label: field.label }) : t("newPropertyTitle")}
            </DialogTitle>
          </DialogHeader>
          <FieldGroup>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field data-invalid={!!errors.label}>
                <FieldLabel htmlFor="property-label">{t("label")}</FieldLabel>
                <Input
                  id="property-label"
                  value={draft.label}
                  maxLength={200}
                  autoFocus
                  aria-invalid={errors.label ? true : undefined}
                  aria-describedby={errors.label ? "property-label-error" : undefined}
                  onChange={(event) =>
                    setDraft((current) => ({
                      ...current,
                      label: event.target.value,
                      ...(current.keyEdited ? {} : { key: keyFromLabel(event.target.value) }),
                    }))
                  }
                />
                {error("label")}
              </Field>
              <Field data-invalid={!!errors.key}>
                <FieldLabel htmlFor="property-key">{t("key")}</FieldLabel>
                <Input
                  id="property-key"
                  className="font-mono"
                  value={draft.key}
                  maxLength={64}
                  readOnly={!!field}
                  aria-invalid={errors.key ? true : undefined}
                  aria-describedby={errors.key ? "property-key-hint property-key-error" : "property-key-hint"}
                  onChange={(event) =>
                    setDraft((current) => ({ ...current, key: event.target.value, keyEdited: true }))
                  }
                />
                <FieldDescription id="property-key-hint">
                  {field ? t("keyPermanent") : t("keyHint")}
                </FieldDescription>
                {error("key")}
              </Field>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field data-invalid={!!errors.type}>
                <FieldLabel htmlFor="property-type">{t("type")}</FieldLabel>
                <Select value={draft.type} onValueChange={(type) => set("type", type as CustomFieldType)}>
                  <SelectTrigger id="property-type" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {CUSTOM_FIELD_TYPES.map((type) => (
                      <SelectItem key={type} value={type}>
                        {t(`type_${type}`)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {error("type")}
              </Field>
              <Field>
                <FieldLabel htmlFor="property-group">{t("group")}</FieldLabel>
                <Select
                  value={draft.groupId ?? NO_GROUP}
                  onValueChange={(id) => set("groupId", id === NO_GROUP ? null : id)}
                >
                  <SelectTrigger id="property-group" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NO_GROUP}>{t("noGroup")}</SelectItem>
                    {groups.map((group) => (
                      <SelectItem key={group.id} value={group.id}>
                        {group.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
            </div>
            {field && draft.type !== field.type ? <TypeImpact field={field} type={draft.type} /> : null}
            <Field>
              <FieldLabel htmlFor="property-description">{t("fieldDescription")}</FieldLabel>
              <Textarea
                id="property-description"
                rows={2}
                maxLength={1000}
                value={draft.description}
                aria-describedby="property-description-hint"
                onChange={(event) => set("description", event.target.value)}
              />
              <FieldDescription id="property-description-hint">{t("fieldDescriptionHint")}</FieldDescription>
            </Field>
            {hasOptions(draft.type) ? (
              <FieldSet>
                <FieldLegend>{t("options")}</FieldLegend>
                <OptionsEditor
                  options={draft.options}
                  onChange={(options) => set("options", options)}
                  errors={optionErrors}
                />
                {errors.options ? <FieldError>{errors.options}</FieldError> : null}
              </FieldSet>
            ) : null}
            {numeric || textual ? (
              <FieldSet>
                <FieldLegend>{t("validation")}</FieldLegend>
                <div className="grid gap-4 sm:grid-cols-2">
                  {numeric ? (
                    <>
                      <Field data-invalid={!!errors["validation.min"]}>
                        <FieldLabel htmlFor="property-min">{t("min")}</FieldLabel>
                        <NumberInput
                          id="property-min"
                          value={draft.min}
                          onChange={(value) => set("min", value)}
                        />
                        {error("validation.min")}
                      </Field>
                      <Field data-invalid={!!errors["validation.max"]}>
                        <FieldLabel htmlFor="property-max">{t("max")}</FieldLabel>
                        <NumberInput
                          id="property-max"
                          value={draft.max}
                          onChange={(value) => set("max", value)}
                        />
                        {error("validation.max")}
                      </Field>
                    </>
                  ) : (
                    <>
                      <Field data-invalid={!!errors["validation.maxLength"]}>
                        <FieldLabel htmlFor="property-maxLength">{t("maxLength")}</FieldLabel>
                        <NumberInput
                          id="property-maxLength"
                          value={draft.maxLength}
                          onChange={(value) => set("maxLength", value)}
                        />
                        {error("validation.maxLength")}
                      </Field>
                      <Field data-invalid={!!errors["validation.pattern"]}>
                        <FieldLabel htmlFor="property-pattern">{t("pattern")}</FieldLabel>
                        <Input
                          id="property-pattern"
                          className="font-mono"
                          value={draft.pattern}
                          maxLength={500}
                          onChange={(event) => set("pattern", event.target.value)}
                        />
                        {error("validation.pattern")}
                      </Field>
                    </>
                  )}
                </div>
              </FieldSet>
            ) : null}
            <FieldSet>
              <FieldLegend>{t("behavior")}</FieldLegend>
              <FieldGroup className="gap-4">
                {toggle("isRequired", t("required"), t("requiredHint"))}
                {toggle("isFilterable", t("filterable"), t("filterableHint"))}
                {toggle(
                  "isSearchable",
                  t("searchable"),
                  isSearchableType(draft.type) ? t("searchableHint") : t("searchableOnlyText"),
                  !isSearchableType(draft.type),
                )}
                {toggle("isVisibleInTable", t("inTable"), t("inTableHint"))}
              </FieldGroup>
            </FieldSet>
          </FieldGroup>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={pending}>
              {tc("cancel")}
            </Button>
            <Button type="submit" disabled={pending || typeBlocked}>
              {pending ? <Spinner /> : null}
              {tc("save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
