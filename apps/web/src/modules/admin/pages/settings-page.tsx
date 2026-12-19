import { MODULE_NAMES, type ModuleName, type ModuleSettings } from "@crm/shared/api/modules";
import type { Me } from "@crm/shared/api/me";
import { ConfirmDialog } from "@meldgrove/ui/confirm-dialog";
import type { ActivityType } from "@crm/shared/api/activities";
import { messages as activityMessages } from "@/modules/activities/messages";
import { useState, type FormEvent, type ReactNode } from "react";
import { toast } from "sonner";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import type { AnonymousTotals } from "@crm/shared/api/privacy";
import { Checkbox } from "@meldgrove/ui/checkbox";
import {
  retentionKeys,
  settingsFormSchema,
  type OrganizationSettings,
  type SettingsResponse,
} from "@crm/shared/api/settings";
import { LOCALES, type Locale } from "@crm/shared/locales";
import { Page, PageHeader } from "@meldgrove/ui/page";
import { ErrorState, LoadingState } from "@meldgrove/ui/states";
import { Button } from "@meldgrove/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@meldgrove/ui/card";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@meldgrove/ui/field";
import { Input } from "@meldgrove/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@meldgrove/ui/select";
import { Spinner } from "@meldgrove/ui/spinner";
import { Switch } from "@meldgrove/ui/switch";
import { Textarea } from "@meldgrove/ui/textarea";
import { DraftConflict, useDraft } from "@/components/draft";
import { SwitcherSettings } from "@/components/switching";
import { useMe, useFormatter, meQuery } from "@/hooks/use-me";
import { api, errorMessage } from "@/lib/api";
import { loadFailed } from "@/lib/records";
import { useLocale, useT } from "@/i18n";
import { useOrganizationSettings, useSaveSettings } from "../api";
import { settingsMessages, moduleMessages } from "../messages";
import { TimeZoneSelect } from "../components/time-zone-select";
import { HtmlPreview } from "../components/html-preview";
import { UpdatesSettingsCard } from "@meldgrove/ui/updates";

type FormValues = Pick<OrganizationSettings, (typeof retentionKeys)[number]> & {
  organizationName: string;
  defaultCurrency: string;
  defaultTimeZone: string;
  defaultLocale: Locale;
  emailSignatureHtml: string;
  brandColor: string;
  logoUrl: string;
  privacyPolicyUrl: string;
  createContactsFromEmail: boolean;
  requireTwoFactor: boolean;
};

const KEYS: (keyof FormValues)[] = [
  "organizationName",
  "defaultCurrency",
  "defaultTimeZone",
  "defaultLocale",
  "emailSignatureHtml",
  "brandColor",
  "logoUrl",
  "privacyPolicyUrl",
  "createContactsFromEmail",
  "requireTwoFactor",
  ...retentionKeys,
];

function valuesOf(settings: OrganizationSettings): FormValues {
  return Object.fromEntries(KEYS.map((key) => [key, settings[key]])) as FormValues;
}

function Section(props: { title: string; description?: string; children: ReactNode }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{props.title}</CardTitle>
        {props.description ? <CardDescription>{props.description}</CardDescription> : null}
      </CardHeader>
      <CardContent>
        <FieldGroup>{props.children}</FieldGroup>
      </CardContent>
    </Card>
  );
}

