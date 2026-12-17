import { useState, type FormEvent, type ReactNode } from "react";
import { createRoute, Link, useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import type { Contact } from "@crm/shared/api/contacts";
import type { FieldDescriptor } from "@crm/shared/api/records";
import { levelAtLeast } from "@crm/shared/roles";
import { isVersionConflict, RecordFormActions, useRecordDraft } from "@/components/records/record-draft";
import { Button } from "@meldgrove/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@meldgrove/ui/card";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@meldgrove/ui/field";
import { Input } from "@meldgrove/ui/input";
import { Textarea } from "@meldgrove/ui/textarea";
import { Page, PageHeader } from "@meldgrove/ui/page";
import { EmptyState, ErrorState, LoadingState } from "@meldgrove/ui/states";
import {
  DateInput,
  FieldInput,
  customFieldPatch,
  customFieldErrors,
  dateErrors,
} from "@/components/records/field-input";
import { recordMessages } from "@/components/records/messages";
import { useFieldCatalog } from "@/components/records/hooks";
import { RecordPicker, TeamPicker, UserPicker } from "@/components/records/pickers";
import { groupCustomFields } from "@/components/records/properties-panel";
import { TagInput } from "@/components/records/tag-input";
import { useHasRole } from "@/hooks/use-me";
import { useT } from "@/i18n";
import { common } from "@/i18n/common";
import { ApiError, api, errorMessage } from "@/lib/api";
import { recordUnavailable, customKeyOf, isEmptyValue, sameValue, type Ref } from "@/lib/records";
import { appRoute } from "@/routes/app";
import { contactKeys, contactQuery } from "./api";
import { contactMessages } from "./messages";

const TEXT_KEYS = [
  "salutation",
  "firstName",
  "lastName",
  "email",
  "phone",
  "mobile",
  "jobTitle",
  "website",
  "linkedinUrl",
  "addressStreet",
  "addressPostalCode",
  "addressCity",
  "addressRegion",
  "addressCountry",
  "birthday",
  "source",
  "notes",
] as const;
type TextKey = (typeof TEXT_KEYS)[number];

export type ContactFormValues = Record<TextKey, string> & {
  additionalEmails: string;
  owner: Ref | null;
  team: Ref | null;
  tags: string[];
  customFields: Record<string, unknown>;
  organization: Ref | null;
  role: string;
};

export function contactFormValues(contact?: Contact): ContactFormValues {
  const text = Object.fromEntries(TEXT_KEYS.map((key) => [key, contact?.[key] ?? ""])) as Record<
    TextKey,
    string
  >;
  return {
    ...text,
    additionalEmails: contact?.additionalEmails.join("\n") ?? "",
    owner: contact?.owner ?? null,
    team: contact?.team ?? null,
    tags: contact?.tags ?? [],
    customFields: { ...(contact?.customFields ?? {}) },
    organization: null,
    role: "",
  };
}

/**
 * The API body: every field for a new contact (empty ones left out), only
 * the changed fields for an edit.
 */
export function contactBody(values: ContactFormValues, initial?: ContactFormValues): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  const set = (key: string, value: unknown, before: unknown) => {
    if (initial ? !sameValue(value, before) : !isEmptyValue(value)) body[key] = value;
  };
  for (const key of TEXT_KEYS) set(key, values[key].trim() || null, initial?.[key].trim() || null);
  const emails = (text: string) =>
    text
      .split(/[\n,]/)
      .map((line) => line.trim())
      .filter(Boolean);
  set(
    "additionalEmails",
    emails(values.additionalEmails),
    initial ? emails(initial.additionalEmails) : undefined,
  );
  set("ownerId", values.owner?.id ?? null, initial?.owner?.id ?? null);
  set("teamId", values.team?.id ?? null, initial?.team?.id ?? null);
  set("tags", values.tags, initial?.tags);
  const custom = customFieldPatch(values.customFields, initial?.customFields);
  if (Object.keys(custom).length) body.customFields = custom;
  if (!initial && values.organization) {
    body.organizations = [
      { organizationId: values.organization.id, role: values.role.trim() || null, isPrimary: true },
    ];
  }
  return body;
}

type Errors = Record<string, string>;

function errorsOf(error: unknown): Errors {
  if (!(error instanceof ApiError) || !error.fields) return {};
  return Object.fromEntries(Object.entries(error.fields).map(([key, messages]) => [key, messages.join(" ")]));
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
      </CardHeader>
      <CardContent>
        <FieldGroup className="grid gap-4 sm:grid-cols-2">{children}</FieldGroup>
      </CardContent>
    </Card>
  );
}

