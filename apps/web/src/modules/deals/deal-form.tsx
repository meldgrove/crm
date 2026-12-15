import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { createRoute, Link, useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { z } from "zod";
import type { Deal, Pipeline } from "@crm/shared/api/deals";
import type { FieldDescriptor } from "@crm/shared/api/records";
import { levelAtLeast } from "@crm/shared/roles";
import { Alert, AlertDescription } from "@meldgrove/ui/alert";
import { Button } from "@meldgrove/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@meldgrove/ui/card";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@meldgrove/ui/field";
import { Input } from "@meldgrove/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@meldgrove/ui/select";
import { Spinner } from "@meldgrove/ui/spinner";
import { Textarea } from "@meldgrove/ui/textarea";
import { Page, PageHeader } from "@meldgrove/ui/page";
import { EmptyState, ErrorState, LoadingState } from "@meldgrove/ui/states";
import { FieldInput, invalidNumberErrors } from "@/components/records/field-input";
import { recordMessages } from "@/components/records/messages";
import { useFieldCatalog, useRecordLabels } from "@/components/records/hooks";
import { RecordPicker, TeamPicker, UserPicker } from "@/components/records/pickers";
import { groupCustomFields } from "@/components/records/properties-panel";
import { TagInput } from "@/components/records/tag-input";
import { useHasRole, useMe } from "@/hooks/use-me";
import { useT } from "@/i18n";
import { common } from "@/i18n/common";
import { ApiError, api, errorMessage } from "@/lib/api";
import { customKeyOf, isEmptyValue, sameValue, type Ref } from "@/lib/records";
import { appRoute } from "@/routes/app";
import { dealKeys, dealQuery, pipelinesQuery } from "./api";
import { dealMessages } from "./messages";
import { StageDot } from "./stage-badge";

export type DealFormValues = {
  title: string;
  description: string;
  pipelineId: string;
  stageId: string;
  amount: string;
  currency: string;
  probability: string;
  expectedCloseDate: string;
  closedAt: string;
  organization: Ref | null;
  contact: Ref | null;
  role: string;
  owner: Ref | null;
  team: Ref | null;
  tags: string[];
  customFields: Record<string, unknown>;
};

/** The first open stage of a pipeline (where new deals start). */
export function firstOpenStage(pipeline: Pipeline | undefined): string {
  return (pipeline?.stages.find((stage) => stage.kind === "open") ?? pipeline?.stages[0])?.id ?? "";
}

export function dealFormValues(
  deal: Deal | undefined,
  defaults: { pipelineId?: string; stageId?: string; currency: string },
): DealFormValues {
  return {
    title: deal?.title ?? "",
    description: deal?.description ?? "",
    pipelineId: deal?.pipelineId ?? defaults.pipelineId ?? "",
    stageId: deal?.stageId ?? defaults.stageId ?? "",
    amount: deal?.amount === null || deal?.amount === undefined ? "" : String(deal.amount),
    currency: deal?.currency ?? defaults.currency,
    probability:
      deal?.probability === null || deal?.probability === undefined ? "" : String(deal.probability),
    expectedCloseDate: deal?.expectedCloseDate ?? "",
    closedAt: deal?.closedAt ?? "",
    organization: deal?.organization ?? null,
    contact: null,
    role: "",
    owner: deal?.owner ?? null,
    team: deal?.team ?? null,
    tags: deal?.tags ?? [],
    customFields: { ...(deal?.customFields ?? {}) },
  };
}

type Errors = Record<string, string>;

/** Client-side checks; the server checks everything again. */
export function validateDeal(
  values: DealFormValues,
  t: (key: keyof typeof dealMessages.en) => string,
): Errors {
  const errors: Errors = {};
  if (!values.title.trim()) errors.title = t("titleRequired");
  if (!values.pipelineId || !values.stageId) errors.stageId = t("stageRequired");
  const amount = values.amount.trim();
  if (amount && (!Number.isFinite(Number(amount)) || Number(amount) < 0)) errors.amount = t("invalidAmount");
  const probability = values.probability.trim();
  if (probability && !/^(100|[1-9]?\d)$/.test(probability)) errors.probability = t("invalidProbability");
  if (!/^[A-Za-z]{3}$/.test(values.currency.trim())) errors.currency = t("invalidCurrency");
  return errors;
}

function cleanCustom(value: unknown): unknown {
  if (typeof value === "string") return value.trim() || null;
  return isEmptyValue(value) && !Array.isArray(value) ? null : value;
}

/**
 * The API body: every filled-in field for a new deal, only the changed
 * fields for an edit. An empty probability on a new deal takes the stage's.
 */
export function dealBody(
  values: DealFormValues,
  options: { initial?: DealFormValues; closedStage: boolean },
): Record<string, unknown> {
  const { initial } = options;
  const body: Record<string, unknown> = {};
  const set = (key: string, value: unknown, before: unknown) => {
    if (initial ? !sameValue(value, before) : !isEmptyValue(value)) body[key] = value;
  };
  const amount = (text: string) => (text.trim() ? Number(text.trim()) : null);
  const probability = (text: string) => (text.trim() ? Number(text.trim()) : null);
  set("title", values.title.trim(), initial?.title.trim());
  set(
    "description",
    values.description.trim() || null,
    initial ? initial.description.trim() || null : undefined,
  );
  set("pipelineId", values.pipelineId, initial?.pipelineId);
  set("stageId", values.stageId, initial?.stageId);
  set("amount", amount(values.amount), initial ? amount(initial.amount) : undefined);
  set("currency", values.currency.trim().toUpperCase(), initial?.currency);
  set("probability", probability(values.probability), initial ? probability(initial.probability) : undefined);
  set(
    "expectedCloseDate",
    values.expectedCloseDate || null,
    initial ? initial.expectedCloseDate || null : undefined,
  );
  if (options.closedStage)
    set("closedAt", values.closedAt || null, initial ? initial.closedAt || null : undefined);
  set(
    "organizationId",
    values.organization?.id ?? null,
    initial ? (initial.organization?.id ?? null) : undefined,
  );
  set("ownerId", values.owner?.id ?? null, initial ? (initial.owner?.id ?? null) : undefined);
  set("teamId", values.team?.id ?? null, initial ? (initial.team?.id ?? null) : undefined);
  set("tags", values.tags, initial?.tags);
  const custom: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(values.customFields)) {
    const clean = cleanCustom(value);
    if (initial ? !sameValue(clean, cleanCustom(initial.customFields[key])) : !isEmptyValue(clean))
      custom[key] = clean;
  }
  if (Object.keys(custom).length) body.customFields = custom;
  if (!initial) {
    // A new deal always names its place.
    body.pipelineId = values.pipelineId;
    body.stageId = values.stageId;
    if (values.contact) body.contacts = [{ contactId: values.contact.id, role: values.role.trim() || null }];
  }
  return body;
}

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

