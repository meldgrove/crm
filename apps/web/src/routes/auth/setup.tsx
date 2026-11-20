import { useState, type ChangeEvent, type FormEvent } from "react";
import { createRoute, redirect, useNavigate } from "@tanstack/react-router";
import { setupSchema, type SetupInput } from "@crm/shared/api/setup";
import { Button } from "@meldgrove/ui/button";
import { Input } from "@meldgrove/ui/input";
import { SecretInput } from "@meldgrove/ui/secret-input";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@meldgrove/ui/field";
import { Spinner } from "@meldgrove/ui/spinner";
import { api, ApiError, errorMessage } from "@/lib/api";
import { queryClient } from "@/lib/query";
import { useT } from "@/i18n";
import { rootRoute } from "../root";
import { AuthLayout, authConfigQuery, useAuthConfig } from "./auth-layout";
import { authMessages } from "./messages";

function SetupPage() {
  const t = useT(authMessages);
  const authConfig = useAuthConfig();
  const navigate = useNavigate();
  const [values, setValues] = useState<SetupInput>({
    organizationName: "",
    name: "",
    email: "",
    password: "",
    setupToken: "",
  });
  const [fields, setFields] = useState<Record<string, string[]>>({});
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const parsed = setupSchema.safeParse({ ...values, setupToken: values.setupToken || undefined });
    if (!parsed.success) {
      const next: Record<string, string[]> = {};
      for (const issue of parsed.error.issues) (next[String(issue.path[0])] ??= []).push(issue.message);
      setFields(next);
      return;
    }
    setPending(true);
    setError(null);
    try {
      await api.post("/setup", parsed.data);
      await queryClient.invalidateQueries();
      await navigate({ to: "/" });
    } catch (cause) {
      if (cause instanceof ApiError && cause.fields) setFields(cause.fields);
      setError(errorMessage(cause));
    } finally {
      setPending(false);
    }
  };

  const field = (
    name: keyof SetupInput,
    label: string,
    type = "text",
    autoComplete?: string,
    hint?: string,
  ) => {
    const input = {
      id: name,
      autoComplete,
      value: values[name] ?? "",
      "aria-invalid": Boolean(fields[name]),
      onChange: (event: ChangeEvent<HTMLInputElement>) =>
        setValues({ ...values, [name]: event.target.value }),
    };
    return (
      <Field data-invalid={Boolean(fields[name])}>
        <FieldLabel htmlFor={name}>{label}</FieldLabel>
        {type === "password" ? <SecretInput {...input} /> : <Input type={type} {...input} />}
        {hint ? <FieldDescription>{hint}</FieldDescription> : null}
        {fields[name] ? <FieldError>{fields[name]![0]}</FieldError> : null}
      </Field>
    );
  };

  return (
    <AuthLayout title={t("setupTitle")} description={t("setupText")}>
      <form onSubmit={submit} noValidate>
        <FieldGroup>
          {field("organizationName", t("organizationName"), "text", "organization")}
          {field("name", t("yourName"), "text", "name")}
          {field("email", t("email"), "email", "email")}
          {field("password", t("password"), "password", "new-password", t("passwordHint"))}
          {authConfig?.setupTokenRequired
            ? field("setupToken", t("setupToken"), "password", "off", t("setupTokenHint"))
            : null}
          {error ? <FieldError>{error}</FieldError> : null}
          <Button type="submit" disabled={pending}>
            {pending ? <Spinner /> : null}
            {t("createAccount")}
          </Button>
        </FieldGroup>
      </form>
    </AuthLayout>
  );
}

export const setupRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/setup",
  beforeLoad: async ({ context }) => {
    const config = await context.queryClient.fetchQuery(authConfigQuery);
    if (!config.needsSetup) throw redirect({ to: "/login" });
  },
  component: SetupPage,
});
