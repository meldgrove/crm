import { useState, type FormEvent } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { LogIn } from "lucide-react";
import type { AcceptInvitationResult, InvitationInfo } from "@crm/shared/api/users";
import { pickLocale } from "@crm/shared/locales";
import { Alert, AlertDescription } from "@meldgrove/ui/alert";
import { Button } from "@meldgrove/ui/button";
import { Input } from "@meldgrove/ui/input";
import { SecretInput } from "@meldgrove/ui/secret-input";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldSeparator,
} from "@meldgrove/ui/field";
import { UIProvider } from "@meldgrove/ui/i18n";
import { Spinner } from "@meldgrove/ui/spinner";
import { LoadingState } from "@meldgrove/ui/states";
import { AuthLayout } from "@/routes/auth/auth-layout";
import { api, ApiError, errorMessage } from "@/lib/api";
import { authClient } from "@/lib/auth-client";
import { LocaleContext, useLocale, useT } from "@/i18n";
import { invitationMessages } from "../messages";

export const invitationQuery = (token: string) => ({
  queryKey: ["admin", "invitation", token] as const,
  queryFn: () => api.get<InvitationInfo>(`/invitations/${encodeURIComponent(token)}`),
  retry: false,
  staleTime: Infinity,
});

function AcceptForm(props: { token: string; info: InvitationInfo }) {
  const t = useT(invitationMessages);
  const locale = useLocale();
  const navigate = useNavigate();
  const client = useQueryClient();
  const [name, setName] = useState(props.info.name);
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [fields, setFields] = useState<Record<string, string[]>>({});
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const mismatch = confirm.length > 0 && confirm !== password;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (password !== confirm) {
      setFields({ confirm: [t("mismatch")] });
      return;
    }
    setPending(true);
    setFields({});
    setError(null);
    try {
      const result = await api.post<AcceptInvitationResult>(
        `/invitations/${encodeURIComponent(props.token)}/accept`,
        { name: name.trim() || undefined, password },
      );
      client.clear();
      await navigate(result.twoFactorRedirect ? { to: "/login/two-factor" } : { to: "/" });
    } catch (cause) {
      if (cause instanceof ApiError && cause.fields) setFields(cause.fields);
      setError(errorMessage(cause));
      setPending(false);
    }
  };

  return (
    <form onSubmit={submit} noValidate>
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor="invite-email">{t("email")}</FieldLabel>
          <Input id="invite-email" type="email" autoComplete="username" value={props.info.email} readOnly />
        </Field>
        <Field data-invalid={Boolean(fields.name)}>
          <FieldLabel htmlFor="invite-name">{t("yourName")}</FieldLabel>
          <Input
            id="invite-name"
            autoComplete="name"
            value={name}
            aria-invalid={Boolean(fields.name)}
            onChange={(event) => setName(event.target.value)}
          />
          {fields.name ? <FieldError>{fields.name[0]}</FieldError> : null}
        </Field>
        <Field data-invalid={Boolean(fields.password)}>
          <FieldLabel htmlFor="invite-password">{t("password")}</FieldLabel>
          <SecretInput
            id="invite-password"
            autoComplete="new-password"
            value={password}
            aria-invalid={Boolean(fields.password)}
            aria-describedby="invite-password-hint"
            onChange={(event) => setPassword(event.target.value)}
          />
          <FieldDescription id="invite-password-hint">{t("passwordHint")}</FieldDescription>
          {fields.password ? <FieldError>{fields.password[0]}</FieldError> : null}
        </Field>
        <Field data-invalid={mismatch || Boolean(fields.confirm)}>
          <FieldLabel htmlFor="invite-confirm">{t("confirm")}</FieldLabel>
          <SecretInput
            id="invite-confirm"
            autoComplete="new-password"
            value={confirm}
            aria-invalid={mismatch || Boolean(fields.confirm)}
            onChange={(event) => setConfirm(event.target.value)}
          />
          {mismatch || fields.confirm ? <FieldError>{t("mismatch")}</FieldError> : null}
        </Field>
        {error && Object.keys(fields).length === 0 ? <FieldError>{error}</FieldError> : null}
        <Button type="submit" disabled={pending || password.length < 10 || mismatch}>
          {pending ? <Spinner /> : null}
          {pending ? t("accepting") : t("accept")}
        </Button>
        <FieldDescription className="text-center">
          {t("expires", {
            date: new Date(props.info.expiresAt).toLocaleString(locale === "de" ? "de-DE" : "en-GB", {
              dateStyle: "long",
              timeStyle: "short",
            }),
          })}
        </FieldDescription>
      </FieldGroup>
    </form>
  );
}

/** Public page of an invitation link: set a password, or sign in with single sign-on. */
export function InvitationPage(props: { token: string }) {
  // Signed-out pages speak the browser's language.
  const locale = pickLocale(typeof navigator === "undefined" ? null : navigator.language);
  return (
    <LocaleContext.Provider value={locale}>
      <UIProvider locale={locale}>
        <InvitationContent token={props.token} />
      </UIProvider>
    </LocaleContext.Provider>
  );
}

function InvitationContent(props: { token: string }) {
  const t = useT(invitationMessages);
  const invitation = useQuery(invitationQuery(props.token));

  if (invitation.isPending) {
    return (
      <AuthLayout title="…">
        <LoadingState />
      </AuthLayout>
    );
  }
  if (invitation.isError) {
    const missing = invitation.error instanceof ApiError && invitation.error.status === 404;
    return (
      <AuthLayout title={t("invalidTitle")} footer={<Link to="/login">{t("toSignIn")}</Link>}>
        <Alert>
          <AlertDescription>{missing ? t("invalidText") : errorMessage(invitation.error)}</AlertDescription>
        </Alert>
      </AuthLayout>
    );
  }

  const info = invitation.data;
  const sso = () =>
    authClient.signIn.social({ provider: "oidc", callbackURL: "/", errorCallbackURL: "/login" });
  const ssoButton = info.sso.enabled ? (
    <Button type="button" variant="outline" className="w-full" onClick={() => void sso()}>
      <LogIn />
      {t("ssoButton", { provider: info.sso.name })}
    </Button>
  ) : null;

  return (
    <AuthLayout
      title={t("title", { organization: info.organizationName })}
      description={info.passwordLogin ? t("text", { email: info.email }) : undefined}
      footer={<Link to="/login">{t("toSignIn")}</Link>}
    >
      {info.passwordLogin ? (
        <FieldGroup>
          <AcceptForm token={props.token} info={info} />
          {ssoButton ? (
            <>
              <FieldSeparator>{t("or")}</FieldSeparator>
              <FieldDescription className="text-center">
                {t("ssoText", { provider: info.sso.name, email: info.email })}
              </FieldDescription>
              {ssoButton}
            </>
          ) : null}
        </FieldGroup>
      ) : (
        <FieldGroup>
          <p className="text-sm">{t("ssoOnly", { provider: info.sso.name, email: info.email })}</p>
          {ssoButton}
        </FieldGroup>
      )}
    </AuthLayout>
  );
}
