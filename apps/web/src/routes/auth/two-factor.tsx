import { useState, type FormEvent } from "react";
import { createRoute, useNavigate } from "@tanstack/react-router";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { authClient } from "@/lib/auth-client";
import { queryClient } from "@/lib/query";
import { useT } from "@/i18n";
import { rootRoute } from "../root";
import { AuthLayout } from "./auth-layout";
import { authMessages } from "./messages";
import { safeRedirect } from "./login";

function TwoFactorPage() {
  const t = useT(authMessages);
  const navigate = useNavigate();
  const { redirect: target } = twoFactorRoute.useSearch();
  const [backup, setBackup] = useState(false);
  const [code, setCode] = useState("");
  const [trustDevice, setTrustDevice] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setPending(true);
    setError(null);
    const result = backup
      ? await authClient.twoFactor.verifyBackupCode({ code: code.trim(), trustDevice })
      : await authClient.twoFactor.verifyTotp({ code: code.replace(/\s/g, ""), trustDevice });
    setPending(false);
    if (result.error) {
      setError(result.error.status === 429 ? t("tooManyAttempts") : t("invalidCode"));
      return;
    }
    await queryClient.invalidateQueries();
    await navigate({ to: safeRedirect(target) });
  };

  return (
    <AuthLayout title={t("twoFactorTitle")} description={backup ? undefined : t("twoFactorText")}>
      <form onSubmit={submit}>
        <FieldGroup>
          <Field data-invalid={Boolean(error)}>
            <FieldLabel htmlFor="code">{backup ? t("backupCode") : t("code")}</FieldLabel>
            <Input
              id="code"
              autoComplete="one-time-code"
              inputMode={backup ? "text" : "numeric"}
              autoFocus
              value={code}
              aria-invalid={Boolean(error)}
              onChange={(event) => setCode(event.target.value)}
            />
            {error ? <FieldError>{error}</FieldError> : null}
          </Field>
          <Field orientation="horizontal">
            <Checkbox
              id="trust"
              checked={trustDevice}
              onCheckedChange={(value) => setTrustDevice(value === true)}
            />
            <FieldLabel htmlFor="trust" className="font-normal">
              {t("trustDevice")}
            </FieldLabel>
          </Field>
          <Button type="submit" disabled={pending || code.trim().length < 6}>
            {t("verify")}
          </Button>
          <FieldDescription className="text-center">
            <button type="button" className="underline underline-offset-4" onClick={() => setBackup(!backup)}>
              {backup ? t("useAppCode") : t("useBackupCode")}
            </button>
          </FieldDescription>
        </FieldGroup>
      </form>
    </AuthLayout>
  );
}

export const twoFactorRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/login/two-factor",
  validateSearch: z.object({ redirect: z.string().optional() }),
  component: TwoFactorPage,
});