function ModuleSettingsCard() {
  const me = useMe();
  const t = useT(moduleMessages);
  const client = useQueryClient();
  const [confirm, setConfirm] = useState(false);
  const save = useMutation({
    mutationFn: ({ name, enabled }: { name: ModuleName; enabled: boolean }) =>
      api.put<ModuleSettings>(`/modules/${name}`, { enabled }),
    onSuccess: async (modules) => {
      await client.cancelQueries({ queryKey: meQuery.queryKey });
      client.setQueryData<Me>(meQuery.queryKey, (current) => (current ? { ...current, modules } : current));
      client.removeQueries({ type: "inactive", predicate: (q) => q.queryKey[0] !== "me" });
      void client.invalidateQueries({ queryKey: ["notifications"] });
      toast.success(t("saved"));
    },
    onError: (error) => toast.error(errorMessage(error)),
  });
  return (
    <Section title={t("title")} description={t("details")}>
      {MODULE_NAMES.map((name) => (
        <Field key={name} orientation="horizontal">
          <FieldContent>
            <FieldLabel htmlFor={`module-${name}`}>{t(name)}</FieldLabel>
            <FieldDescription>{t(`${name}Hint`)}</FieldDescription>
          </FieldContent>
          <Switch
            id={`module-${name}`}
            checked={me.modules?.[name] ?? true}
            disabled={save.isPending}
            onCheckedChange={(enabled) => {
              if (name === "automation" && !enabled) setConfirm(true);
              else save.mutate({ name, enabled });
            }}
          />
        </Field>
      ))}
      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        title={t("stopTitle")}
        description={t("stopText")}
        confirmLabel={t("stop")}
        onConfirm={async () => {
          await save.mutateAsync({ name: "automation", enabled: false });
        }}
      />
    </Section>
  );
}

function currencyName(code: string, locale: string): string | null {
  if (!/^[A-Z]{3}$/.test(code)) return null;
  try {
    const name = new Intl.DisplayNames([locale], { type: "currency" }).of(code);
    return name && name !== code ? name : null;
  } catch {
    return null;
  }
}

