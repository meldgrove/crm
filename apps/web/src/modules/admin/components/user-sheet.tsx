import { useState, type FormEvent } from "react";
import { LogOut, Mail, ShieldOff } from "lucide-react";
import { toast } from "sonner";
import type { InvitationResult, MembershipInput, User } from "@crm/shared/api/users";
import type { Role } from "@crm/shared/roles";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@meldgrove/ui/sheet";
import { Badge } from "@meldgrove/ui/badge";
import { Button } from "@meldgrove/ui/button";
import { Input } from "@meldgrove/ui/input";
import { Switch } from "@meldgrove/ui/switch";
import { Separator } from "@meldgrove/ui/separator";
import { Spinner } from "@meldgrove/ui/spinner";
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
import { ConfirmDialog } from "@meldgrove/ui/confirm-dialog";
import { ApiError, errorMessage } from "@/lib/api";
import { useFormatter, useMe } from "@/hooks/use-me";
import { useT } from "@/i18n";
import { common } from "@/i18n/common";
import { useResendInvitation, useResetTwoFactor, useRevokeSessions, useTeams, useUpdateUser } from "../api";
import { usersMessages } from "../messages";
import { RoleSelect } from "./role-select";
import { TeamMemberships } from "./team-memberships";
import { InvitationLink } from "./invite-dialog";

type Draft = { name: string; role: Role; isActive: boolean; teams: MembershipInput[] };

function draftOf(user: User): Draft {
  return {
    name: user.name,
    role: user.role,
    isActive: user.isActive,
    teams: user.teams
      .filter((team) => !team.archived)
      .map((team) => ({ id: team.id, lead: team.role === "lead" })),
  };
}

function sameTeams(a: MembershipInput[], b: MembershipInput[]): boolean {
  const key = (list: MembershipInput[]) =>
    list
      .map((membership) => `${membership.id}:${membership.lead ? 1 : 0}`)
      .sort()
      .join(",");
  return key(a) === key(b);
}

