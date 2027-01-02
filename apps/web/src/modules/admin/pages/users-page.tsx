import { useEffect, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { ChevronLeft, ChevronRight, Search, UserPlus } from "lucide-react";
import { ROLES, type Role } from "@crm/shared/roles";
import { USER_STATUSES, type User, type UserStatus } from "@crm/shared/api/users";
import { Page, PageHeader } from "@meldgrove/ui/page";
import { EmptyState, ErrorState, LoadingState } from "@meldgrove/ui/states";
import { Badge } from "@meldgrove/ui/badge";
import { Button } from "@meldgrove/ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@meldgrove/ui/input-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@meldgrove/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@meldgrove/ui/table";
import { useFormatter, useMe } from "@/hooks/use-me";
import { useT } from "@/i18n";
import { SetupGuide } from "../components/setup-guide";
import { useOnboarding, useUsers } from "../api";
import { usersMessages } from "../messages";
import { roleMessages } from "../role-messages";
import { InviteDialog } from "../components/invite-dialog";
import { UserSheet } from "../components/user-sheet";

export type UsersSearch = { q?: string; role?: Role; status?: UserStatus; page?: number };

const PAGE_SIZE = 50;
const ALL = "all";

const STATUS_LABEL = {
  active: "statusActive",
  inactive: "statusInactive",
  invited: "statusInvited",
} as const;

function StatusBadge({ status }: { status: UserStatus }) {
  const t = useT(usersMessages);
  return (
    <Badge variant={status === "active" ? "secondary" : status === "invited" ? "outline" : "destructive"}>
      {t(STATUS_LABEL[status])}
    </Badge>
  );
}

function UserRow(props: { user: User; isSelf: boolean; onOpen: () => void }) {
  const t = useT(usersMessages);
  const tr = useT(roleMessages);
  const format = useFormatter();
  const { user } = props;
  const me = useMe();
  const oidc = me.security.oidc;
  const readOnly = user.role === "superadmin" && me.user.role !== "superadmin";
  return (
    <TableRow
      className={readOnly ? undefined : "cursor-pointer"}
      onClick={readOnly ? undefined : props.onOpen}
    >
      <TableCell className="max-w-64 whitespace-normal">
        <button
          disabled={readOnly}
          type="button"
          className="text-left font-medium underline-offset-4 hover:underline focus-visible:underline"
          onClick={(event) => {
            event.stopPropagation();
            props.onOpen();
          }}
        >
          {user.name}
          {props.isSelf ? <span className="text-muted-foreground font-normal"> ({t("you")})</span> : null}
        </button>
        <div className="text-muted-foreground text-xs break-all">{user.email}</div>
      </TableCell>
      <TableCell>{tr(user.role)}</TableCell>
      <TableCell>
        <StatusBadge status={user.status} />
      </TableCell>
      <TableCell className="hidden max-w-56 whitespace-normal md:table-cell">
        {user.teams.length === 0 ? (
          <span className="text-muted-foreground">{t("noTeams")}</span>
        ) : (
          <ul className="flex flex-wrap gap-x-3 gap-y-1">
            {user.teams.map((team) => (
              <li key={team.id} className={team.archived ? "text-muted-foreground line-through" : undefined}>
                {team.name}
                {team.role === "lead" ? (
                  <span className="text-muted-foreground"> · {tr("teamLead")}</span>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </TableCell>
      <TableCell className="hidden lg:table-cell">
        {user.lastLoginAt ? (
          format.dateTime(user.lastLoginAt)
        ) : (
          <span className="text-muted-foreground">{t("never")}</span>
        )}
      </TableCell>
      <TableCell className="hidden xl:table-cell">
        <div className="flex flex-wrap gap-1">
          {!oidc && user.twoFactorEnabled ? <Badge variant="secondary">{t("twoFactor")}</Badge> : null}
          {user.hasSso ? <Badge variant="secondary">{t("sso")}</Badge> : null}
          {oidc && !user.hasSso ? <Badge variant="outline">{t("unlinked")}</Badge> : null}
          {!oidc && user.passkeyCount > 0 ? (
            <Badge variant="secondary">{t("passkeys", { count: user.passkeyCount })}</Badge>
          ) : null}
        </div>
      </TableCell>
    </TableRow>
  );
}

/** Admin → Users: search, filters, invitations and the edit sheet. */
export function UsersPage(props: { search: UsersSearch }) {
  const t = useT(usersMessages);
  const tr = useT(roleMessages);
  const me = useMe();
  const navigate = useNavigate();
  const { search } = props;
  const page = search.page ?? 1;
  const [text, setText] = useState(search.q ?? "");
  const [inviting, setInviting] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const setup = useOnboarding();
  const users = useUsers({
    q: search.q,
    role: search.role,
    status: search.status,
    page,
    pageSize: PAGE_SIZE,
  });

  const setSearch = (next: Partial<UsersSearch>) =>
    void navigate({
      to: "/admin/users",
      search: (previous: UsersSearch) => ({ ...previous, page: undefined, ...next }),
      replace: true,
    });

  // Search as you type, after a short pause.
  useEffect(() => {
    const value = text.trim() || undefined;
    if (value === search.q) return;
    const timer = setTimeout(() => setSearch({ q: value }), 300);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text]);

  const selected = users.data?.items.find((user) => user.id === selectedId) ?? null;
  const total = users.data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <Page>
      <PageHeader
        title={t("title")}
        description={me.security.oidc === "groups" ? t("directoryAssignments") : t("description")}
        actions={
          <Button disabled={Boolean(me.security.oidc && setup.isPending)} onClick={() => setInviting(true)}>
            <UserPlus />
            {t("invite")}
          </Button>
        }
      />
      {setup.data && <SetupGuide setup={setup.data} invite={() => setInviting(true)} />}
      {setup.isError && <ErrorState error={setup.error} onRetry={() => void setup.refetch()} />}
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <InputGroup className="sm:max-w-xs">
          <InputGroupAddon>
            <Search />
          </InputGroupAddon>
          <InputGroupInput
            type="search"
            aria-label={t("searchLabel")}
            placeholder={t("searchLabel")}
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
        </InputGroup>
        <Select
          value={search.role ?? ALL}
          onValueChange={(value) => setSearch({ role: value === ALL ? undefined : (value as Role) })}
        >
          <SelectTrigger className="w-full sm:w-44" aria-label={t("role")}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>{t("allRoles")}</SelectItem>
            {ROLES.map((role) => (
              <SelectItem key={role} value={role}>
                {tr(role)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select
          value={search.status ?? ALL}
          onValueChange={(value) => setSearch({ status: value === ALL ? undefined : (value as UserStatus) })}
        >
          <SelectTrigger className="w-full sm:w-44" aria-label={t("status")}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>{t("allStatuses")}</SelectItem>
            {USER_STATUSES.map((status) => (
              <SelectItem key={status} value={status}>
                {t(STATUS_LABEL[status])}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {users.isPending ? (
        <LoadingState />
      ) : users.isError ? (
        <ErrorState error={users.error} onRetry={() => void users.refetch()} />
      ) : users.data.items.length === 0 ? (
        <EmptyState title={t("emptyTitle")} description={t("emptyText")} />
      ) : (
        <>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("name")}</TableHead>
                <TableHead>{t("role")}</TableHead>
                <TableHead>{t("status")}</TableHead>
                <TableHead className="hidden md:table-cell">{t("teams")}</TableHead>
                <TableHead className="hidden lg:table-cell">{t("lastSignIn")}</TableHead>
                <TableHead className="hidden xl:table-cell">{t("security")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {users.data.items.map((user) => (
                <UserRow
                  key={user.id}
                  user={user}
                  isSelf={user.id === me.user.id}
                  onOpen={() => setSelectedId(user.id)}
                />
              ))}
            </TableBody>
          </Table>
          <nav className="flex items-center justify-between gap-2 text-sm" aria-label={t("title")}>
            <span className="text-muted-foreground">
              {t("pageInfo", {
                from: (page - 1) * PAGE_SIZE + 1,
                to: Math.min(page * PAGE_SIZE, total),
                total,
              })}
            </span>
            <div className="flex gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={page <= 1}
                onClick={() => setSearch({ page: page - 1 })}
              >
                <ChevronLeft />
                {t("previous")}
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={page >= pages}
                onClick={() => setSearch({ page: page + 1 })}
              >
                {t("next")}
                <ChevronRight />
              </Button>
            </div>
          </nav>
        </>
      )}

      <InviteDialog provider={setup.data?.provider} open={inviting} onOpenChange={setInviting} />
      {selected ? (
        <UserSheet
          key={selected.id}
          user={selected}
          currentUserId={me.user.id}
          open={Boolean(selected)}
          onOpenChange={(open) => !open && setSelectedId(null)}
        />
      ) : null}
    </Page>
  );
}