function SettingsForm({ settings }: { settings: SettingsResponse }) {
  const t = useT(settingsMessages);
  const locale = useLocale();
  const save = useSaveSettings();
  const draft = useDraft(settings, (saved = settings) => valuesOf(saved.values));
  const { initial = draft.values, values, set, errors: fields, setErrors: setFields, conflict } = draft;
  const [error, setError] = useState<string | null>(null);
  const changed = KEYS.filter((key) => values[key] !== initial[key]);
  const [confirmed, setConfirmed] = useState(false);
  const destructive = retentionKeys.some((key) => changed.includes(key) && values[key] > 0);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (conflict || (destructive && !confirmed)) return;
    setError(null);
    const parsed = settingsFormSchema.safeParse(values);
    if (!parsed.success) {
      const next: Record<string, string[]> = {};
      for (const issue of parsed.error.issues) (next[String(issue.path[0])] ??= []).push(issue.message);
      setFields(next);
      return;
    }
    try {
      await draft.save(() =>
        save.mutateAsync(Object.fromEntries(changed.map((key) => [key, parsed.data[key]]))),
      );
      toast.success(t("saved"));
    } catch (cause) {
      setError(errorMessage(cause));
    }
  };

  const fieldError = (key: keyof FormValues) =>
    fields[key] ? <FieldError id={`${key}-error`}>{fields[key]![0]}</FieldError> : null;
  const text = (key: keyof FormValues, label: string, hint?: string, type = "text") => (
    <Field data-invalid={Boolean(fields[key])}>
      <FieldLabel htmlFor={key}>{label}</FieldLabel>
      <Input
        id={key}
        type={type}
        value={values[key] as string}
        aria-invalid={Boolean(fields[key])}
        onChange={(event) => set(key, event.target.value as never)}
      />
      {hint ? <FieldDescription>{hint}</FieldDescription> : null}
      {fieldError(key)}
    </Field>
  );
  const toggle = (key: "createContactsFromEmail" | "requireTwoFactor", label: string, hint: string) => (
    <Field orientation="horizontal">
      <FieldContent>
        <FieldLabel htmlFor={key}>{label}</FieldLabel>
        <FieldDescription>{hint}</FieldDescription>
      </FieldContent>
      <Switch id={key} checked={values[key]} onCheckedChange={(value) => set(key, value)} />
    </Field>
  );
  const brandValid = /^#[0-9a-fA-F]{6}$/.test(values.brandColor);
  const currency = currencyName(values.defaultCurrency, locale);

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-6">
      <Section title={t("organization")}>{text("organizationName", t("organizationName"))}</Section>

      <Section title={t("regional")} description={t("regionalText")}>
        <Field data-invalid={Boolean(fields.defaultTimeZone)}>
          <FieldLabel htmlFor="defaultTimeZone">{t("timeZone")}</FieldLabel>
          <TimeZoneSelect
            id="defaultTimeZone"
            value={values.defaultTimeZone}
            onChange={(value) => set("defaultTimeZone", value)}
            placeholder={t("searchTimeZone")}
            empty={t("noTimeZone")}
            invalid={Boolean(fields.defaultTimeZone)}
          />
          {fieldError("defaultTimeZone")}
        </Field>
        <Field data-invalid={Boolean(fields.defaultCurrency)}>
          <FieldLabel htmlFor="defaultCurrency">{t("currency")}</FieldLabel>
          <Input
            id="defaultCurrency"
            className="w-28 uppercase"
            maxLength={3}
            autoComplete="off"
            value={values.defaultCurrency}
            aria-invalid={Boolean(fields.defaultCurrency)}
            onChange={(event) => set("defaultCurrency", event.target.value.toUpperCase())}
          />
          <FieldDescription>
            {currency ? `${currency} · ${t("currencyHint")}` : t("currencyHint")}
          </FieldDescription>
          {fieldError("defaultCurrency")}
        </Field>
        <Field>
          <FieldLabel htmlFor="defaultLocale">{t("locale")}</FieldLabel>
          <Select
            value={values.defaultLocale}
            onValueChange={(value) => set("defaultLocale", value as Locale)}
          >
            <SelectTrigger id="defaultLocale" className="w-full sm:w-56">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {LOCALES.map((value) => (
                <SelectItem key={value} value={value}>
                  {value === "de" ? t("german") : t("english")}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
      </Section>

      <Section title={t("branding")}>
        <Field data-invalid={Boolean(fields.brandColor)}>
          <FieldLabel htmlFor="brandColor">{t("brandColor")}</FieldLabel>
          <div className="flex flex-wrap items-center gap-3">
            <input
              type="color"
              aria-label={t("brandColor")}
              className="h-9 w-12 cursor-pointer rounded-md border bg-transparent p-1"
              value={brandValid ? values.brandColor : "#000000"}
              onChange={(event) => set("brandColor", event.target.value)}
            />
            <Input
              id="brandColor"
              className="w-32 font-mono"
              maxLength={7}
              value={values.brandColor}
              aria-invalid={Boolean(fields.brandColor)}
              onChange={(event) => set("brandColor", event.target.value)}
            />
            <div className="flex items-center gap-2" aria-label={t("brandPreview")} role="img">
              <span
                className="inline-flex h-9 items-center rounded-md px-4 text-sm font-semibold text-white"
                style={{ backgroundColor: brandValid ? values.brandColor : undefined }}
              >
                {t("brandButton")}
              </span>
            </div>
          </div>
          {fieldError("brandColor")}
        </Field>
        {text("logoUrl", t("logoUrl"), t("logoHint"), "url")}
        {values.logoUrl && /^https?:\/\//.test(values.logoUrl) ? (
          <img src={values.logoUrl} alt="" className="h-12 max-w-48 rounded border object-contain p-1" />
        ) : null}
        {text("privacyPolicyUrl", t("privacyUrl"), t("privacyHint"), "url")}
      </Section>

      <Section title={t("signature")} description={t("signatureHint")}>
        <Field data-invalid={Boolean(fields.emailSignatureHtml)}>
          <FieldLabel htmlFor="emailSignatureHtml">{t("signature")}</FieldLabel>
          <Textarea
            id="emailSignatureHtml"
            className="min-h-32 font-mono text-xs"
            spellCheck={false}
            value={values.emailSignatureHtml}
            aria-invalid={Boolean(fields.emailSignatureHtml)}
            onChange={(event) => set("emailSignatureHtml", event.target.value)}
          />
          {fieldError("emailSignatureHtml")}
        </Field>
        {values.emailSignatureHtml.trim() ? (
          <div className="grid gap-2">
            <span className="text-sm font-medium">{t("signaturePreview")}</span>
            <HtmlPreview html={values.emailSignatureHtml} title={t("signaturePreview")} />
          </div>
        ) : null}
      </Section>

      <Section title={t("features")}>
        {toggle("createContactsFromEmail", t("createContactsFromEmail"), t("createContactsFromEmailHint"))}
      </Section>

      <Section title={t("retention")} description={t("retentionHint")}>
        {retentionKeys.map((key) => (
          <Field key={key} data-invalid={!!fields[key]}>
            <FieldLabel htmlFor={key}>{t(key)}</FieldLabel>
            <Input
              className="max-w-40"
              id={key}
              type="number"
              min={0}
              max={36500}
              value={values[key] || ""}
              placeholder="0"
              aria-invalid={!!fields[key]}
              onChange={(event) => {
                setConfirmed(false);
                set(key, Number(event.target.value));
              }}
            />
            {fieldError(key)}
          </Field>
        ))}
        <FieldDescription>{t("retentionScope")}</FieldDescription>
        {destructive ? (
          <Field orientation="horizontal">
            <Checkbox
              id="confirm-retention"
              checked={confirmed}
              onCheckedChange={(v) => setConfirmed(v === true)}
            />
            <FieldLabel htmlFor="confirm-retention">{t("retentionConfirm")}</FieldLabel>
          </Field>
        ) : null}
        <Totals />
      </Section>
      <Section title={t("security")}>
        {toggle("requireTwoFactor", t("requireTwoFactor"), t("requireTwoFactorHint"))}
      </Section>

      <div className="bg-background/95 sticky bottom-0 z-10 -mx-4 flex flex-wrap items-center justify-end gap-2 border-t px-4 py-3 backdrop-blur md:-mx-6 md:px-6">
        {conflict ? <DraftConflict onReload={draft.reload} /> : null}
        {error && Object.keys(fields).length === 0 ? (
          <span role="alert" className="text-destructive mr-auto text-sm">
            {error}
          </span>
        ) : changed.length > 0 ? (
          <span className="text-muted-foreground mr-auto text-sm">{t("unsaved")}</span>
        ) : null}
        <Button
          type="button"
          variant="outline"
          disabled={changed.length === 0 || save.isPending}
          onClick={() => {
            setConfirmed(false);
            draft.reset();
            setError(null);
          }}
        >
          {t("reset")}
        </Button>
        <Button
          type="submit"
          disabled={changed.length === 0 || save.isPending || conflict || (destructive && !confirmed)}
        >
          {save.isPending ? <Spinner /> : null}
          {t("save")}
        </Button>
      </div>
    </form>
  );
}