export function ContactForm({ contact, onReload }: { contact?: Contact; onReload?: () => Promise<Contact> }) {
  const t = useT(contactMessages);
  const tc = useT(common);
  const tr = useT(recordMessages);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const catalog = useFieldCatalog("contact");
  const { initial, values, setValues, version, errors, setErrors, conflict, reject, reload } = useRecordDraft(
    contact,
    contactFormValues,
    onReload,
  );
  const [pending, setPending] = useState(false);
  const fields = catalog.data?.fields ?? [];
  const writable = (key: string) => fields.find((field) => field.key === key)?.writable ?? true;
  const set = <K extends keyof ContactFormValues>(key: K, value: ContactFormValues[K]) =>
    setValues((current) => ({ ...current, [key]: value }));

  const text = (key: TextKey, options: { type?: string; wide?: boolean; multiline?: boolean } = {}) => {
    const id = `contact-${key}`;
    const error = errors[key];
    const props = {
      id,
      value: values[key],
      disabled: !writable(key),
      "aria-invalid": error ? true : undefined,
      "aria-describedby": error ? `${id}-error` : undefined,
    };
    return (
      <Field key={key} data-invalid={!!error} className={options.wide ? "sm:col-span-2" : undefined}>
        <FieldLabel htmlFor={id}>{t(key)}</FieldLabel>
        {options.multiline ? (
          <Textarea {...props} rows={4} onChange={(event) => set(key, event.target.value)} />
        ) : options.type === "date" ? (
          <DateInput {...props} onChange={(date) => set(key, date)} />
        ) : (
          <Input
            {...props}
            type={options.type ?? "text"}
            onChange={(event) => set(key, event.target.value)}
          />
        )}
        {error ? <FieldError id={`${id}-error`}>{error}</FieldError> : null}
      </Field>
    );
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (conflict || pending) return;
    if (!values.firstName.trim() && !values.lastName.trim() && !values.email.trim()) {
      setErrors({ firstName: t("nameRequired") });
      document.getElementById("contact-firstName")?.focus();
      return;
    }
    const invalid = {
      ...dateErrors(values, initial, ["birthday"], tr),
      ...customFieldErrors(values.customFields, fields, tr, initial?.customFields),
    };
    const firstInvalid = Object.keys(invalid)[0];
    if (firstInvalid) {
      setErrors(invalid);
      document.getElementById(`contact-${firstInvalid.replace(/^customFields\./, "custom-")}`)?.focus();
      return;
    }
    setPending(true);
    setErrors({});
    try {
      if (contact) {
        const body = contactBody(values, initial);
        if (Object.keys(body).length) await api.patch(`/contacts/${contact.id}`, { ...body, version });
        toast.success(t("saved"));
        await queryClient.invalidateQueries({ queryKey: contactKeys.all });
        await navigate({ to: "/contacts/$id", params: { id: contact.id }, ignoreBlocker: true });
      } else {
        const created = await api.post<Contact>("/contacts", contactBody(values));
        toast.success(t("created"));
        void queryClient.invalidateQueries({ queryKey: contactKeys.all });
        await navigate({ to: "/contacts/$id", params: { id: created.id }, ignoreBlocker: true });
      }
    } catch (error) {
      if (isVersionConflict(error)) reject();
      else {
        const fieldErrors = errorsOf(error);
        setErrors(fieldErrors);
        toast.error(errorMessage(error));
        const first = Object.keys(fieldErrors)[0];
        if (first) document.getElementById(`contact-${first.replace(/^customFields\./, "custom-")}`)?.focus();
      }
    } finally {
      setPending(false);
    }
  };

  const customInput = (field: FieldDescriptor) => {
    const key = customKeyOf(field.key);
    const id = `contact-custom-${key}`;
    const error = errors[`customFields.${key}`] ?? errors[field.key];
    return (
      <Field
        key={field.key}
        data-invalid={!!error}
        className={field.kind === "textarea" ? "sm:col-span-2" : undefined}
      >
        <FieldLabel htmlFor={id}>
          {field.label}
          {field.required ? <span aria-hidden> *</span> : null}
        </FieldLabel>
        <FieldInput
          id={id}
          field={field}
          value={values.customFields[key]}
          disabled={!field.writable}
          invalid={!!error}
          describedBy={error ? `${id}-error` : field.description ? `${id}-description` : undefined}
          onChange={(value) => set("customFields", { ...values.customFields, [key]: value })}
        />
        {field.description ? (
          <FieldDescription id={`${id}-description`}>{field.description}</FieldDescription>
        ) : null}
        {error ? <FieldError id={`${id}-error`}>{error}</FieldError> : null}
      </Field>
    );
  };

  const sections = catalog.data ? groupCustomFields(catalog.data.fields, catalog.data.groups) : [];
  return (
    <form onSubmit={(event) => void submit(event)} noValidate className="flex flex-col gap-6">
      <Section title={t("name")}>
        {text("salutation")}
        <div className="hidden sm:block" />
        {text("firstName")}
        {text("lastName")}
      </Section>
      <Section title={t("contactInfo")}>
        {text("email", { type: "email" })}
        <Field data-invalid={!!errors.additionalEmails}>
          <FieldLabel htmlFor="contact-additionalEmails">{t("additionalEmails")}</FieldLabel>
          <Textarea
            id="contact-additionalEmails"
            rows={2}
            value={values.additionalEmails}
            disabled={!writable("additionalEmails")}
            aria-describedby="contact-additionalEmails-hint"
            aria-invalid={errors.additionalEmails ? true : undefined}
            onChange={(event) => set("additionalEmails", event.target.value)}
          />
          <FieldDescription id="contact-additionalEmails-hint">{t("additionalEmailsHint")}</FieldDescription>
          {errors.additionalEmails ? <FieldError>{errors.additionalEmails}</FieldError> : null}
        </Field>
        {text("phone", { type: "tel" })}
        {text("mobile", { type: "tel" })}
        {text("website", { type: "url" })}
        {text("linkedinUrl", { type: "url" })}
      </Section>
      <Section title={t("work")}>
        {text("jobTitle")}
        {contact ? null : (
          <>
            <Field data-invalid={!!errors.organizations}>
              <FieldLabel htmlFor="contact-organizations">{t("organization")}</FieldLabel>
              <RecordPicker
                id="contact-organizations"
                entityType="organization"
                value={values.organization}
                noneLabel={tc("remove")}
                onChange={(organization) => set("organization", organization)}
              />
              {errors.organizations ? <FieldError>{errors.organizations}</FieldError> : null}
            </Field>
            {values.organization ? (
              <Field>
                <FieldLabel htmlFor="contact-role">{t("role")}</FieldLabel>
                <Input
                  id="contact-role"
                  value={values.role}
                  onChange={(event) => set("role", event.target.value)}
                />
              </Field>
            ) : null}
          </>
        )}
      </Section>
      <Section title={t("address")}>
        {text("addressStreet", { wide: true })}
        {text("addressPostalCode")}
        {text("addressCity")}
        {text("addressRegion")}
        {text("addressCountry")}
      </Section>
      <Section title={t("other")}>
        {text("birthday", { type: "date" })}
        {text("source")}
        {text("notes", { wide: true, multiline: true })}
      </Section>
      <Section title={t("ownership")}>
        <Field data-invalid={!!errors.ownerId}>
          <FieldLabel htmlFor="contact-ownerId">{tc("owner")}</FieldLabel>
          <UserPicker
            id="contact-ownerId"
            value={values.owner}
            disabled={!writable("ownerId")}
            noneLabel={tc("none")}
            onChange={(owner) => set("owner", owner)}
          />
          {errors.ownerId ? <FieldError>{errors.ownerId}</FieldError> : null}
        </Field>
        <Field data-invalid={!!errors.teamId}>
          <FieldLabel htmlFor="contact-teamId">{tc("team")}</FieldLabel>
          <TeamPicker
            id="contact-teamId"
            value={values.team}
            disabled={!writable("teamId")}
            noneLabel={tc("none")}
            onChange={(team) => set("team", team)}
          />
          {errors.teamId ? <FieldError>{errors.teamId}</FieldError> : null}
        </Field>
        <Field data-invalid={!!errors.tags} className="sm:col-span-2">
          <FieldLabel htmlFor="contact-tags">{tc("tags")}</FieldLabel>
          <TagInput
            id="contact-tags"
            value={values.tags}
            disabled={!writable("tags")}
            onChange={(tags) => set("tags", tags)}
          />
          {errors.tags ? <FieldError>{errors.tags}</FieldError> : null}
        </Field>
      </Section>
      {sections.map((section) => (
        <Section key={section.id ?? "other"} title={section.name ?? t("properties")}>
          {section.fields.map(customInput)}
        </Section>
      ))}
      <RecordFormActions
        back={contact ? `/contacts/${contact.id}` : "/contacts"}
        pending={pending}
        onReload={conflict ? reload : undefined}
      />
    </form>
  );
}

