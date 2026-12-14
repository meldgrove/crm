import { useId, useState, type FormEvent } from "react";
import { createRoute, Link, useNavigate } from "@tanstack/react-router";
import { ChevronLeft } from "lucide-react";
import { toast } from "sonner";
import type { FormContactMode, FormCreate } from "@crm/shared/api/forms";
import { LOCALES, type Locale } from "@crm/shared/locales";
import { Button } from "@meldgrove/ui/button";
import { Card, CardContent } from "@meldgrove/ui/card";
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
import { RadioGroup, RadioGroupItem } from "@meldgrove/ui/radio-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@meldgrove/ui/select";
import { Spinner } from "@meldgrove/ui/spinner";
import { Textarea } from "@meldgrove/ui/textarea";
import { Page, PageHeader } from "@meldgrove/ui/page";
import { useMe } from "@/hooks/use-me";
import { translate, useLocale, useT } from "@/i18n";
import { common } from "@/i18n/common";
import { ApiError, errorMessage } from "@/lib/api";
import { appRoute } from "@/routes/app";
import { useCreateForm } from "./api";
import { messages, type FormsT } from "./messages";
import { newFieldId } from "./lib";

/** The body of `POST /forms`; contact mode starts with mapped email and name questions. */
export function newFormBody(
  input: { title: string; description: string; locale: Locale; contactMode: FormContactMode },
  t: FormsT,
): FormCreate {
  const body: FormCreate = {
    title: input.title.trim(),
    description: input.description.trim() || null,
    locale: input.locale,
    contactMode: input.contactMode,
  };
  if (input.contactMode === "contact") {
    const email = newFieldId();
    const first = newFieldId();
    const last = newFieldId();
    body.fields = [
      { id: first, type: "short_text", label: t("starterFirstName"), required: true },
      { id: last, type: "short_text", label: t("starterLastName"), required: false },
      { id: email, type: "email", label: t("starterEmail"), required: true },
    ];
    body.contactMapping = { [email]: "email", [first]: "firstName", [last]: "lastName" };
  }
  return body;
}

function NewFormPage() {
  const t = useT(messages);
  const tc = useT(common);
  const id = useId();
  const navigate = useNavigate();
  const me = useMe();
  const uiLocale = useLocale();
  const create = useCreateForm();
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [locale, setLocale] = useState<Locale>(me.organization.defaultLocale ?? uiLocale);
  const [contactMode, setContactMode] = useState<FormContactMode>("none");
  const [errors, setErrors] = useState<Record<string, string[]>>({});

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!title.trim()) {
      setErrors({ title: [t("titleRequired")] });
      document.getElementById(`${id}-title`)?.focus();
      return;
    }
    setErrors({});
    try {
      // Starter questions in the form's language, not the person's.
      const form = await create.mutateAsync(
        newFormBody({ title, description, locale, contactMode }, translate(messages, locale)),
      );
      toast.success(t("created"));
      await navigate({ to: "/forms/$id", params: { id: form.id } });
    } catch (error) {
      if (error instanceof ApiError && error.fields) setErrors(error.fields);
      toast.error(errorMessage(error));
    }
  };

  return (
    <Page className="max-w-3xl">
      <div>
        <Button variant="ghost" size="sm" asChild className="-ml-2">
          <Link to="/forms">
            <ChevronLeft />
            {t("allForms")}
          </Link>
        </Button>
      </div>
      <PageHeader title={t("newForm")} description={t("newFormText")} />
      <Card>
        <CardContent>
          <form onSubmit={(event) => void submit(event)} noValidate>
            <FieldGroup>
              <Field data-invalid={!!errors.title}>
                <FieldLabel htmlFor={`${id}-title`}>{t("formTitle")}</FieldLabel>
                <Input
                  id={`${id}-title`}
                  value={title}
                  maxLength={200}
                  autoFocus
                  required
                  aria-invalid={errors.title ? true : undefined}
                  aria-describedby={errors.title ? `${id}-title-error` : undefined}
                  onChange={(event) => setTitle(event.target.value)}
                />
                {errors.title ? (
                  <FieldError id={`${id}-title-error`}>{errors.title.join(" ")}</FieldError>
                ) : null}
              </Field>
              <Field>
                <FieldLabel htmlFor={`${id}-description`}>
                  {t("formDescription")}{" "}
                  <span className="text-muted-foreground font-normal">({tc("optional")})</span>
                </FieldLabel>
                <Textarea
                  id={`${id}-description`}
                  value={description}
                  rows={3}
                  maxLength={5000}
                  aria-describedby={`${id}-description-hint`}
                  onChange={(event) => setDescription(event.target.value)}
                />
                <FieldDescription id={`${id}-description-hint`}>{t("descriptionHint")}</FieldDescription>
              </Field>
              <Field>
                <FieldLabel htmlFor={`${id}-locale`}>{t("language")}</FieldLabel>
                <Select value={locale} onValueChange={(value) => setLocale(value as Locale)}>
                  <SelectTrigger
                    id={`${id}-locale`}
                    className="w-full sm:w-60"
                    aria-describedby={`${id}-locale-hint`}
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {LOCALES.map((value) => (
                      <SelectItem key={value} value={value}>
                        {t(`locale_${value}`)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <FieldDescription id={`${id}-locale-hint`}>{t("languageHint")}</FieldDescription>
              </Field>
              <FieldSet>
                <FieldLegend variant="label">{t("answersGo")}</FieldLegend>
                <RadioGroup
                  value={contactMode}
                  onValueChange={(value) => setContactMode(value as FormContactMode)}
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
                          {mode === "contact" ? ` ${t("starterHint")}` : null}
                        </FieldDescription>
                      </FieldContent>
                    </Field>
                  ))}
                </RadioGroup>
              </FieldSet>
              <div className="flex justify-end gap-2">
                <Button variant="outline" asChild>
                  <Link to="/forms">{tc("cancel")}</Link>
                </Button>
                <Button type="submit" disabled={create.isPending}>
                  {create.isPending ? <Spinner /> : null}
                  {t("create")}
                </Button>
              </div>
            </FieldGroup>
          </form>
        </CardContent>
      </Card>
    </Page>
  );
}

export const newFormRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/forms/new",
  component: NewFormPage,
});
