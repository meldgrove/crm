import { useState, type FormEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@meldgrove/ui/button";
import { Checkbox } from "@meldgrove/ui/checkbox";
import { SecretInput } from "@meldgrove/ui/secret-input";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@meldgrove/ui/field";
import { Spinner } from "@meldgrove/ui/spinner";
import { authClient } from "@/lib/auth-client";
import { useT } from "@/i18n";
import { accountKeys, unwrap, useRefreshMe } from "../api";
import { securityMessages } from "../messages";

/** Changes the password (people who have one). */
export function PasswordForm() {
  const t = useT(securityMessages);
  const refreshMe = useRefreshMe();
  const client = useQueryClient();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [signOutOthers, setSignOutOthers] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  // Counts saved changes; a new count remounts the fields, so a shown field is hidden again.
  const [saved, setSaved] = useState(0);
  const mismatch = confirm.length > 0 && confirm !== next;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (next !== confirm) return;
    setPending(true);
    setError(null);
    try {
      await unwrap(
        authClient.changePassword({
          currentPassword: current,
          newPassword: next,
          revokeOtherSessions: signOutOthers,
        }),
      );
      toast.success(t("passwordChanged"));
      setCurrent("");
      setNext("");
      setConfirm("");
      setSaved((count) => count + 1);
      await refreshMe();
      await client.invalidateQueries({ queryKey: accountKeys.sessions });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setPending(false);
    }
  };

  return (
    <form onSubmit={submit} noValidate className="max-w-md">
      <FieldGroup>
        <Field data-invalid={Boolean(error)}>
          <FieldLabel htmlFor="password-current">{t("currentPassword")}</FieldLabel>
          <SecretInput
            key={saved}
            id="password-current"
            autoComplete="current-password"
            value={current}
            aria-invalid={Boolean(error)}
            onChange={(event) => setCurrent(event.target.value)}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="password-new">{t("newPassword")}</FieldLabel>
          <SecretInput
            key={saved}
            id="password-new"
            autoComplete="new-password"
            value={next}
            aria-describedby="password-new-hint"
            onChange={(event) => setNext(event.target.value)}
          />
          <FieldDescription id="password-new-hint">{t("passwordHint")}</FieldDescription>
        </Field>
        <Field data-invalid={mismatch}>
          <FieldLabel htmlFor="password-confirm">{t("confirmPassword")}</FieldLabel>
          <SecretInput
            key={saved}
            id="password-confirm"
            autoComplete="new-password"
            value={confirm}
            aria-invalid={mismatch}
            onChange={(event) => setConfirm(event.target.value)}
          />
          {mismatch ? <FieldError>{t("mismatch")}</FieldError> : null}
        </Field>
        <Field orientation="horizontal">
          <Checkbox
            id="password-others"
            checked={signOutOthers}
            onCheckedChange={(value) => setSignOutOthers(value === true)}
          />
          <FieldLabel htmlFor="password-others" className="font-normal">
            {t("signOutOthers")}
          </FieldLabel>
        </Field>
        {error ? <FieldError>{error}</FieldError> : null}
        <div>
          <Button type="submit" disabled={pending || !current || next.length < 10 || next !== confirm}>
            {pending ? <Spinner /> : null}
            {t("changePassword")}
          </Button>
        </div>
      </FieldGroup>
    </form>
  );
}
