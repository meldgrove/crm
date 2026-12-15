import { useEffect, useId, useMemo, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { formSlugSchema, type Form, type FormContactMode, type FormPatch } from "@crm/shared/api/forms";
import { LOCALES, type Locale } from "@crm/shared/locales";
import { levelAtLeast } from "@crm/shared/roles";
import { Button } from "@meldgrove/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@meldgrove/ui/card";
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
import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupText } from "@meldgrove/ui/input-group";
import { RadioGroup, RadioGroupItem } from "@meldgrove/ui/radio-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@meldgrove/ui/select";
import { Spinner } from "@meldgrove/ui/spinner";
import { Switch } from "@meldgrove/ui/switch";
import { Textarea } from "@meldgrove/ui/textarea";
import { ErrorState, LoadingState } from "@meldgrove/ui/states";
import { useFieldCatalog } from "@/components/records/hooks";
import { TeamPicker, UserPicker } from "@/components/records/pickers";
import { TagInput } from "@/components/records/tag-input";
import { useT } from "@/i18n";
import { common } from "@/i18n/common";
import { ApiError, errorMessage } from "@/lib/api";
import type { Ref } from "@/lib/records";
import { loadFailed } from "@/lib/records";
import { useUnsavedChanges } from "@/lib/unsaved";
import { useUpdateForm } from "../api";
import { messages } from "../messages";
import { publicBase } from "../lib";
import { MappingEditor, useMappingIssues } from "./mapping-editor";

type Values = {
  title: string;
  description: string;
  slug: string;
  locale: Locale;
  successMessage: string;
  captcha: boolean;
  contactMode: FormContactMode;
  contactMapping: Record<string, string>;
  contactTags: string[];
  owner: Ref | null;
  team: Ref | null;
};

function valuesOf(form: Form): Values {
  return {
    title: form.title,
    description: form.description ?? "",
    slug: form.slug,
    locale: form.locale,
    successMessage: form.successMessage ?? "",
    captcha: form.captcha,
    contactMode: form.contactMode,
    contactMapping: form.contactMapping,
    contactTags: form.contactTags,
    owner: form.owner,
    team: form.team,
  };
}

/** The changed values as a PATCH body. */
export function settingsPatch(before: Values, after: Values): FormPatch {
  const patch: FormPatch = {};
  if (after.title.trim() !== before.title) patch.title = after.title.trim();
  if (after.description.trim() !== before.description) patch.description = after.description.trim() || null;
  if (after.slug.trim() !== before.slug) patch.slug = after.slug.trim();
  if (after.locale !== before.locale) patch.locale = after.locale;
  if (after.successMessage.trim() !== before.successMessage)
    patch.successMessage = after.successMessage.trim() || null;
  if (after.captcha !== before.captcha) patch.captcha = after.captcha;
  if (after.contactMode !== before.contactMode) patch.contactMode = after.contactMode;
  if (JSON.stringify(after.contactMapping) !== JSON.stringify(before.contactMapping))
    patch.contactMapping = after.contactMapping;
  if (JSON.stringify(after.contactTags) !== JSON.stringify(before.contactTags))
    patch.contactTags = after.contactTags;
  if ((after.owner?.id ?? null) !== (before.owner?.id ?? null)) patch.ownerId = after.owner?.id ?? null;
  if ((after.team?.id ?? null) !== (before.team?.id ?? null)) patch.teamId = after.team?.id ?? null;
  return patch;
}

