import { useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { Plus, UsersRound } from "lucide-react";
import { toast } from "sonner";
import { Page, PageHeader } from "@/components/layout/page";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useT } from "@/i18n";
import { common } from "@/i18n/common";
import { useCreateTeam, useTeams } from "../api";
import { teamsMessages } from "../messages";
import { TeamDot } from "../components/team-dot";
import { TeamForm } from "../components/team-form";

function CreateTeamDialog(props: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const t = useT(teamsMessages);
  const tc = useT(common);
  const create = useCreateTeam();
  const navigate = useNavigate();
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("createTitle")}</DialogTitle>
          <DialogDescription>{t("description")}</DialogDescription>
        </DialogHeader>
        {props.open ? (
          <TeamForm
            id="create-team"
            initial={{ name: "", description: "", color: null }}
            onSubmit={async (values) => {
              const team = await create.mutateAsync(values);
              toast.success(t("created"));
              props.onOpenChange(false);
              await navigate({ to: "/admin/teams/$id", params: { id: team.id } });
            }}
            footer={({ pending, valid }) => (
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => props.onOpenChange(false)}>
                  {tc("cancel")}
                </Button>
                <Button type="submit" disabled={pending || !valid}>
                  {pending ? <Spinner /> : null}
                  {t("create")}
                </Button>
              </DialogFooter>
            )}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

/** Admin → Teams. */
export function TeamsPage() {
  const t = useT(teamsMessages);
  const teams = useTeams();
  const [creating, setCreating] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const visible = (teams.data ?? []).filter((team) => showArchived || !team.archived);
  const archivedCount = (teams.data ?? []).filter((team) => team.archived).length;

  return (
    <Page>
      <PageHeader
        title={t("title")}
        description={t("description")}
        actions={
          <Button onClick={() => setCreating(true)}>
            <Plus />
            {t("create")}
          </Button>
        }
      />
      {archivedCount > 0 ? (
        <div className="flex items-center gap-2">
          <Switch id="show-archived" checked={showArchived} onCheckedChange={setShowArchived} />
          <Label htmlFor="show-archived" className="font-normal">
            {t("showArchived")} ({archivedCount})
          </Label>
        </div>
      ) : null}
      {teams.isPending ? (
        <LoadingState />
      ) : teams.isError ? (
        <ErrorState error={teams.error} onRetry={() => void teams.refetch()} />
      ) : visible.length === 0 ? (
        <EmptyState
          icon={<UsersRound />}
          title={t("emptyTitle")}
          description={t("emptyText")}
          action={
            <Button variant="outline" onClick={() => setCreating(true)}>
              <Plus />
              {t("create")}
            </Button>
          }
        />
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("name")}</TableHead>
              <TableHead className="text-right">{t("members")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {visible.map((team) => (
              <TableRow key={team.id}>
                <TableCell className="whitespace-normal">
                  <div className="flex items-center gap-2">
                    <TeamDot color={team.color} />
                    <Link
                      to="/admin/teams/$id"
                      params={{ id: team.id }}
                      className="font-medium underline-offset-4 hover:underline"
                    >
                      {team.name}
                    </Link>
                    {team.archived ? <Badge variant="outline">{t("archived")}</Badge> : null}
                  </div>
                  {team.description ? (
                    <p className="text-muted-foreground mt-0.5 line-clamp-2 text-xs">{team.description}</p>
                  ) : null}
                </TableCell>
                <TableCell className="text-right tabular-nums">{team.memberCount}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      <CreateTeamDialog open={creating} onOpenChange={setCreating} />
    </Page>
  );
}