/** Admin → Settings: the organization's settings catalog as a form. */
export function SettingsPage() {
  const t = useT(settingsMessages);
  const settings = useOrganizationSettings();
  const { user, security } = useMe();
  return (
    <Page className="max-w-3xl">
      <PageHeader title={t("title")} description={t("description")} />
      {settings.isPending ? (
        <LoadingState />
      ) : loadFailed(settings) ? (
        <ErrorState error={settings.error} onRetry={() => void settings.refetch()} />
      ) : (
        <SettingsForm settings={settings.data} />
      )}
      {user.role === "superadmin" && (
        <>
          <ModuleSettingsCard />
          {security.oidc && <SwitcherSettings key={user.id} userId={user.id} />}
          <UpdatesSettingsCard repairCommand="sudo ./meldgrove repair crm" />
        </>
      )}
    </Page>
  );
}

function Totals() {
  const ta = useT(activityMessages);
  const t = useT(settingsMessages);
  const format = useFormatter();
  const totals = useQuery({
    queryKey: ["privacy", "totals"],
    queryFn: () => api.get<AnonymousTotals>("/privacy/totals"),
  });
  if (totals.isError) return <ErrorState error={totals.error} onRetry={() => void totals.refetch()} />;
  if (!totals.data?.items.length) return null;
  return (
    <div>
      <h3 className="mb-2 text-sm font-medium">{t("totals")}</h3>
      <ul className="text-sm">
        {totals.data.items.map((item) => (
          <li key={item.kind + item.year} className="flex justify-between gap-2">
            <span>
              {item.year} · {ta(`type_${item.kind as ActivityType}`)}
            </span>
            <span>{format.number(item.count)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