/** The Settings tab: wording, address, language, security check, contacts, owner and team. */
export function SettingsTab({ form, canWrite }: { form: Form; canWrite: boolean }) {
  const t = useT(messages);
  const tc = useT(common);
  const id = useId();
  const update = useUpdateForm(form.id);
  const catalog = useFieldCatalog("contact");
  const saved = useMemo(() => valuesOf(form), [form]);
  const [values, setValues] = useState<Values>(saved);
  const [baseline, setBaseline] = useState<Values>(saved);
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const patch = settingsPatch(baseline, values);
  const dirty = Object.keys(patch).length > 0;
  useUnsavedChanges(dirty);
  const canManage = canWrite && levelAtLeast(form.access, "manage");
  const issues = useMappingIssues(
    values.contactMode,
    form.fields,
    values.contactMapping,
    catalog.data?.fields ?? [],
  );

  useEffect(() => {
    if (JSON.stringify(saved) !== JSON.stringify(baseline) && !dirty) {
      setValues(saved);
      setBaseline(saved);
    }
  }, [saved, baseline, dirty]);

  const set = <K extends keyof Values>(key: K, value: Values[K]) =>
    setValues((current) => ({ ...current, [key]: value }));
  const error = (key: string) => errors[key]?.join(" ");
  const fieldProps = (key: string) => ({
    id: `${id}-${key}`,
    disabled: !canWrite,
    "aria-invalid": error(key) ? true : undefined,
    "aria-describedby": error(key) ? `${id}-${key}-error` : undefined,
  });
  const errorText = (key: string) =>
    error(key) ? <FieldError id={`${id}-${key}-error`}>{error(key)}</FieldError> : null;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const local: Record<string, string[]> = {};
    if (!values.title.trim()) local.title = [t("titleRequired")];
    if (!formSlugSchema.safeParse(values.slug).success) local.slug = [t("slugInvalid")];
    if (Object.keys(local).length || (values.contactMode === "contact" && issues.length)) {
      setErrors(local);
      const first = Object.keys(local)[0];
      document.getElementById(first ? `${id}-${first}` : `${id}-contacts`)?.focus();
      return;
    }
    setErrors({});
    try {
      const result = await update.mutateAsync(patch);
      const next = valuesOf(result);
      setValues(next);
      setBaseline(next);
      toast.success(t("savedSettings"));
    } catch (failure) {
      if (failure instanceof ApiError && failure.fields) setErrors(failure.fields);
      toast.error(errorMessage(failure));
    }
  };

  return (
    <form onSubmit={(event) => void submit(event)} noValidate className="flex max-w-3xl flex-col gap-6">
      <Card>
        <CardHeader>
          <CardTitle>
            <h2>{t("general")}</h2>
          </CardTitle>
        </CardHeader>
        <CardContent>
          <FieldGroup>
            <Field data-invalid={!!error("title")}>
              <FieldLabel htmlFor={`${id}-title`}>{t("formTitle")}</FieldLabel>
              <Input
                {...fieldProps("title")}
                value={values.title}
                maxLength={200}
                required
                onChange={(event) => set("title", event.target.value)}
              />
              {errorText("title")}
            </Field>
            <Field data-invalid={!!error("description")}>
              <FieldLabel htmlFor={`${id}-description`}>{t("formDescription")}</FieldLabel>
              <Textarea
                {...fieldProps("description")}
                value={values.description}
                rows={3}
                maxLength={5000}
                onChange={(event) => set("description", event.target.value)}
              />
              <FieldDescription>{t("descriptionHint")}</FieldDescription>
              {errorText("description")}
            </Field>
            <Field data-invalid={!!error("slug")}>
              <FieldLabel htmlFor={`${id}-slug`}>{t("address")}</FieldLabel>
              <InputGroup>
                <InputGroupAddon className="hidden max-w-[50%] sm:flex">
                  <InputGroupText className="truncate">
                    {publicBase(form.publicUrl, form.slug)}
                  </InputGroupText>
                </InputGroupAddon>
                <InputGroupInput
                  {...fieldProps("slug")}
                  value={values.slug}
                  maxLength={80}
                  autoCapitalize="none"
                  spellCheck={false}
                  aria-describedby={[`${id}-slug-hint`, error("slug") ? `${id}-slug-error` : null]
                    .filter(Boolean)
                    .join(" ")}
                  onChange={(event) => set("slug", event.target.value.toLowerCase())}
                />
              </InputGroup>
              <FieldDescription id={`${id}-slug-hint`}>{t("addressHint")}</FieldDescription>
              {errorText("slug")}
            </Field>
            <Field>
              <FieldLabel htmlFor={`${id}-locale`}>{t("language")}</FieldLabel>
              <Select
                value={values.locale}
                disabled={!canWrite}
                onValueChange={(locale) => set("locale", locale as Locale)}
              >
                <SelectTrigger
                  id={`${id}-locale`}
                  className="w-full sm:w-60"
                  aria-describedby={`${id}-locale-hint`}
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {LOCALES.map((locale) => (
                    <SelectItem key={locale} value={locale}>
                      {t(`locale_${locale}`)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <FieldDescription id={`${id}-locale-hint`}>{t("languageHint")}</FieldDescription>
            </Field>
            <Field data-invalid={!!error("successMessage")}>
              <FieldLabel htmlFor={`${id}-successMessage`}>{t("successMessage")}</FieldLabel>
              <Textarea
                {...fieldProps("successMessage")}
                value={values.successMessage}
                rows={3}
                maxLength={2000}
                onChange={(event) => set("successMessage", event.target.value)}
              />
              <FieldDescription>{t("successMessageHint")}</FieldDescription>
              {errorText("successMessage")}
            </Field>
            <Field orientation="horizontal">
              <Switch
                id={`${id}-captcha`}
                checked={values.captcha}
                disabled={!canWrite}
                aria-describedby={`${id}-captcha-hint`}
                onCheckedChange={(captcha) => set("captcha", captcha)}
              />
              <FieldContent>
                <FieldLabel htmlFor={`${id}-captcha`}>{t("captcha")}</FieldLabel>
                <FieldDescription id={`${id}-captcha-hint`}>{t("captchaHint")}</FieldDescription>
              </FieldContent>
            </Field>
          </FieldGroup>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>
            <h2>{t("contacts")}</h2>
          </CardTitle>
          <CardDescription>{t("contactsText")}</CardDescription>
        </CardHeader>
        <CardContent>
          <FieldGroup>
            <FieldSet>
              <FieldLegend variant="label">{t("answersGo")}</FieldLegend>
              <RadioGroup
                id={`${id}-contacts`}
                value={values.contactMode}
                disabled={!canWrite}
                onValueChange={(mode) => set("contactMode", mode as FormContactMode)}
              >
                {(["none", "contact"] as const).map((mode) => (
                  <Field key={mode} orientation="horizontal">
                    <RadioGroupItem
                      id={`${id}-mode-${mode}`}
                      value={mode}
                      aria-describedby={`${id}-mode-${mode}-hint`}
                    />
                    <FieldContent>
                      <FieldLabel htmlFor={`${id}-mode-${mode}`}>{t(`mode_${mode}`)}</FieldLabel>
                      <FieldDescription id={`${id}-mode-${mode}-hint`}>
                        {t(`mode_${mode}Hint`)}
                      </FieldDescription>
                    </FieldContent>
                  </Field>
                ))}
              </RadioGroup>
            </FieldSet>
            {values.contactMode === "contact" ? (
              <>
                <FieldSet>
                  <FieldLegend variant="label">{t("mapping")}</FieldLegend>
                  <FieldDescription>{t("mappingText")}</FieldDescription>
                  {catalog.isPending ? (
                    <LoadingState />
                  ) : loadFailed(catalog) ? (
                    <ErrorState error={catalog.error} onRetry={() => void catalog.refetch()} />
                  ) : (
                    <MappingEditor
                      contactMode={values.contactMode}
                      fields={form.fields}
                      mapping={values.contactMapping}
                      onChange={(mapping) => set("contactMapping", mapping)}
                      catalog={catalog.data.fields}
                      serverErrors={errors}
                      disabled={!canWrite}
                    />
                  )}
                </FieldSet>
                <Field>
                  <FieldLabel htmlFor={`${id}-tags`}>{t("tagsForNew")}</FieldLabel>
                  <TagInput
                    id={`${id}-tags`}
                    value={values.contactTags}
                    disabled={!canWrite}
                    aria-describedby={`${id}-tags-hint`}
                    onChange={(tags) => set("contactTags", tags)}
                  />
                  <FieldDescription id={`${id}-tags-hint`}>{t("tagsHint")}</FieldDescription>
                </Field>
              </>
            ) : null}
          </FieldGroup>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>
            <h2>{t("ownership")}</h2>
          </CardTitle>
          <CardDescription>
            {canManage || !canWrite ? t("ownershipText") : t("ownershipLocked")}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <FieldGroup className="sm:grid sm:grid-cols-2">
            <Field data-invalid={!!error("ownerId")}>
              <FieldLabel htmlFor={`${id}-owner`}>{tc("owner")}</FieldLabel>
              <UserPicker
                id={`${id}-owner`}
                value={values.owner}
                noneLabel={t("noOwner")}
                disabled={!canManage}
                aria-invalid={error("ownerId") ? true : undefined}
                onChange={(owner) => set("owner", owner)}
              />
              {errorText("ownerId")}
            </Field>
            <Field data-invalid={!!error("teamId")}>
              <FieldLabel htmlFor={`${id}-team`}>{tc("team")}</FieldLabel>
              <TeamPicker
                id={`${id}-team`}
                value={values.team}
                noneLabel={t("noTeam")}
                disabled={!canManage}
                aria-invalid={error("teamId") ? true : undefined}
                onChange={(team) => set("team", team)}
              />
              {errorText("teamId")}
            </Field>
          </FieldGroup>
        </CardContent>
      </Card>

      {canWrite ? (
        <div className="flex flex-wrap justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={!dirty || update.isPending}
            onClick={() => {
              setValues(baseline);
              setErrors({});
            }}
          >
            {t("discard")}
          </Button>
          <Button type="submit" disabled={!dirty || update.isPending}>
            {update.isPending ? <Spinner /> : null}
            {tc("save")}
          </Button>
        </div>
      ) : null}
    </form>
  );
}
