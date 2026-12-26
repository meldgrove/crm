import { useState, type FormEvent } from "react";
import { createRoute, Link, useNavigate } from "@tanstack/react-router";
import { z } from "zod";
import { Fingerprint, LogIn } from "lucide-react";
import { Button } from "@meldgrove/ui/button";
import { Input } from "@meldgrove/ui/input";
import { SecretInput } from "@meldgrove/ui/secret-input";
import { Field, FieldError, FieldGroup, FieldLabel, FieldSeparator } from "@meldgrove/ui/field";
import { Spinner } from "@meldgrove/ui/spinner";
import { apiUrl } from "@/lib/api";
import { signingOut } from "@/lib/iam";
import { authClient } from "@/lib/auth-client";
import { startSession } from "@/lib/query";
import { useT } from "@/i18n";
import { rootRoute } from "../root";
import { AuthLayout, authConfigQuery, useAuthConfig } from "./auth-layout";
import { authMessages } from "./messages";
import { redirect } from "@tanstack/react-router";

const searchSchema = z.object({
  redirect: z.string().optional().catch(undefined),
  error: z.string().optional().catch(undefined),
  checked: z.boolean().optional().catch(undefined),
});

/** Only same-site paths, never another origin. */
export function safeRedirect(target: string | undefined): string {
  if (!target?.startsWith("/") || target.startsWith("//") || target.includes("\\")) return "/";
  const resolved = URL.parse(target, window.location.origin);
  if (
    !resolved ||
    resolved.origin !== window.location.origin ||
    resolved.pathname.startsWith("/login") ||
    resolved.pathname.startsWith("//")
  )
    return "/";
  return target;
}

function LoginPage() {
  const t = useT(authMessages);
  const config = useAuthConfig();
  const organization = config?.organizationName;
  const navigate = useNavigate();
  const { redirect: target, error: loginError } = loginRoute.useSearch();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const done = async () => {
    await startSession();
    await navigate({ to: safeRedirect(target) });
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setPending(true);
    setError(null);
    const result = await authClient.signIn.email({ email, password });
    setPending(false);
    if (result.error) {
      // Rate-limited attempts say so; anything else stays vague on purpose.
      setError(result.error.status === 429 ? t("tooManyAttempts") : t("invalidLogin"));
      return;
    }
    if ((result.data as { twoFactorRedirect?: boolean } | null)?.twoFactorRedirect) {
      await navigate({ to: "/login/two-factor", search: { redirect: target } });
      return;
    }
    await done();
  };

  const passkey = async () => {
    setError(null);
    const result = await authClient.signIn.passkey();
    if (result?.error) setError(result.error.message ?? t("invalidLogin"));
    else await done();
  };

  const sso = async () => {
    setError(null);
    const result = await authClient.signIn.social({
      provider: "oidc",
      callbackURL: safeRedirect(target),
    });
    if (result.error) setError(t("ssoError"));
  };

  return (
    <AuthLayout
      title={t("signIn")}
      tagline={t("signInTagline")}
      description={organization ? t("signInAccount", { organization }) : undefined}
    >
      <FieldGroup>
        {config?.sso.enabled ? (
          <Button type="button" variant="outline" onClick={() => void sso()}>
            <LogIn />
            {t("sso", { name: config.sso.name })}
          </Button>
        ) : null}
        {config && !config.passwordLogin && !config.sso.enabled ? <p>{t("signInUnavailable")}</p> : null}
        {config?.sso.enabled &&
        (loginError === "access_denied" ||
          loginError === "unavailable" ||
          loginError === "logout" ||
          error) ? (
          <FieldError>
            {t(
              loginError === "unavailable"
                ? "ssoUnavailable"
                : loginError === "logout"
                  ? "ssoLogout"
                  : "ssoError",
            )}
          </FieldError>
        ) : null}
        {config?.passwordLogin ? (
          <>
            {config?.sso.enabled ? <FieldSeparator>{t("or")}</FieldSeparator> : null}
            <form onSubmit={submit} className="grid gap-4" noValidate>
              <Field>
                <FieldLabel htmlFor="email">{t("email")}</FieldLabel>
                <Input
                  id="email"
                  type="email"
                  autoComplete="username webauthn"
                  required
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                />
              </Field>
              <Field data-invalid={Boolean(error)}>
                <div className="flex items-center justify-between">
                  <FieldLabel htmlFor="password">{t("password")}</FieldLabel>
                  <Link
                    to="/forgot-password"
                    className="text-muted-foreground text-sm underline-offset-4 hover:underline"
                  >
                    {t("forgotPassword")}
                  </Link>
                </div>
                <SecretInput
                  id="password"
                  autoComplete="current-password"
                  required
                  value={password}
                  aria-invalid={Boolean(error)}
                  onChange={(event) => setPassword(event.target.value)}
                />
                {error ? <FieldError>{error}</FieldError> : null}
              </Field>
              <Button type="submit" disabled={pending || !email || !password}>
                {pending ? <Spinner /> : null}
                {pending ? t("signingIn") : t("signIn")}
              </Button>
            </form>
            <Button type="button" variant="ghost" onClick={() => void passkey()}>
              <Fingerprint />
              {t("passkey")}
            </Button>
          </>
        ) : null}
      </FieldGroup>
    </AuthLayout>
  );
}

export const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/login",
  validateSearch: searchSchema,
  beforeLoad: async ({ context, search, preload }) => {
    const config = await context.queryClient.ensureQueryData(authConfigQuery);
    if (config.needsSetup) throw redirect({ to: "/setup" });
    if (preload || signingOut || !config.sso.enabled || !search.redirect || search.error) return;
    const response = await fetch(apiUrl("/me"), { headers: { accept: "application/json" } }).catch(
      () => null,
    );
    if (response?.ok) throw redirect({ href: safeRedirect(search.redirect), replace: true });
    // A protected page sent us here. Return through this guard once, even
    // when the browser refuses the new session cookie. Never retry a callback.
    if (search.checked || response?.status !== 401) return;
    const target = safeRedirect(search.redirect);
    const callbackURL = "/login?" + new URLSearchParams({ redirect: target, checked: "true" });
    const result = await authClient.signIn
      .social({
        provider: "oidc",
        callbackURL,
        errorCallbackURL: callbackURL,
        disableRedirect: true,
        additionalParams: { prompt: "none" },
      })
      .catch(() => null);
    if (result?.data?.url) throw redirect({ href: result.data.url, replace: true, reloadDocument: true });
    throw redirect({ to: "/login", search: { redirect: target, error: "unavailable" }, replace: true });
  },
  component: LoginPage,
});
