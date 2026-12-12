import { useState, type FormEvent } from "react";
import { Copy } from "lucide-react";
import { toast } from "sonner";
import type { InvitationResult, MembershipInput } from "@crm/shared/api/users";
import type { Role } from "@crm/shared/roles";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@meldgrove/ui/dialog";
import { Button } from "@meldgrove/ui/button";
import { Input } from "@meldgrove/ui/input";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@meldgrove/ui/field";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@meldgrove/ui/input-group";
import { Spinner } from "@meldgrove/ui/spinner";
import { ApiError, errorMessage } from "@/lib/api";
import { useFormatter, useMe } from "@/hooks/use-me";
import { useT } from "@/i18n";
import { common } from "@/i18n/common";
import { useInviteUser, useTeams } from "../api";
import { usersMessages } from "../messages";
import { RoleSelect } from "./role-select";
import { TeamMemberships } from "./team-memberships";

/** Shows an invitation link with a copy button. */
export function InvitationLink(props: { result: InvitationResult }) {
  const t = useT(usersMessages);
  const format = useFormatter();
  const oidc = useMe().security.oidc;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(props.result.invitationUrl);
      toast.success(t("copied"));
    } catch {
      // Clipboard blocked: the field stays selectable.
    }
  };
  if (oidc)
    return (
      <Field>
        <FieldLabel htmlFor="account-id">{t("accountId")}</FieldLabel>
        <Input
          id="account-id"
          readOnly
          value={props.result.user.id}
          onFocus={(event) => event.currentTarget.select()}
        />
        <FieldDescription>{t("inviteOidc")}</FieldDescription>
      </Field>
    );
  return (
    <Field>
      <FieldLabel htmlFor="invitation-link">{t("invitationLink")}</FieldLabel>
      <InputGroup>
        <InputGroupInput
          id="invitation-link"
          readOnly
          value={props.result.invitationUrl}
          onFocus={(event) => event.currentTarget.select()}
        />
        <InputGroupAddon align="inline-end">
          <InputGroupButton aria-label={t("copy")} title={t("copy")} onClick={() => void copy()}>
            <Copy />
          </InputGroupButton>
        </InputGroupAddon>
      </InputGroup>
      <FieldDescription>
        {t("invitationLinkText", { date: format.dateTime(props.result.expiresAt) })}
      </FieldDescription>
    </Field>
  );
}

const EMPTY = { name: "", email: "", role: "member" as Role, teams: [] as MembershipInput[] };

/** Invites a person: creates the account and emails the link. */
export function InviteDialog(props: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const t = useT(usersMessages);
  const tc = useT(common);
  const oidc = useMe().security.oidc;
  const teams = useTeams();
  const invite = useInviteUser();
  const [values, setValues] = useState(EMPTY);
  const [fields, setFields] = useState<Record<string, string[]>>({});
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<InvitationResult | null>(null);

  const close = (open: boolean) => {
    props.onOpenChange(open);
    if (!open) {
      setValues(EMPTY);
      setFields({});
      setError(null);
      setResult(null);
    }
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setFields({});
    setError(null);
    try {
      const created = await invite.mutateAsync(values);
      toast.success(t("invited", { email: created.user.email }));
      setResult(created);
    } catch (cause) {
      if (cause instanceof ApiError && cause.fields) setFields(cause.fields);
      setError(errorMessage(cause));
    }
  };

  return (
    <Dialog open={props.open} onOpenChange={close}>
      <DialogContent className="max-h-[90svh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t("inviteTitle")}</DialogTitle>
          <DialogDescription>{oidc ? t("inviteOidc") : t("inviteText")}</DialogDescription>
        </DialogHeader>
        {result ? (
          <>
            <InvitationLink result={result} />
            <DialogFooter>
              <Button type="button" onClick={() => close(false)}>
                {t("done")}
              </Button>
            </DialogFooter>
          </>
        ) : (
          <form onSubmit={submit} noValidate>
            <FieldGroup>
              <Field data-invalid={Boolean(fields.name)}>
                <FieldLabel htmlFor="invite-name">{t("name")}</FieldLabel>
                <Input
                  id="invite-name"
                  autoComplete="off"
                  value={values.name}
                  aria-invalid={Boolean(fields.name)}
                  onChange={(event) => setValues({ ...values, name: event.target.value })}
                />
                {fields.name ? <FieldError>{fields.name[0]}</FieldError> : null}
              </Field>
              <Field data-invalid={Boolean(fields.email)}>
                <FieldLabel htmlFor="invite-email">{t("email")}</FieldLabel>
                <Input
                  id="invite-email"
                  type="email"
                  autoComplete="off"
                  value={values.email}
                  aria-invalid={Boolean(fields.email)}
                  onChange={(event) => setValues({ ...values, email: event.target.value })}
                />
                {fields.email ? <FieldError>{fields.email[0]}</FieldError> : null}
              </Field>
              <Field data-invalid={Boolean(fields.role)}>
                <FieldLabel htmlFor="invite-role">{t("role")}</FieldLabel>
                <RoleSelect
                  id="invite-role"
                  value={values.role}
                  invalid={Boolean(fields.role)}
                  onChange={(role) => setValues({ ...values, role })}
                />
                {fields.role ? <FieldError>{fields.role[0]}</FieldError> : null}
              </Field>
              <FieldSet className="gap-2" data-invalid={Boolean(fields.teams)}>
                <FieldLegend variant="label" className="mb-0">
                  {t("teamsLabel")}
                </FieldLegend>
                <FieldDescription>{t("teamsHint")}</FieldDescription>
                <TeamMemberships
                  idPrefix="invite"
                  teams={teams.data ?? []}
                  value={values.teams}
                  onChange={(next) => setValues({ ...values, teams: next })}
                />
                {fields.teams ? <FieldError>{fields.teams[0]}</FieldError> : null}
              </FieldSet>
              {error && Object.keys(fields).length === 0 ? <FieldError>{error}</FieldError> : null}
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => close(false)}>
                  {tc("cancel")}
                </Button>
                <Button
                  type="submit"
                  disabled={invite.isPending || !values.name.trim() || !values.email.trim()}
                >
                  {invite.isPending ? <Spinner /> : null}
                  {t("sendInvitation")}
                </Button>
              </DialogFooter>
            </FieldGroup>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