/** Sign-in methods and sessions of a person. */
function SignInSummary(props: {
  user: User;
  isSelf: boolean;
  onRevoke: () => void;
  onResetTwoFactor: () => void;
}) {
  const t = useT(usersMessages);
  const format = useFormatter();
  const { user } = props;
  const oidc = useMe().security.oidc;
  return (
    <FieldSet className="gap-3">
      <FieldLegend>{t("signInSection")}</FieldLegend>
      <div className="flex flex-wrap gap-1.5">
        {!oidc ? (
          <>
            <Badge variant={user.hasPassword ? "secondary" : "outline"}>
              {user.hasPassword ? t("hasPassword") : t("noPassword")}
            </Badge>
            <Badge variant={user.twoFactorEnabled ? "secondary" : "outline"}>
              {user.twoFactorEnabled ? t("twoFactorOn") : t("twoFactorOff")}
            </Badge>
          </>
        ) : !user.hasSso ? (
          <Badge variant="outline">{t("unlinked")}</Badge>
        ) : null}
        {user.hasSso ? <Badge variant="secondary">{t("sso")}</Badge> : null}
        {!oidc && user.passkeyCount > 0 ? (
          <Badge variant="secondary">{t("passkeys", { count: user.passkeyCount })}</Badge>
        ) : null}
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
        <dt className="text-muted-foreground">{t("accountId")}</dt>
        <dd className="break-all font-mono">{user.id}</dd>
        <dt className="text-muted-foreground">{t("lastSignIn")}</dt>
        <dd>{user.lastLoginAt ? format.dateTime(user.lastLoginAt) : t("never")}</dd>
      </dl>
      {!oidc && user.twoFactorEnabled && !props.isSelf ? (
        <div>
          <Button type="button" variant="outline" size="sm" onClick={props.onResetTwoFactor}>
            <ShieldOff />
            {t("resetTwoFactor")}
          </Button>
        </div>
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-sm">{t("sessions", { count: user.activeSessions })}</span>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={user.activeSessions === 0}
          onClick={props.onRevoke}
        >
          <LogOut />
          {t("revokeSessions")}
        </Button>
      </div>
    </FieldSet>
  );
}

function InvitationSection(props: { user: User }) {
  const t = useT(usersMessages);
  const format = useFormatter();
  const resend = useResendInvitation();
  const [result, setResult] = useState<InvitationResult | null>(null);
  const { user } = props;
  if (useMe().security.oidc || !user.isActive || user.hasPassword) return null;
  const send = async () => {
    try {
      setResult(await resend.mutateAsync(user.id));
      toast.success(t("invitationResent"));
    } catch (cause) {
      toast.error(errorMessage(cause));
    }
  };
  return (
    <FieldSet className="gap-3">
      <FieldLegend>{t("statusInvited")}</FieldLegend>
      {user.invitation ? (
        <p className="text-muted-foreground text-sm">
          {user.invitation.expired
            ? t("invitationExpired", { date: format.dateTime(user.invitation.expiresAt) })
            : t("invitationPending", {
                date: format.dateTime(user.invitation.sentAt),
                expires: format.dateTime(user.invitation.expiresAt),
              })}
        </p>
      ) : null}
      {result ? <InvitationLink result={result} /> : null}
      <div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={resend.isPending}
          onClick={() => void send()}
        >
          {resend.isPending ? <Spinner /> : <Mail />}
          {t("resendInvitation")}
        </Button>
      </div>
    </FieldSet>
  );
}

/** Edits a person: name, role, activation, teams; resend invitation; revoke sessions. */
export function UserSheet(props: {
  user: User;
  currentUserId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useT(usersMessages);
  const tc = useT(common);
  const teams = useTeams();
  const update = useUpdateUser();
  const revoke = useRevokeSessions();
  const resetTwoFactor = useResetTwoFactor();
  const { user } = props;
  const isSelf = user.id === props.currentUserId;
  const [draft, setDraft] = useState<Draft>(() => draftOf(user));
  const [fields, setFields] = useState<Record<string, string[]>>({});
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<"deactivate" | "demote" | "revoke" | "twoFactor" | null>(null);

  const patch = () => {
    const original = draftOf(user);
    return {
      ...(draft.name.trim() !== original.name ? { name: draft.name.trim() } : {}),
      ...(draft.role !== original.role ? { role: draft.role } : {}),
      ...(draft.isActive !== original.isActive ? { isActive: draft.isActive } : {}),
      ...(!sameTeams(draft.teams, original.teams) ? { teams: draft.teams } : {}),
    };
  };
  const changes = patch();
  const dirty = Object.keys(changes).length > 0;

  const save = async () => {
    setFields({});
    setError(null);
    try {
      await update.mutateAsync({ id: user.id, ...changes });
      toast.success(t("saved"));
      props.onOpenChange(false);
    } catch (cause) {
      if (cause instanceof ApiError && cause.fields) setFields(cause.fields);
      setError(errorMessage(cause));
      throw cause;
    }
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (changes.isActive === false) setConfirm("deactivate");
    else if (user.role === "admin" && changes.role) setConfirm("demote");
    else void save().catch(() => undefined);
  };

  const revokeAll = async () => {
    try {
      const result = await revoke.mutateAsync(user.id);
      toast.success(t("revoked", { count: result.revoked }));
    } catch (cause) {
      toast.error(errorMessage(cause));
      throw cause;
    }
  };

  return (
    <Sheet open={props.open} onOpenChange={props.onOpenChange}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-md">
        <SheetHeader>
          <SheetTitle>{t("editTitle", { name: user.name })}</SheetTitle>
          <SheetDescription className="break-all">{user.email}</SheetDescription>
        </SheetHeader>
        <form id="user-sheet-form" onSubmit={submit} className="px-4" noValidate>
          <FieldGroup>
            <FieldSet className="gap-4">
              <FieldLegend>{t("accessSection")}</FieldLegend>
              <Field data-invalid={Boolean(fields.name)}>
                <FieldLabel htmlFor="user-name">{t("name")}</FieldLabel>
                <Input
                  id="user-name"
                  value={draft.name}
                  aria-invalid={Boolean(fields.name)}
                  onChange={(event) => setDraft({ ...draft, name: event.target.value })}
                />
                {fields.name ? <FieldError>{fields.name[0]}</FieldError> : null}
              </Field>
              <Field data-invalid={Boolean(fields.role)}>
                <FieldLabel htmlFor="user-role">{t("role")}</FieldLabel>
                <RoleSelect
                  id="user-role"
                  value={draft.role}
                  disabled={isSelf || user.role === "superadmin"}
                  describedBy={isSelf ? "user-self-hint" : undefined}
                  onChange={(role) => setDraft({ ...draft, role })}
                />
                {fields.role ? <FieldError>{fields.role[0]}</FieldError> : null}
              </Field>
              <Field orientation="horizontal">
                <FieldContent>
                  <FieldLabel htmlFor="user-active">{t("active")}</FieldLabel>
                  <FieldDescription>{t("activeHint")}</FieldDescription>
                </FieldContent>
                <Switch
                  id="user-active"
                  checked={draft.isActive}
                  disabled={isSelf}
                  aria-describedby={isSelf ? "user-self-hint" : undefined}
                  onCheckedChange={(isActive) => setDraft({ ...draft, isActive })}
                />
              </Field>
              {isSelf ? <FieldDescription id="user-self-hint">{t("selfHint")}</FieldDescription> : null}
              <FieldSet className="gap-2" data-invalid={Boolean(fields.teams)}>
                <FieldLegend variant="label" className="mb-0">
                  {t("teamsLabel")}
                </FieldLegend>
                <FieldDescription>{t("teamsHint")}</FieldDescription>
                <TeamMemberships
                  idPrefix="user"
                  teams={teams.data ?? []}
                  value={draft.teams}
                  onChange={(next) => setDraft({ ...draft, teams: next })}
                />
                {user.teams.some((team) => team.archived) ? (
                  <p className="text-muted-foreground text-xs">
                    {user.teams
                      .filter((team) => team.archived)
                      .map((team) => team.name)
                      .join(", ")}
                  </p>
                ) : null}
                {fields.teams ? <FieldError>{fields.teams[0]}</FieldError> : null}
              </FieldSet>
            </FieldSet>
            {error && Object.keys(fields).length === 0 ? <FieldError>{error}</FieldError> : null}
            <Separator />
            <SignInSummary
              user={user}
              isSelf={isSelf}
              onRevoke={() => setConfirm("revoke")}
              onResetTwoFactor={() => setConfirm("twoFactor")}
            />
            <InvitationSection user={user} />
          </FieldGroup>
        </form>
        <SheetFooter className="flex-row justify-end">
          <Button type="button" variant="outline" onClick={() => props.onOpenChange(false)}>
            {tc("cancel")}
          </Button>
          <Button
            type="submit"
            form="user-sheet-form"
            disabled={!dirty || update.isPending || !draft.name.trim()}
          >
            {update.isPending ? <Spinner /> : null}
            {tc("save")}
          </Button>
        </SheetFooter>
        <ConfirmDialog
          open={confirm === "deactivate"}
          onOpenChange={(open) => !open && setConfirm(null)}
          title={t("deactivateTitle", { name: user.name })}
          description={t("deactivateText")}
          confirmLabel={t("deactivate")}
          destructive
          onConfirm={save}
        />
        <ConfirmDialog
          open={confirm === "demote"}
          onOpenChange={(open) => !open && setConfirm(null)}
          title={t("demoteTitle")}
          description={t("demoteText", { name: user.name })}
          onConfirm={save}
        />
        <ConfirmDialog
          open={confirm === "revoke"}
          onOpenChange={(open) => !open && setConfirm(null)}
          title={t("revokeTitle", { name: user.name })}
          description={t("revokeText")}
          confirmLabel={t("revokeSessions")}
          destructive
          onConfirm={revokeAll}
        />
        <ConfirmDialog
          open={confirm === "twoFactor"}
          onOpenChange={(open) => !open && setConfirm(null)}
          title={t("resetTwoFactorTitle", { name: user.name })}
          description={t("resetTwoFactorText")}
          confirmLabel={t("resetTwoFactor")}
          destructive
          onConfirm={async () => {
            try {
              await resetTwoFactor.mutateAsync(user.id);
              toast.success(t("twoFactorReset"));
            } catch (cause) {
              toast.error(errorMessage(cause));
              throw cause;
            }
          }}
        />
      </SheetContent>
    </Sheet>
  );
}
