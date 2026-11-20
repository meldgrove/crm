import { useState, type FormEvent } from "react";
import { createRoute, Link } from "@tanstack/react-router";
import { z } from "zod";
import { Button } from "@meldgrove/ui/button";
import { Input } from "@meldgrove/ui/input";
import { SecretInput } from "@meldgrove/ui/secret-input";
import { Alert, AlertDescription } from "@meldgrove/ui/alert";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@meldgrove/ui/field";
import { authClient } from "@/lib/auth-client";
import { useT } from "@/i18n";
import { rootRoute } from "../root";
import { AuthLayout } from "./auth-layout";
import { authMessages } from "./messages";

function ForgotPasswordPage() {
  const t = useT(authMessages);
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const [pending, setPending] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setPending(true);
    // The answer is the same whether or not the account exists.
    await authClient.requestPasswordReset({ email, redirectTo: "/reset-password" });
    setPending(false);
    setSent(true);
  };

  return (
    <AuthLayout
      title={t("forgotTitle")}
      description={sent ? undefined : t("forgotText")}
      footer={<Link to="/login">{t("backToSignIn")}</Link>}
    >
      {sent ? (
        <Alert>
          <AlertDescription>{t("linkSent")}</AlertDescription>
        </Alert>
      ) : (
        <form onSubmit={submit}>
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="email">{t("email")}</FieldLabel>
              <Input
                id="email"
                type="email"
                autoComplete="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
              />
            </Field>
            <Button type="submit" disabled={pending || !email}>
              {t("sendLink")}
            </Button>
          </FieldGroup>
        </form>
      )}
    </AuthLayout>
  );
}

function ResetPasswordPage() {
  const t = useT(authMessages);
  const { token, error: linkError } = resetPasswordRoute.useSearch();
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(linkError || !token ? t("resetInvalid") : null);
  const [done, setDone] = useState(false);
  const [pending, setPending] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!token) return;
    setPending(true);
    const result = await authClient.resetPassword({ newPassword: password, token });
    setPending(false);
    if (result.error) setError(result.error.message ?? t("resetInvalid"));
    else setDone(true);
  };

  return (
    <AuthLayout title={t("resetTitle")} footer={<Link to="/login">{t("backToSignIn")}</Link>}>
      {done ? (
        <Alert>
          <AlertDescription>{t("resetDone")}</AlertDescription>
        </Alert>
      ) : (
        <form onSubmit={submit}>
          <FieldGroup>
            <Field data-invalid={Boolean(error)}>
              <FieldLabel htmlFor="password">{t("newPassword")}</FieldLabel>
              <SecretInput
                id="password"
                autoComplete="new-password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
              <FieldDescription>{t("passwordHint")}</FieldDescription>
              {error ? <FieldError>{error}</FieldError> : null}
            </Field>
            <Button type="submit" disabled={pending || !token || password.length < 10}>
              {t("setPassword")}
            </Button>
          </FieldGroup>
        </form>
      )}
    </AuthLayout>
  );
}

export const forgotPasswordRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/forgot-password",
  component: ForgotPasswordPage,
});

export const resetPasswordRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/reset-password",
  validateSearch: z.object({ token: z.string().optional(), error: z.string().optional() }),
  component: ResetPasswordPage,
});
