import { useRef, useState, type FormEvent, type ReactNode } from "react";
import { createRoute, Link, useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { z } from "zod";
import type { Organization } from "@crm/shared/api/organizations";
import type { FieldDescriptor } from "@crm/shared/api/records";
import { levelAtLeast } from "@crm/shared/roles";
import { Alert, AlertDescription } from "@meldgrove/ui/alert";
import { Button } from "@meldgrove/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@meldgrove/ui/card";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@meldgrove/ui/field";
import { Input } from "@meldgrove/ui/input";
import { Spinner } from "@meldgrove/ui/spinner";
import { Textarea } from "@meldgrove/ui/textarea";
import { Page, PageHeader } from "@meldgrove/ui/page";
import { EmptyState, ErrorState, LoadingState } from "@meldgrove/ui/states";
import { FieldInput, invalidNumberErrors } from "@/components/records/field-input";
import { recordMessages } from "@/components/records/messages";
import { useFieldCatalog } from "@/components/records/hooks";
import { RecordPicker, TeamPicker, UserPicker } from "@/components/records/pickers";
import { groupCustomFields } from "@/components/records/properties-panel";
import { TagInput } from "@/components/records/tag-input";
import { useHasRole } from "@/hooks/use-me";
import { useT } from "@/i18n";
import { common } from "@/i18n/common";
import { ApiError, api, errorMessage } from "@/lib/api";
import { customKeyOf, isEmptyValue, sameValue, type Ref } from "@/lib/records";
import { appRoute } from "@/routes/app";
import { organizationKeys, organizationQuery } from "./api";
import { organizationMessages } from "./messages";
import { SimilarOrganizations } from "./similar-organizations";

const TEXT_KEYS = [
  "name",
  "legalName",
  "type",
  "industry",
  "size",
  "website",
  "email",
  "phone",
  "addressStreet",
  "addressPostalCode",
  "addressCity",
  "addressRegion",
  "addressCountry",
  "logoUrl",
  "description",
] as const;
type TextKey = (typeof TEXT_KEYS)[number];

export type OrganizationFormValues = Record<TextKey, string> & {
  parent: Ref | null;
  owner: Ref | null;
  team: Ref | null;
  tags: string[];
  customFields: Record<string, unknown>;
};

export function organizationFormValues(
  organization?: Organization,
  parent?: Ref | null,
): OrganizationFormValues {
  const text = Object.fromEntries(TEXT_KEYS.map((key) => [key, organization?.[key] ?? ""])) as Record<
    TextKey,
    string
  >;
  return {
    ...text,
    parent: organization?.parent
      ? { id: organization.parent.id, label: organization.parent.label }
      : (parent ?? null),
    owner: organization?.owner ?? null,
    team: organization?.team ?? null,
    tags: organization?.tags ?? [],
    customFields: { ...(organization?.customFields ?? {}) },
  };
}

function cleanCustom(value: unknown): unknown {
  if (typeof value === "string") return value.trim() || null;
  if (typeof value === "number" && Number.isNaN(value)) return value;
  return isEmptyValue(value) && !Array.isArray(value) ? null : value;
}

/**
 * The API body: every field for a new organization (empty ones left out),
 * only the changed fields for an edit.
 */
export function organizationBody(
  values: OrganizationFormValues,
  initial?: OrganizationFormValues,
): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  const set = (key: string, value: unknown, before: unknown) => {
    if (initial ? !sameValue(value, before) : !isEmptyValue(value)) body[key] = value;
  };
  for (const key of TEXT_KEYS) set(key, values[key].trim() || null, initial?.[key].trim() || null);
  set("parentId", values.parent?.id ?? null, initial?.parent?.id ?? null);
  set("ownerId", values.owner?.id ?? null, initial?.owner?.id ?? null);
  set("teamId", values.team?.id ?? null, initial?.team?.id ?? null);
  set("tags", values.tags, initial?.tags);
  const custom: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(values.customFields)) {
    const clean = cleanCustom(value);
    if (initial ? !sameValue(clean, cleanCustom(initial.customFields[key])) : !isEmptyValue(clean))
      custom[key] = clean;
  }
  if (Object.keys(custom).length) body.customFields = custom;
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