function NotAllowed({ back }: { back: string }) {
  const tc = useT(common);
  return (
    <Page>
      <EmptyState
        title={tc("forbidden")}
        action={
          <Button asChild variant="outline">
            <Link to={back}>{tc("back")}</Link>
          </Button>
        }
      />
    </Page>
  );
}

function NewContactPage() {
  const t = useT(contactMessages);
  const isMember = useHasRole("member");
  if (!isMember) return <NotAllowed back="/contacts" />;
  return (
    <Page className="max-w-4xl">
      <PageHeader title={t("newContactTitle")} />
      <ContactForm />
    </Page>
  );
}

function EditContactPage() {
  const t = useT(contactMessages);
  const isMember = useHasRole("member");
  const { id } = editContactRoute.useParams();
  const contact = useQuery(contactQuery(id));
  if (contact.isPending) return <LoadingState />;
  if (!contact.data || recordUnavailable(contact.error))
    return <ErrorState error={contact.error} onRetry={() => void contact.refetch()} />;
  if (!isMember || !levelAtLeast(contact.data.access, "write") || contact.data.deletedAt)
    return <NotAllowed back={`/contacts/${id}`} />;
  return (
    <Page className="max-w-4xl">
      <PageHeader title={t("editContactTitle", { name: contact.data.name })} />
      <ContactForm
        key={contact.data.id}
        contact={contact.data}
        onReload={async () => (await contact.refetch({ throwOnError: true })).data!}
      />
    </Page>
  );
}

export const newContactRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/contacts/new",
  component: NewContactPage,
});

export const editContactRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/contacts/$id/edit",
  component: EditContactPage,
});
