import { useState, type FormEvent } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Spinner } from "@/components/ui/spinner";
import { ApiError, errorMessage } from "@/lib/api";
import { useMe } from "@/hooks/use-me";
import { useT } from "@/i18n";
import { useUpdateMe } from "../api";
import { accountMessages } from "../messages";

/** Your name; the email address is shown read-only. */
export function ProfileForm() {
  const t = useT(accountMessages);
  const me = useMe();
  const update = useUpdateMe();
  const [name, setName] = useState(me.user.name);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    try {
      await update.mutateAsync({ name: name.trim() });
      toast.success(t("profileSaved"));
    } catch (cause) {
      setError(cause instanceof ApiError && cause.fields?.name ? cause.fields.name[0]! : errorMessage(cause));
    }
  };

  return (
    <form onSubmit={submit} noValidate className="max-w-md">
      <FieldGroup>
        <Field data-invalid={Boolean(error)}>
          <FieldLabel htmlFor="profile-name">{t("name")}</FieldLabel>
          <Input
            id="profile-name"
            autoComplete="name"
            value={name}
            maxLength={200}
            aria-invalid={Boolean(error)}
            onChange={(event) => setName(event.target.value)}
          />
          {error ? <FieldError>{error}</FieldError> : null}
        </Field>
        <Field>
          <FieldLabel htmlFor="profile-email">{t("email")}</FieldLabel>
          <Input
            id="profile-email"
            type="email"
            value={me.user.email}
            readOnly
            aria-describedby="profile-email-hint"
          />
          <FieldDescription id="profile-email-hint">{t("emailHint")}</FieldDescription>
        </Field>
        <div>
          <Button type="submit" disabled={update.isPending || !name.trim() || name.trim() === me.user.name}>
            {update.isPending ? <Spinner /> : null}
            {t("saveProfile")}
          </Button>
        </div>
      </FieldGroup>
    </form>
  );
}
