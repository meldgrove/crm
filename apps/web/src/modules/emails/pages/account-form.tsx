import { useId, type FormEvent } from "react";
import { toast } from "sonner";
import type { EmailAccount, EmailAccountPatch, MailSecurity } from "@crm/shared/api/email-accounts";
import { MAIL_SECURITY } from "@crm/shared/api/email-accounts";
import { Button } from "@meldgrove/ui/button";
import {
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@meldgrove/ui/dialog";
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
import { SecretInput } from "@meldgrove/ui/secret-input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@meldgrove/ui/select";
import { Spinner } from "@meldgrove/ui/spinner";
import { Switch } from "@meldgrove/ui/switch";
import { DraftConflict, useDraft } from "@/components/draft";
import { errorMessage } from "@/lib/api";
import { useT } from "@/i18n";
import { common } from "@/i18n/common";
import { useSaveEmailAccount, useTeams } from "../api";
import { messages } from "../messages";

const SMTP_PORTS: Record<MailSecurity, number> = { tls: 465, starttls: 587, none: 25 };
const IMAP_PORTS: Record<MailSecurity, number> = { tls: 993, starttls: 143, none: 143 };

/** The port to show after the security changed: the new default, unless someone typed another port. */
export function nextPort(
  current: string,
  from: MailSecurity,
  to: MailSecurity,
  ports: Record<MailSecurity, number>,
) {
  return current === "" || Number(current) === ports[from] ? String(ports[to]) : current;
}

function ErrorText({ errors }: { errors?: string[] }) {
  return <FieldError errors={errors?.map((message) => ({ message }))} />;
}

/** A write-only password: empty keeps the saved one; "remove" clears it. */
function PasswordField(props: {
  id: string;
  label: string;
  saved: boolean;
  value: string;
  cleared: boolean;
  onChange: (value: string) => void;
  onClear: (cleared: boolean) => void;
  errors?: string[];
}) {
  const t = useT(messages);
  return (
    <Field data-invalid={props.errors ? true : undefined}>
      <FieldLabel htmlFor={props.id}>{props.label}</FieldLabel>
      <SecretInput
        id={props.id}
        autoComplete="new-password"
        value={props.value}
        onChange={(event) => {
          props.onChange(event.target.value);
          props.onClear(false);
        }}
        maxLength={1000}
        aria-describedby={props.saved ? `${props.id}-hint` : undefined}
      />
      {props.saved ? (
        <FieldDescription id={`${props.id}-hint`} className="flex flex-wrap items-center gap-x-2">
          <span>{props.cleared ? t("passwordCleared") : t("passwordSaved")}</span>
          {!props.cleared ? (
            <Button
              type="button"
              variant="link"
              size="sm"
              className="h-auto p-0"
              onClick={() => {
                props.onChange("");
                props.onClear(true);
              }}
            >
              {t("clearPassword")}
            </Button>
          ) : null}
        </FieldDescription>
      ) : null}
      <ErrorText errors={props.errors} />
    </Field>
  );
}

function SecuritySelect(props: { id: string; value: MailSecurity; onChange: (value: MailSecurity) => void }) {
  const t = useT(messages);
  return (
    <Select value={props.value} onValueChange={(value) => props.onChange(value as MailSecurity)}>
      <SelectTrigger id={props.id} className="w-full">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {MAIL_SECURITY.map((security) => (
          <SelectItem key={security} value={security}>
            {t(`security_${security}`)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** A saved password is never shown; what is typed replaces it. */
const accountValues = (account?: EmailAccount) => ({
  name: account?.name ?? "",
  teamId: account?.team?.id ?? "organization",
  fromName: account?.fromName ?? "",
  fromEmail: account?.fromEmail ?? "",
  replyTo: account?.replyTo ?? "",
  isDefault: account?.isDefault ?? false,
  isActive: account?.isActive ?? true,
  sendRatePerMinute: String(account?.sendRatePerMinute ?? 120),
  smtpHost: account?.smtpHost ?? "",
  smtpPort: String(account?.smtpPort ?? 587),
  smtpSecurity: (account?.smtpSecurity ?? "starttls") as MailSecurity,
  smtpUser: account?.smtpUser ?? "",
  smtpPassword: "",
  smtpPasswordCleared: false,
  imapEnabled: account?.imapEnabled ?? false,
  imapHost: account?.imapHost ?? "",
  imapPort: String(account?.imapPort ?? 993),
  imapSecurity: (account?.imapSecurity ?? "tls") as MailSecurity,
  imapUser: account?.imapUser ?? "",
  imapPassword: "",
  imapPasswordCleared: false,
  imapMailbox: account?.imapMailbox ?? "INBOX",
  trustedAuthservId: account?.trustedAuthservId ?? "",
});

/** Creates or edits an email account: sender, SMTP, and the IMAP logging mailbox. */
export function AccountForm(props: { account: EmailAccount | null; onDone: () => void }) {
  const t = useT(messages);
  const tc = useT(common);
  const id = useId();
  const save = useSaveEmailAccount();
  const teams = useTeams();
  const account = props.account;
  const {
    values: form,
    set,
    setValues: setForm,
    errors: fields,
    conflict,
    reload,
    save: saveDraft,
  } = useDraft(account ?? undefined, accountValues);
  const invalid = (key: string) => (fields[key] ? true : undefined);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (conflict) return;
    const password = (value: string, cleared: boolean) => (cleared ? null : value ? value : undefined);
    const input: EmailAccountPatch = {
      name: form.name.trim(),
      teamId: form.teamId === "organization" ? null : form.teamId,
      fromName: form.fromName.trim(),
      fromEmail: form.fromEmail.trim(),
      replyTo: form.replyTo.trim() || null,
      isDefault: form.isDefault,
      isActive: form.isActive,
      sendRatePerMinute: Number(form.sendRatePerMinute),
      smtpHost: form.smtpHost.trim(),
      smtpPort: Number(form.smtpPort),
      smtpSecurity: form.smtpSecurity,
      smtpUser: form.smtpUser.trim() || null,
      smtpPassword: password(form.smtpPassword, form.smtpPasswordCleared),
      imapEnabled: form.imapEnabled,
      imapHost: form.imapHost.trim() || null,
      imapPort: form.imapPort ? Number(form.imapPort) : null,
      imapSecurity: form.imapSecurity,
      imapUser: form.imapUser.trim() || null,
      imapPassword: password(form.imapPassword, form.imapPasswordCleared),
      imapMailbox: form.imapMailbox.trim() || null,
      trustedAuthservId: form.trustedAuthservId.trim() || null,
    };
    try {
      await saveDraft(() => save.mutateAsync({ id: account?.id, ...input }));
      toast.success(t("accountSaved"));
      props.onDone();
    } catch (error) {
      toast.error(errorMessage(error));
    }
  };

  const text = (
    key: keyof typeof form,
    label: string,
    options: {
      type?: string;
      hint?: string;
      required?: boolean;
      max?: number;
      inputMode?: "numeric" | "email";
    } = {},
  ) => (
    <Field data-invalid={invalid(key)}>
      <FieldLabel htmlFor={`${id}-${key}`}>{label}</FieldLabel>
      <Input
        id={`${id}-${key}`}
        type={options.type ?? "text"}
        inputMode={options.inputMode}
        value={form[key] as string}
        onChange={(event) => set(key, event.target.value as never)}
        required={options.required}
        maxLength={options.max ?? 320}
        aria-invalid={invalid(key)}
        aria-describedby={options.hint ? `${id}-${key}-hint` : undefined}
        spellCheck={false}
      />
      {options.hint ? <FieldDescription id={`${id}-${key}-hint`}>{options.hint}</FieldDescription> : null}
      <ErrorText errors={fields[key]} />
    </Field>
  );

  return (
    <form onSubmit={(event) => void submit(event)} className="grid min-w-0 gap-6" noValidate>
      <DialogHeader>
        <DialogTitle>{account ? t("editAccount") : t("addAccount")}</DialogTitle>
        <DialogDescription>{t("accountsDescription")}</DialogDescription>
      </DialogHeader>
      <FieldGroup className="gap-4">
        {text("name", t("accountName"), { hint: t("accountNameHint"), required: true, max: 200 })}
        <Field data-invalid={invalid("teamId")}>
          <FieldLabel htmlFor={`${id}-team`}>{t("accountTeam")}</FieldLabel>
          <Select value={form.teamId} onValueChange={(value) => set("teamId", value)}>
            <SelectTrigger id={`${id}-team`} className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="organization">{t("organizationWide")}</SelectItem>
              {(teams.data ?? []).map((team) => (
                <SelectItem key={team.id} value={team.id}>
                  {team.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <ErrorText errors={fields.teamId} />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          {text("fromName", t("fromName"), { required: true, max: 200 })}
          {text("fromEmail", t("fromEmail"), { type: "email", required: true, inputMode: "email" })}
        </div>
        {text("replyTo", t("replyTo"), { type: "email", hint: t("replyToHint"), inputMode: "email" })}
        {text("sendRatePerMinute", t("sendRate"), {
          type: "number",
          hint: t("sendRateHint"),
          inputMode: "numeric",
        })}
        <Field orientation="horizontal">
          <Switch
            id={`${id}-default`}
            checked={form.isDefault}
            onCheckedChange={(value) => set("isDefault", value)}
          />
          <FieldContent>
            <FieldLabel htmlFor={`${id}-default`}>{t("isDefault")}</FieldLabel>
            <FieldDescription>{t("isDefaultHint")}</FieldDescription>
          </FieldContent>
        </Field>
        <Field orientation="horizontal">
          <Switch
            id={`${id}-active`}
            checked={form.isActive}
            onCheckedChange={(value) => set("isActive", value)}
          />
          <FieldLabel htmlFor={`${id}-active`}>{t("isActive")}</FieldLabel>
        </Field>
      </FieldGroup>

      <FieldSet className="gap-4">
        <FieldLegend>{t("smtpSection")}</FieldLegend>
        <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_7rem]">
          {text("smtpHost", t("host"), { required: true, max: 255 })}
          {text("smtpPort", t("port"), { type: "number", inputMode: "numeric" })}
        </div>
        <Field>
          <FieldLabel htmlFor={`${id}-smtpSecurity`}>{t("security")}</FieldLabel>
          <SecuritySelect
            id={`${id}-smtpSecurity`}
            value={form.smtpSecurity}
            onChange={(value) =>
              setForm((current) => ({
                ...current,
                smtpSecurity: value,
                smtpPort: nextPort(current.smtpPort, current.smtpSecurity, value, SMTP_PORTS),
              }))
            }
          />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          {text("smtpUser", t("user"))}
          <PasswordField
            id={`${id}-smtpPassword`}
            label={t("password")}
            saved={account?.hasSmtpPassword ?? false}
            value={form.smtpPassword}
            cleared={form.smtpPasswordCleared}
            onChange={(value) => set("smtpPassword", value)}
            onClear={(value) => set("smtpPasswordCleared", value)}
            errors={fields.smtpPassword}
          />
        </div>
      </FieldSet>

      <FieldSet className="gap-4">
        <FieldLegend>{t("imapSection")}</FieldLegend>
        <FieldDescription>{t("imapSectionHint")}</FieldDescription>
        <Field orientation="horizontal">
          <Switch
            id={`${id}-imap`}
            checked={form.imapEnabled}
            onCheckedChange={(value) => set("imapEnabled", value)}
          />
          <FieldLabel htmlFor={`${id}-imap`}>{t("imapEnabled")}</FieldLabel>
        </Field>
        {form.imapEnabled ? (
          <>
            <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_7rem]">
              {text("imapHost", t("host"), { required: true, max: 255 })}
              {text("imapPort", t("port"), { type: "number", inputMode: "numeric" })}
            </div>
            <Field>
              <FieldLabel htmlFor={`${id}-imapSecurity`}>{t("security")}</FieldLabel>
              <SecuritySelect
                id={`${id}-imapSecurity`}
                value={form.imapSecurity}
                onChange={(value) =>
                  setForm((current) => ({
                    ...current,
                    imapSecurity: value,
                    imapPort: nextPort(current.imapPort, current.imapSecurity, value, IMAP_PORTS),
                  }))
                }
              />
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              {text("imapUser", t("user"), { required: true })}
              <PasswordField
                id={`${id}-imapPassword`}
                label={t("password")}
                saved={account?.hasImapPassword ?? false}
                value={form.imapPassword}
                cleared={form.imapPasswordCleared}
                onChange={(value) => set("imapPassword", value)}
                onClear={(value) => set("imapPasswordCleared", value)}
                errors={fields.imapPassword}
              />
            </div>
            {text("imapMailbox", t("mailbox"), { max: 500 })}
          </>
        ) : null}
        {text("trustedAuthservId", t("trustedAuthservId"), { hint: t("trustedAuthservIdHint"), max: 255 })}
      </FieldSet>

      {conflict ? <DraftConflict onReload={reload} /> : null}
      <DialogFooter className="gap-2">
        <DialogClose asChild>
          <Button type="button" variant="outline">
            {tc("cancel")}
          </Button>
        </DialogClose>
        <Button type="submit" disabled={save.isPending || conflict}>
          {save.isPending ? <Spinner /> : null}
          {save.isPending ? tc("saving") : tc("save")}
        </Button>
      </DialogFooter>
    </form>
  );
}