function OrganizationForm({
  organization,
  parent,
  onReload,
}: {
  organization?: Organization;
  /** Preselected parent of a new organization. */
  parent?: Ref | null;
  onReload?: () => void;
}) {
  const t = useT(organizationMessages);
  const tc = useT(common);
  const tr = useT(recordMessages);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const catalog = useFieldCatalog("organization");
  const initial = useRef(organization ? organizationFormValues(organization) : undefined);
  const [values, setValues] = useState<OrganizationFormValues>(() =>
    organizationFormValues(organization, parent),
  );
  const [errors, setErrors] = useState<Errors>({});
  const [conflict, setConflict] = useState(false);
  const [pending, setPending] = useState(false);
  const fields = catalog.data?.fields ?? [];
  const writable = (key: string) => fields.find((field) => field.key === key)?.writable ?? true;
  const set = <K extends keyof OrganizationFormValues>(key: K, value: OrganizationFormValues[K]) =>
    setValues((current) => ({ ...current, [key]: value }));

  const text = (
    key: TextKey,
    options: { type?: string; wide?: boolean; multiline?: boolean; hint?: string; required?: boolean } = {},
  ) => {
    const id = `organization-${key}`;
    const error = errors[key];
    const describedBy = error ? `${id}-error` : options.hint ? `${id}-hint` : undefined;
    const props = {
      id,
      value: values[key],
      disabled: !writable(key),
      "aria-invalid": error ? true : undefined,
      "aria-describedby": describedBy,
      "aria-required": options.required || undefined,
    };
    return (
      <Field key={key} data-invalid={!!error} className={options.wide ? "sm:col-span-2" : undefined}>
        <FieldLabel htmlFor={id}>
          {t(key)}
          {options.required ? <span aria-hidden> *</span> : null}
        </FieldLabel>
        {options.multiline ? (
          <Textarea {...props} rows={4} onChange={(event) => set(key, event.target.value)} />
        ) : (
          <Input
            {...props}
            type={options.type ?? "text"}
            onChange={(event) => set(key, event.target.value)}
          />
        )}
        {options.hint ? <FieldDescription id={`${id}-hint`}>{options.hint}</FieldDescription> : null}
        {error ? <FieldError id={`${id}-error`}>{error}</FieldError> : null}
      </Field>
    );
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!values.name.trim()) {
      setErrors({ name: t("nameRequired") });
      document.getElementById("organization-name")?.focus();
      return;
    }
    const invalid = invalidNumberErrors(values.customFields, tr("invalidNumber"));
    const firstInvalid = Object.keys(invalid)[0];
    if (firstInvalid) {
      setErrors(invalid);
      document.getElementById(`organization-${firstInvalid.replace(/^customFields\./, "custom-")}`)?.focus();
      return;
    }
    setPending(true);
    setErrors({});
    try {
      if (organization) {
        const body = organizationBody(values, initial.current);
        if (Object.keys(body).length)
          await api.patch(`/organizations/${organization.id}`, { ...body, version: organization.version });
        toast.success(t("saved"));
        await queryClient.invalidateQueries({ queryKey: organizationKeys.all });
        await navigate({ to: "/organizations/$id", params: { id: organization.id } });
      } else {
        const created = await api.post<Organization>("/organizations", organizationBody(values));
        toast.success(t("created"));
        void queryClient.invalidateQueries({ queryKey: organizationKeys.all });
        await navigate({ to: "/organizations/$id", params: { id: created.id } });
      }
    } catch (error) {
      const fieldErrors = errorsOf(error);
      // A version conflict has no field errors; a parent that would form a cycle does.
      if (error instanceof ApiError && error.status === 409 && !error.fields) setConflict(true);
      else {
        setErrors(fieldErrors);
        toast.error(errorMessage(error));
        const first = Object.keys(fieldErrors)[0];
        if (first) {
          const target = first === "parentId" ? "parent" : first.replace(/^customFields\./, "custom-");
          document.getElementById(`organization-${target}`)?.focus();
        }
      }
    } finally {
      setPending(false);
    }
  };

  const customInput = (field: FieldDescriptor) => {
    const key = customKeyOf(field.key);
    const id = `organization-custom-${key}`;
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
  const parentError = errors.parentId;
  return (
    <form onSubmit={(event) => void submit(event)} noValidate className="flex flex-col gap-6">
      {conflict ? (
        <Alert variant="destructive">
          <AlertDescription className="flex flex-wrap items-center gap-2">
            {t("conflict")}
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => {
                setConflict(false);
                onReload?.();
              }}
            >
              {t("reload")}
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}
      <Section title={t("general")}>
        {text("name", { required: true })}
        {text("legalName")}
        {text("type", { hint: t("typeHint") })}
        {text("industry")}
        {text("size", { hint: t("sizeHint") })}
        <Field data-invalid={!!parentError}>
          <FieldLabel htmlFor="organization-parent">{t("parent")}</FieldLabel>
          <RecordPicker
            id="organization-parent"
            entityType="organization"
            value={values.parent}
            excludeIds={organization ? [organization.id] : undefined}
            disabled={!writable("parentId")}
            noneLabel={tc("none")}
            aria-invalid={parentError ? true : undefined}
            aria-describedby={parentError ? "organization-parent-error" : "organization-parent-hint"}
            onChange={(next) => set("parent", next)}
          />
          <FieldDescription id="organization-parent-hint">{t("parentHint")}</FieldDescription>
          {parentError ? <FieldError id="organization-parent-error">{parentError}</FieldError> : null}
        </Field>
      </Section>
      {organization ? null : (
        <SimilarOrganizations name={values.name} website={values.website} email={values.email} />
      )}
      <Section title={t("contactInfo")}>
        {text("website", { type: "url" })}
        {text("email", { type: "email" })}
        {text("phone", { type: "tel" })}
        {text("logoUrl", { type: "url", hint: t("logoUrlHint") })}
      </Section>
      <Section title={t("address")}>
        {text("addressStreet", { wide: true })}
        {text("addressPostalCode")}
        {text("addressCity")}
        {text("addressRegion")}
        {text("addressCountry")}
      </Section>
      <Section title={t("about")}>{text("description", { wide: true, multiline: true })}</Section>
      <Section title={t("ownership")}>
        <Field data-invalid={!!errors.ownerId}>
          <FieldLabel htmlFor="organization-ownerId">{tc("owner")}</FieldLabel>
          <UserPicker
            id="organization-ownerId"
            value={values.owner}
            disabled={!writable("ownerId")}
            noneLabel={tc("none")}
            onChange={(owner) => set("owner", owner)}
          />
          {errors.ownerId ? <FieldError>{errors.ownerId}</FieldError> : null}
        </Field>
        <Field data-invalid={!!errors.teamId}>
          <FieldLabel htmlFor="organization-teamId">{tc("team")}</FieldLabel>
          <TeamPicker
            id="organization-teamId"
            value={values.team}
            disabled={!writable("teamId")}
            noneLabel={tc("none")}
            onChange={(team) => set("team", team)}
          />
          {errors.teamId ? <FieldError>{errors.teamId}</FieldError> : null}
        </Field>
        <Field data-invalid={!!errors.tags} className="sm:col-span-2">
          <FieldLabel htmlFor="organization-tags">{tc("tags")}</FieldLabel>
          <TagInput
            id="organization-tags"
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
      <div className="bg-background/95 sticky bottom-0 flex justify-end gap-2 border-t py-3 backdrop-blur">
        <Button asChild variant="outline">
          <Link to={organization ? `/organizations/${organization.id}` : "/organizations"}>
            {tc("cancel")}
          </Link>
        </Button>
        <Button type="submit" disabled={pending}>
          {pending ? <Spinner /> : null}
          {pending ? tc("saving") : tc("save")}
        </Button>
      </div>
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

function NewOrganizationPage() {
  const t = useT(organizationMessages);
  const isMember = useHasRole("member");
  const { parent: parentId } = newOrganizationRoute.useSearch();
  const parent = useQuery({ ...organizationQuery(parentId ?? ""), enabled: !!parentId && isMember });
  if (!isMember) return <NotAllowed back="/organizations" />;
  if (parentId && parent.isPending) return <LoadingState />;
  const preset =
    parent.data && !parent.data.deletedAt ? { id: parent.data.id, label: parent.data.name } : null;
  return (
    <Page className="max-w-4xl">
      <PageHeader title={t("newOrganizationTitle")} />
      <OrganizationForm key={preset?.id ?? "new"} parent={preset} />
    </Page>
  );
}

function EditOrganizationPage() {
  const t = useT(organizationMessages);
  const isMember = useHasRole("member");
  const { id } = editOrganizationRoute.useParams();
  const organization = useQuery(organizationQuery(id));
  if (organization.isPending) return <LoadingState />;
  if (organization.isError)
    return <ErrorState error={organization.error} onRetry={() => void organization.refetch()} />;
  if (!isMember || !levelAtLeast(organization.data.access, "write") || organization.data.deletedAt)
    return <NotAllowed back={`/organizations/${id}`} />;
  return (
    <Page className="max-w-4xl">
      <PageHeader title={t("editOrganizationTitle", { name: organization.data.name })} />
      <OrganizationForm
        key={organization.data.id}
        organization={organization.data}
        onReload={() => void organization.refetch()}
      />
    </Page>
  );
}

export const newOrganizationRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/organizations/new",
  validateSearch: z.object({ parent: z.uuid().optional().catch(undefined) }),
  component: NewOrganizationPage,
});

export const editOrganizationRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/organizations/$id/edit",
  component: EditOrganizationPage,
});
