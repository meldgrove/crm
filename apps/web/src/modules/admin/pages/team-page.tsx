import { useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { Archive, ArchiveRestore, ArrowLeft, Trash2, UserPlus, X } from "lucide-react";
import { toast } from "sonner";
import { TEAM_ROLES, type TeamRole } from "@crm/shared/roles";
import type { TeamDetail } from "@crm/shared/api/teams";
import { Page, PageHeader } from "@meldgrove/ui/page";
import { ErrorState, LoadingState } from "@meldgrove/ui/states";
import { ConfirmDialog } from "@meldgrove/ui/confirm-dialog";
import { Alert, AlertDescription } from "@meldgrove/ui/alert";
import { Badge } from "@meldgrove/ui/badge";
import { Button } from "@meldgrove/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@meldgrove/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@meldgrove/ui/dialog";
import { Field, FieldGroup, FieldLabel } from "@meldgrove/ui/field";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@meldgrove/ui/select";
import { Spinner } from "@meldgrove/ui/spinner";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@meldgrove/ui/table";
import { errorMessage } from "@/lib/api";
import { loadFailed } from "@/lib/records";
import { useT } from "@/i18n";
import { common } from "@/i18n/common";
import {
  useArchiveTeam,
  useDeleteTeam,
  useRemoveTeamMember,
  useSetTeamMember,
  useTeam,
  useUpdateTeam,
} from "../api";
import { useMe } from "@/hooks/use-me";
import { teamsMessages, usersMessages } from "../messages";
import { roleMessages } from "../role-messages";
import { TeamDot } from "../components/team-dot";
import { TeamForm } from "../components/team-form";
import { PersonPicker } from "../components/person-picker";

const TEAM_ROLE_LABEL: Record<TeamRole, "teamMember" | "teamLead"> = {
  member: "teamMember",
  lead: "teamLead",
};

function AddMemberDialog(props: { team: TeamDetail; open: boolean; onOpenChange: (open: boolean) => void }) {
  const t = useT(teamsMessages);
  const tr = useT(roleMessages);
  const tc = useT(common);
  const setMember = useSetTeamMember(props.team.id);
  const [person, setPerson] = useState<string | null>(null);
  const [role, setRole] = useState<TeamRole>("member");
  const exclude = new Set(props.team.members.map((member) => member.userId));
  const superadmin = useMe().user.role === "superadmin";
  const add = async () => {
    if (!person) return;
    try {
      await setMember.mutateAsync({ userId: person, role });
      toast.success(t("added"));
      setPerson(null);
      setRole("member");
      props.onOpenChange(false);
    } catch (cause) {
      toast.error(errorMessage(cause));
    }
  };
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("addMemberTitle")}</DialogTitle>
          <DialogDescription>{props.team.name}</DialogDescription>
        </DialogHeader>
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor="member-person">{t("person")}</FieldLabel>
            {props.open ? (
              <PersonPicker
                id="member-person"
                exclude={exclude}
                excludeSuperadmins={!superadmin}
                value={person}
                onChange={(chosen) => setPerson(chosen?.id ?? null)}
                placeholder={t("choosePerson")}
                empty={t("noPeople")}
              />
            ) : null}
          </Field>
          <Field>
            <FieldLabel htmlFor="member-role">{t("teamRole")}</FieldLabel>
            <Select value={role} onValueChange={(value) => setRole(value as TeamRole)}>
              <SelectTrigger id="member-role" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {TEAM_ROLES.map((value) => (
                  <SelectItem key={value} value={value}>
                    {tr(TEAM_ROLE_LABEL[value])}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
        </FieldGroup>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => props.onOpenChange(false)}>
            {tc("cancel")}
          </Button>
          <Button type="button" disabled={!person || setMember.isPending} onClick={() => void add()}>
            {setMember.isPending ? <Spinner /> : null}
            {t("addMember")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Members(props: { team: TeamDetail }) {
  const t = useT(teamsMessages);
  const tr = useT(roleMessages);
  const { team } = props;
  const superadmin = useMe().user.role === "superadmin";
  const setMember = useSetTeamMember(team.id);
  const removeMember = useRemoveTeamMember(team.id);
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<{ id: string; name: string } | null>(null);
  const changeRole = async (userId: string, role: TeamRole) => {
    try {
      await setMember.mutateAsync({ userId, role });
      toast.success(t("roleChanged"));
    } catch (cause) {
      toast.error(errorMessage(cause));
    }
  };
  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
        <CardTitle>{t("members")}</CardTitle>
        <Button size="sm" variant="outline" disabled={team.archived} onClick={() => setAdding(true)}>
          <UserPlus />
          {t("addMember")}
        </Button>
      </CardHeader>
      <CardContent>
        {team.members.length === 0 ? (
          <p className="text-muted-foreground text-sm">{t("noMembers")}</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("person")}</TableHead>
                <TableHead>{t("teamRole")}</TableHead>
                <TableHead className="w-10">
                  <span className="sr-only">{t("removeMember")}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {team.members.map((member) => (
                <TableRow key={member.userId}>
                  <TableCell className="whitespace-normal">
                    <div className="font-medium">
                      {member.name}
                      {!member.isActive ? (
                        <Badge variant="outline" className="ml-2">
                          {t("inactive")}
                        </Badge>
                      ) : null}
                    </div>
                    <div className="text-muted-foreground text-xs break-all">
                      {member.email} · {tr(member.userRole)}
                    </div>
                  </TableCell>
                  <TableCell>
                    <Select
                      value={member.role}
                      disabled={
                        team.archived ||
                        setMember.isPending ||
                        (!superadmin && member.userRole === "superadmin")
                      }
                      onValueChange={(value) => void changeRole(member.userId, value as TeamRole)}
                    >
                      <SelectTrigger
                        size="sm"
                        className="w-32"
                        aria-label={`${t("teamRole")}: ${member.name}`}
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {TEAM_ROLES.map((value) => (
                          <SelectItem key={value} value={value}>
                            {tr(TEAM_ROLE_LABEL[value])}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </TableCell>
                  <TableCell>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`${t("removeMember")}: ${member.name}`}
                      disabled={!superadmin && member.userRole === "superadmin"}
                      title={t("removeMember")}
                      onClick={() => setRemoving({ id: member.userId, name: member.name })}
                    >
                      <X />
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
      <AddMemberDialog team={team} open={adding} onOpenChange={setAdding} />
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => !open && setRemoving(null)}
        title={t("removeTitle", { name: removing?.name ?? "" })}
        confirmLabel={t("removeMember")}
        destructive
        onConfirm={async () => {
          if (!removing) return;
          try {
            await removeMember.mutateAsync(removing.id);
            toast.success(t("removed"));
          } catch (cause) {
            toast.error(errorMessage(cause));
            throw cause;
          }
        }}
      />
    </Card>
  );
}

/** Admin → Teams → one team: details, members, archive and delete. */
export function TeamPage(props: { id: string }) {
  const oidc = useMe().security.oidc;
  const tu = useT(usersMessages);
  const t = useT(teamsMessages);
  const tc = useT(common);
  const navigate = useNavigate();
  const team = useTeam(props.id);
  const update = useUpdateTeam(props.id);
  const archive = useArchiveTeam(props.id);
  const remove = useDeleteTeam(props.id);
  const [confirm, setConfirm] = useState<"archive" | "delete" | null>(null);

  if (team.isPending) return <LoadingState />;
  if (loadFailed(team)) return <ErrorState error={team.error} onRetry={() => void team.refetch()} />;
  const data = team.data;

  const setArchived = async (archived: boolean) => {
    try {
      await archive.mutateAsync(archived);
      toast.success(archived ? t("archivedDone") : t("unarchivedDone"));
    } catch (cause) {
      toast.error(errorMessage(cause));
      throw cause;
    }
  };

  return (
    <Page className="max-w-4xl">
      <div>
        <Button asChild variant="ghost" size="sm" className="-ml-2">
          <Link to="/admin/teams">
            <ArrowLeft />
            {t("back")}
          </Link>
        </Button>
      </div>
      <PageHeader
        title={
          <span className="flex items-center gap-2">
            <TeamDot color={data.color} className="size-3" />
            {data.name}
          </span>
        }
        description={t("memberCount", { count: data.memberCount })}
        actions={
          <>
            {data.archived ? (
              <Button
                variant="outline"
                disabled={archive.isPending}
                onClick={() => void setArchived(false).catch(() => undefined)}
              >
                <ArchiveRestore />
                {t("unarchive")}
              </Button>
            ) : (
              <Button variant="outline" onClick={() => setConfirm("archive")}>
                <Archive />
                {t("archive")}
              </Button>
            )}
            <Button variant="outline" onClick={() => setConfirm("delete")}>
              <Trash2 />
              {t("delete")}
            </Button>
          </>
        }
      />
      {oidc === "groups" ? (
        <Alert>
          <AlertDescription>{tu("directoryAssignments")}</AlertDescription>
        </Alert>
      ) : null}
      {data.archived ? (
        <Alert>
          <Archive />
          <AlertDescription>{t("archivedNotice")}</AlertDescription>
        </Alert>
      ) : null}
      <Card>
        <CardHeader>
          <CardTitle>{t("details")}</CardTitle>
        </CardHeader>
        <CardContent>
          <TeamForm
            key={`${data.id}:${data.updatedAt}`}
            id="team"
            initial={{ name: data.name, description: data.description ?? "", color: data.color }}
            onSubmit={async (values) => {
              await update.mutateAsync(values);
              toast.success(t("saved"));
            }}
            footer={({ pending, dirty, valid }) => (
              <div>
                <Button type="submit" disabled={pending || !dirty || !valid}>
                  {pending ? <Spinner /> : null}
                  {tc("save")}
                </Button>
              </div>
            )}
          />
        </CardContent>
      </Card>
      <Members team={data} />
      <ConfirmDialog
        open={confirm === "archive"}
        onOpenChange={(open) => !open && setConfirm(null)}
        title={t("archiveTitle", { name: data.name })}
        description={t("archiveText")}
        confirmLabel={t("archive")}
        onConfirm={() => setArchived(true)}
      />
      <ConfirmDialog
        open={confirm === "delete"}
        onOpenChange={(open) => !open && setConfirm(null)}
        title={t("deleteTitle", { name: data.name })}
        description={t("deleteText")}
        confirmLabel={t("delete")}
        destructive
        onConfirm={async () => {
          try {
            await remove.mutateAsync();
            toast.success(t("deleted"));
            await navigate({ to: "/admin/teams" });
          } catch (cause) {
            toast.error(errorMessage(cause));
            throw cause;
          }
        }}
      />
    </Page>
  );
}
