import { useId, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { CircleAlert } from "lucide-react";
import type { SystemEmail } from "@crm/shared/api/system-email";
import { Alert, AlertDescription } from "@meldgrove/ui/alert";
import { Button } from "@meldgrove/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@meldgrove/ui/card";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@meldgrove/ui/field";
import { Input } from "@meldgrove/ui/input";
import { initialSecret, SecretField, secretPayload } from "@meldgrove/ui/secret-field";
import { Spinner } from "@meldgrove/ui/spinner";
import { ErrorState, LoadingState } from "@meldgrove/ui/states";
import { useMe } from "@/hooks/use-me";
import { ApiError, errorMessage } from "@/lib/api";
import { useT } from "@/i18n";
import { common } from "@/i18n/common";
import { useSaveSystemEmail, useSystemEmail, useTestSystemEmail } from "../api";
import { messages } from "../messages";

function Notices({ systemEmail }: { systemEmail: SystemEmail }) {
  const t = useT(messages);
  const names = (state: SystemEmail["environment"][number]["state"]) =>
    systemEmail.environment
      .filter((variable) => variable.state === state)
      .map((variable) => variable.name)
      .join(", ");
  const notices = [
    systemEmail.smtpUrlReadable ? "" : t("systemEmailUnreadable"),
    names("not_copied") && t("environmentNotCopied", { names: names("not_copied") }),
    names("ignored") && t("environmentIgnored", { names: names("ignored") }),
  ].filter(Boolean);
  return notices.map((notice) => (
    <Alert key={notice}>
      <CircleAlert aria-hidden />
      <AlertDescription>{notice}</AlertDescription>
    </Alert>
  ));
}

function SystemEmailForm({ systemEmail }: { systemEmail: SystemEmail }) {
  const t = useT(messages);
  const tc = useT(common);
  const id = useId();
  const me = useMe();
  const save = useSaveSystemEmail();
  const test = useTestSystemEmail();
  const [smtpUrl, setSmtpUrl] = useState(initialSecret(systemEmail.hasSmtpUrl));
  const [from, setFrom] = useState(systemEmail.from ?? "");
  const [fields, setFields] = useState<Record<string, string[]>>({});

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setFields({});
    try {
      const saved = await save.mutateAsync({ smtpUrl: secretPayload(smtpUrl), from: from.trim() || null });
      setSmtpUrl(initialSecret(saved.hasSmtpUrl));
      setFrom(saved.from ?? "");
      toast.success(t("systemEmailSaved"));
    } catch (error) {
      if (error instanceof ApiError && error.fields) setFields(error.fields);
      toast.error(errorMessage(error));
    }
  };
  const runTest = async () => {
    try {
      const result = await test.mutateAsync();
      // Success in the person's language; a failure shows the mail server's own answer.
      if (result.ok) toast.success(t("testOk"), { description: t("testSmtpOk", { email: me.user.email }) });
      else toast.error(t("testFailed"), { description: result.message });
    } catch (error) {
      toast.error(errorMessage(error));
    }
  };
  const { sender } = systemEmail;

  return (
    <form onSubmit={(event) => void submit(event)} className="grid min-w-0 gap-4" noValidate>
      <Notices systemEmail={systemEmail} />
      <FieldGroup className="gap-4">
        <SecretField
          id={`${id}-smtpUrl`}
          label={t("smtpUrl")}
          stored={systemEmail.hasSmtpUrl}
          hint={systemEmail.smtpUrlHint}
          value={smtpUrl}
          onChange={setSmtpUrl}
          removable
          placeholder="smtps://user:password@smtp.example.org:465"
          description={t("smtpUrlHint")}
          error={fields.smtpUrl?.join(" ")}
        />
        <Field data-invalid={fields.from ? true : undefined}>
          <FieldLabel htmlFor={`${id}-from`}>{t("systemFrom")}</FieldLabel>
          <Input
            id={`${id}-from`}
            value={from}
            onChange={(event) => setFrom(event.target.value)}
            placeholder="Example Nonprofit <crm@example.org>"
            maxLength={600}
            spellCheck={false}
            aria-invalid={fields.from ? true : undefined}
            aria-describedby={systemEmail.from === null ? `${id}-from-hint` : undefined}
          />
          {systemEmail.from === null ? (
            <FieldDescription id={`${id}-from-hint`}>
              {t("systemFromHint", {
                sender: sender.name ? `${sender.name} <${sender.email}>` : sender.email,
              })}
            </FieldDescription>
          ) : null}
          <FieldError errors={fields.from?.map((message) => ({ message }))} />
        </Field>
      </FieldGroup>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={save.isPending}>
          {save.isPending ? <Spinner /> : null}
          {save.isPending ? tc("saving") : tc("save")}
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={!systemEmail.hasSmtpUrl || test.isPending}
          onClick={() => void runTest()}
        >
          {test.isPending ? <Spinner /> : null}
          {t("testSmtp")}
        </Button>
      </div>
    </form>
  );
}

/** The mail server and sender of messages that no email account applies to. */
export function SystemEmailCard() {
  const t = useT(messages);
  const systemEmail = useSystemEmail();
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("systemEmail")}</CardTitle>
        <CardDescription>{t("systemEmailDescription")}</CardDescription>
      </CardHeader>
      <CardContent>
        {systemEmail.isPending ? (
          <LoadingState />
        ) : systemEmail.isError ? (
          <ErrorState error={systemEmail.error} onRetry={() => void systemEmail.refetch()} />
        ) : (
          <SystemEmailForm systemEmail={systemEmail.data} />
        )}
      </CardContent>
    </Card>
  );
}