type Prefill = { pipelineId?: string; stageId?: string; organizationId?: string; contactId?: string };

function DealForm({
  deal,
  pipelines,
  prefill,
  onReload,
}: {
  deal?: Deal;
  pipelines: Pipeline[];
  prefill?: Prefill;
  onReload?: () => void;
}) {
  const t = useT(dealMessages);
  const tc = useT(common);
  const tr = useT(recordMessages);
  const me = useMe();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const catalog = useFieldCatalog("deal");
  const startPipeline =
    pipelines.find((pipeline) => pipeline.id === prefill?.pipelineId && pipeline.isActive) ??
    pipelines.find((pipeline) => pipeline.isActive);
  const startStage =
    startPipeline?.stages.find((stage) => stage.id === prefill?.stageId)?.id ?? firstOpenStage(startPipeline);
  const initial = useRef(
    deal ? dealFormValues(deal, { currency: me.organization.defaultCurrency }) : undefined,
  );
  const [values, setValues] = useState<DealFormValues>(() =>
    dealFormValues(deal, {
      pipelineId: startPipeline?.id,
      stageId: startStage,
      currency: me.organization.defaultCurrency,
    }),
  );
  const [errors, setErrors] = useState<Errors>({});
  const [conflict, setConflict] = useState(false);
  const [pending, setPending] = useState(false);
  const fields = catalog.data?.fields ?? [];
  const writable = (key: string) => fields.find((field) => field.key === key)?.writable ?? true;
  const set = <K extends keyof DealFormValues>(key: K, value: DealFormValues[K]) =>
    setValues((current) => ({ ...current, [key]: value }));

  // Prefilled organization and contact (from their pages) need their names.
  const organizationLabels = useRecordLabels(
    prefill?.organizationId ? "organization" : undefined,
    prefill?.organizationId ? [prefill.organizationId] : [],
  );
  const contactLabels = useRecordLabels(
    prefill?.contactId ? "contact" : undefined,
    prefill?.contactId ? [prefill.contactId] : [],
  );
  useEffect(() => {
    const id = prefill?.organizationId;
    const label = id ? organizationLabels.data?.[id] : undefined;
    if (id && label)
      setValues((current) => (current.organization ? current : { ...current, organization: { id, label } }));
  }, [prefill?.organizationId, organizationLabels.data]);
  useEffect(() => {
    const id = prefill?.contactId;
    const label = id ? contactLabels.data?.[id] : undefined;
    if (id && label)
      setValues((current) => (current.contact ? current : { ...current, contact: { id, label } }));
  }, [prefill?.contactId, contactLabels.data]);

  const pipeline = pipelines.find((candidate) => candidate.id === values.pipelineId);
  const stage = pipeline?.stages.find((candidate) => candidate.id === values.stageId);
  const closedStage = !!stage && stage.kind !== "open";
  // Inactive pipelines take no new deals, but a deal already in one keeps it.
  const choosable = pipelines.filter((candidate) => candidate.isActive || candidate.id === deal?.pipelineId);

  const control = (key: string) => {
    const id = `deal-${key}`;
    const error = errors[key];
    return {
      id,
      "aria-invalid": error ? true : undefined,
      "aria-describedby": error ? `${id}-error` : undefined,
    };
  };
  const error = (key: string) =>
    errors[key] ? <FieldError id={`deal-${key}-error`}>{errors[key]}</FieldError> : null;

  const focusFirst = (keys: string[]) => {
    const first = keys[0];
    if (first) document.getElementById(`deal-${first.replace(/^customFields\./, "custom-")}`)?.focus();
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const local = {
      ...validateDeal(values, t),
      ...invalidNumberErrors(values.customFields, tr("invalidNumber")),
    };
    if (Object.keys(local).length) {
      setErrors(local);
      focusFirst(Object.keys(local));
      return;
    }
    setPending(true);
    setErrors({});
    try {
      if (deal) {
        const body = dealBody(values, { initial: initial.current, closedStage });
        if (Object.keys(body).length)
          await api.patch(`/deals/${deal.id}`, { ...body, version: deal.version });
        toast.success(t("saved"));
        await queryClient.invalidateQueries({ queryKey: dealKeys.all });
        await navigate({ to: "/deals/$id", params: { id: deal.id } });
      } else {
        const created = await api.post<Deal>("/deals", dealBody(values, { closedStage }));
        toast.success(t("created"));
        void queryClient.invalidateQueries({ queryKey: dealKeys.all });
        await navigate({ to: "/deals/$id", params: { id: created.id } });
      }
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 409 && !failure.fields) setConflict(true);
      else {
        const fieldErrors = errorsOf(failure);
        if (fieldErrors.contacts) fieldErrors.contact = fieldErrors.contacts;
        setErrors(fieldErrors);
        toast.error(errorMessage(failure));
        focusFirst(Object.keys(fieldErrors));
      }
    } finally {
      setPending(false);
    }
  };

  const customInput = (field: FieldDescriptor) => {
    const key = customKeyOf(field.key);
    const id = `deal-custom-${key}`;
    const fieldError = errors[`customFields.${key}`] ?? errors[field.key];
    return (
      <Field
        key={field.key}
        data-invalid={!!fieldError}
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
          invalid={!!fieldError}
          describedBy={fieldError ? `${id}-error` : field.description ? `${id}-description` : undefined}
          onChange={(value) => set("customFields", { ...values.customFields, [key]: value })}
        />
        {field.description ? (
          <FieldDescription id={`${id}-description`}>{field.description}</FieldDescription>
        ) : null}
        {fieldError ? <FieldError id={`${id}-error`}>{fieldError}</FieldError> : null}
      </Field>
    );
  };

  const probabilityHint =
    stage?.probability !== null && stage?.probability !== undefined
      ? t("probabilityHint", { value: `${stage.probability} %` })
      : t("probabilityHintNone");
  const sections = catalog.data ? groupCustomFields(catalog.data.fields, catalog.data.groups) : [];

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
      <Section title={t("dealSection")}>
        <Field data-invalid={!!errors.title} className="sm:col-span-2">
          <FieldLabel htmlFor="deal-title">
            {t("titleLabel")}
            <span aria-hidden> *</span>
          </FieldLabel>
          <Input
            {...control("title")}
            value={values.title}
            maxLength={500}
            disabled={!writable("title")}
            onChange={(event) => set("title", event.target.value)}
          />
          {error("title")}
        </Field>
        <Field data-invalid={!!errors.pipelineId}>
          <FieldLabel htmlFor="deal-pipelineId">{t("pipeline")}</FieldLabel>
          <Select
            value={values.pipelineId}
            disabled={!writable("pipelineId")}
            onValueChange={(pipelineId) =>
              setValues((current) => ({
                ...current,
                pipelineId,
                stageId: firstOpenStage(pipelines.find((candidate) => candidate.id === pipelineId)),
              }))
            }
          >
            <SelectTrigger {...control("pipelineId")} className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {choosable.map((candidate) => (
                <SelectItem key={candidate.id} value={candidate.id}>
                  {candidate.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {error("pipelineId")}
        </Field>
        <Field data-invalid={!!errors.stageId}>
          <FieldLabel htmlFor="deal-stageId">{t("stage")}</FieldLabel>
          <Select
            value={values.stageId}
            disabled={!writable("stageId")}
            onValueChange={(stageId) => set("stageId", stageId)}
          >
            <SelectTrigger {...control("stageId")} className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {(pipeline?.stages ?? []).map((candidate) => (
                <SelectItem key={candidate.id} value={candidate.id}>
                  <StageDot color={candidate.color} />
                  {candidate.name}
                  {candidate.kind !== "open" ? (
                    <span className="text-muted-foreground">· {t(`kind_${candidate.kind}`)}</span>
                  ) : null}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {error("stageId")}
        </Field>
        <Field data-invalid={!!errors.description} className="sm:col-span-2">
          <FieldLabel htmlFor="deal-description">{t("description")}</FieldLabel>
          <Textarea
            {...control("description")}
            rows={4}
            value={values.description}
            disabled={!writable("description")}
            onChange={(event) => set("description", event.target.value)}
          />
          {error("description")}
        </Field>
      </Section>
      <Section title={t("moneySection")}>
        <Field data-invalid={!!errors.amount}>
          <FieldLabel htmlFor="deal-amount">{t("amount")}</FieldLabel>
          <Input
            {...control("amount")}
            type="number"
            inputMode="decimal"
            min={0}
            step="0.01"
            value={values.amount}
            disabled={!writable("amount")}
            onChange={(event) => set("amount", event.target.value)}
          />
          {error("amount")}
        </Field>
        <Field data-invalid={!!errors.currency}>
          <FieldLabel htmlFor="deal-currency">{t("currency")}</FieldLabel>
          <Input
            {...control("currency")}
            value={values.currency}
            maxLength={3}
            autoCapitalize="characters"
            className="uppercase"
            disabled={!writable("currency")}
            onChange={(event) => set("currency", event.target.value.toUpperCase())}
          />
          {error("currency")}
        </Field>
        <Field data-invalid={!!errors.probability}>
          <FieldLabel htmlFor="deal-probability">{t("probability")}</FieldLabel>
          <Input
            id="deal-probability"
            type="number"
            inputMode="numeric"
            min={0}
            max={100}
            step={1}
            value={values.probability}
            placeholder={
              stage?.probability !== null && stage?.probability !== undefined ? String(stage.probability) : ""
            }
            disabled={!writable("probability")}
            aria-invalid={errors.probability ? true : undefined}
            aria-describedby={errors.probability ? "deal-probability-error" : "deal-probability-hint"}
            onChange={(event) => set("probability", event.target.value)}
          />
          <FieldDescription id="deal-probability-hint">{probabilityHint}</FieldDescription>
          {error("probability")}
        </Field>
        <Field data-invalid={!!errors.expectedCloseDate}>
          <FieldLabel htmlFor="deal-expectedCloseDate">{t("expectedCloseDate")}</FieldLabel>
          <Input
            {...control("expectedCloseDate")}
            type="date"
            value={values.expectedCloseDate}
            disabled={!writable("expectedCloseDate")}
            onChange={(event) => set("expectedCloseDate", event.target.value)}
          />
          {error("expectedCloseDate")}
        </Field>
        {closedStage ? (
          <Field data-invalid={!!errors.closedAt}>
            <FieldLabel htmlFor="deal-closedAt">{t("closedAt")}</FieldLabel>
            <Input
              id="deal-closedAt"
              type="date"
              value={values.closedAt}
              disabled={!writable("closedAt")}
              aria-invalid={errors.closedAt ? true : undefined}
              aria-describedby={errors.closedAt ? "deal-closedAt-error" : "deal-closedAt-hint"}
              onChange={(event) => set("closedAt", event.target.value)}
            />
            <FieldDescription id="deal-closedAt-hint">{t("closedAtHint")}</FieldDescription>
            {error("closedAt")}
          </Field>
        ) : null}
      </Section>
      <Section title={t("relationsSection")}>
        <Field data-invalid={!!errors.organizationId}>
          <FieldLabel htmlFor="deal-organizationId">{t("organization")}</FieldLabel>
          <RecordPicker
            {...control("organizationId")}
            entityType="organization"
            value={values.organization}
            noneLabel={tc("remove")}
            disabled={!writable("organizationId")}
            onChange={(organization) => set("organization", organization)}
          />
          {error("organizationId")}
        </Field>
        {deal ? null : (
          <>
            <Field data-invalid={!!errors.contact}>
              <FieldLabel htmlFor="deal-contact">{t("contact")}</FieldLabel>
              <RecordPicker
                {...control("contact")}
                entityType="contact"
                value={values.contact}
                noneLabel={tc("remove")}
                disabled={!writable("contactIds")}
                onChange={(contact) => set("contact", contact)}
              />
              {error("contact")}
            </Field>
            {values.contact ? (
              <Field>
                <FieldLabel htmlFor="deal-role">{t("role")}</FieldLabel>
                <Input
                  id="deal-role"
                  value={values.role}
                  maxLength={200}
                  placeholder={t("rolePlaceholder")}
                  onChange={(event) => set("role", event.target.value)}
                />
              </Field>
            ) : null}
          </>
        )}
      </Section>
      <Section title={t("ownership")}>
        <Field data-invalid={!!errors.ownerId}>
          <FieldLabel htmlFor="deal-ownerId">{tc("owner")}</FieldLabel>
          <UserPicker
            {...control("ownerId")}
            value={values.owner}
            disabled={!writable("ownerId")}
            noneLabel={tc("none")}
            onChange={(owner) => set("owner", owner)}
          />
          {error("ownerId")}
        </Field>
        <Field data-invalid={!!errors.teamId}>
          <FieldLabel htmlFor="deal-teamId">{tc("team")}</FieldLabel>
          <TeamPicker
            {...control("teamId")}
            value={values.team}
            disabled={!writable("teamId")}
            noneLabel={tc("none")}
            onChange={(team) => set("team", team)}
          />
          {error("teamId")}
        </Field>
        <Field data-invalid={!!errors.tags} className="sm:col-span-2">
          <FieldLabel htmlFor="deal-tags">{tc("tags")}</FieldLabel>
          <TagInput
            id="deal-tags"
            value={values.tags}
            disabled={!writable("tags")}
            onChange={(tags) => set("tags", tags)}
          />
          {error("tags")}
        </Field>
      </Section>
      {sections.map((section) => (
        <Section key={section.id ?? "other"} title={section.name ?? t("properties")}>
          {section.fields.map(customInput)}
        </Section>
      ))}
      <div className="bg-background/95 sticky bottom-0 flex justify-end gap-2 border-t py-3 backdrop-blur">
        <Button asChild variant="outline">
          <Link to={deal ? `/deals/${deal.id}` : "/deals"}>{tc("cancel")}</Link>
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

function NewDealPage() {
  const t = useT(dealMessages);
  const isMember = useHasRole("member");
  const prefill = newDealRoute.useSearch();
  const pipelines = useQuery(pipelinesQuery);
  if (!isMember) return <NotAllowed back="/deals" />;
  if (pipelines.isPending) return <LoadingState />;
  if (pipelines.isError)
    return <ErrorState error={pipelines.error} onRetry={() => void pipelines.refetch()} />;
  if (!pipelines.data.some((pipeline) => pipeline.isActive)) {
    return (
      <Page>
        <EmptyState title={t("noPipelines")} description={t("noPipelinesText")} />
      </Page>
    );
  }
  return (
    <Page className="max-w-4xl">
      <PageHeader title={t("newDealTitle")} />
      <DealForm pipelines={pipelines.data} prefill={prefill} />
    </Page>
  );
}

function EditDealPage() {
  const t = useT(dealMessages);
  const isMember = useHasRole("member");
  const { id } = editDealRoute.useParams();
  const deal = useQuery(dealQuery(id));
  const pipelines = useQuery(pipelinesQuery);
  if (deal.isPending || pipelines.isPending) return <LoadingState />;
  if (deal.isError) return <ErrorState error={deal.error} onRetry={() => void deal.refetch()} />;
  if (pipelines.isError)
    return <ErrorState error={pipelines.error} onRetry={() => void pipelines.refetch()} />;
  if (!isMember || !levelAtLeast(deal.data.access, "write") || deal.data.deletedAt)
    return <NotAllowed back={`/deals/${id}`} />;
  return (
    <Page className="max-w-4xl">
      <PageHeader title={t("editDealTitle", { name: deal.data.title })} />
      <DealForm
        key={`${deal.data.id}:${deal.data.version}`}
        deal={deal.data}
        pipelines={pipelines.data}
        onReload={() => void deal.refetch()}
      />
    </Page>
  );
}

const optionalId = z.uuid().optional().catch(undefined);

export const newDealRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/deals/new",
  validateSearch: z.object({
    pipelineId: optionalId,
    stageId: optionalId,
    organizationId: optionalId,
    contactId: optionalId,
  }),
  component: NewDealPage,
});

export const editDealRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/deals/$id/edit",
  component: EditDealPage,
});
