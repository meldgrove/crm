import {
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import type {
  InvitationResult,
  InviteUser,
  Onboarding,
  UpdateUser,
  User,
  UserList,
  UserListQuery,
} from "@crm/shared/api/users";
import type { CreateTeam, SetTeamMember, Team, TeamDetail, UpdateTeam } from "@crm/shared/api/teams";
import type { SettingsResponse, UpdateSettings } from "@crm/shared/api/settings";
import type { AuditList, AuditQuery, HistoryPage } from "@crm/shared/api/audit";
import type { SystemStatus } from "@crm/shared/api/status";
import type { RecordType } from "@crm/shared/entities";
import { api } from "@/lib/api";
import { meQuery } from "@/hooks/use-me";

/** Query keys of the admin module. */
export const adminKeys = {
  all: ["admin"] as const,
  users: () => ["admin", "users"] as const,
  userList: (query: Partial<UserListQuery>) => ["admin", "users", "list", query] as const,
  user: (id: string) => ["admin", "users", "detail", id] as const,
  teams: () => ["admin", "teams"] as const,
  team: (id: string) => ["admin", "teams", "detail", id] as const,
  settings: () => ["admin", "settings"] as const,
  audit: (query: Partial<AuditQuery>) => ["admin", "audit", query] as const,
  status: () => ["admin", "status"] as const,
  history: (type: RecordType, id: string) => ["admin", "history", type, id] as const,
};

/* Users */

export function useOnboarding() {
  return useQuery({
    queryKey: [...adminKeys.users(), "onboarding"],
    queryFn: ({ signal }) => api.get<Onboarding>("/onboarding", {}, signal),
    staleTime: 0,
  });
}

export function useUsers(query: Partial<UserListQuery>) {
  return useQuery({
    queryKey: adminKeys.userList(query),
    queryFn: ({ signal }) => api.get<UserList>("/users", { ...query }, signal),
    placeholderData: keepPreviousData,
  });
}

function useInvalidateUsers() {
  const client = useQueryClient();
  return async () => {
    await client.invalidateQueries({ queryKey: adminKeys.users() });
    await client.invalidateQueries({ queryKey: adminKeys.teams() });
    await client.invalidateQueries({ queryKey: meQuery.queryKey });
  };
}

export function useInviteUser() {
  const invalidate = useInvalidateUsers();
  return useMutation({
    mutationFn: (input: InviteUser) => api.post<InvitationResult>("/users", input),
    onSuccess: invalidate,
  });
}

export function useUpdateUser() {
  const invalidate = useInvalidateUsers();
  return useMutation({
    mutationFn: ({ id, ...input }: UpdateUser & { id: string }) => api.patch<User>(`/users/${id}`, input),
    onSuccess: invalidate,
  });
}

export function useResendInvitation() {
  const invalidate = useInvalidateUsers();
  return useMutation({
    mutationFn: (id: string) => api.post<InvitationResult>(`/users/${id}/invitation`),
    onSuccess: invalidate,
  });
}

export function useRevokeSessions() {
  const invalidate = useInvalidateUsers();
  return useMutation({
    mutationFn: (id: string) => api.post<{ revoked: number }>(`/users/${id}/revoke-sessions`),
    onSuccess: invalidate,
  });
}

export function useResetTwoFactor() {
  const invalidate = useInvalidateUsers();
  return useMutation({
    mutationFn: (id: string) => api.post<User>(`/users/${id}/reset-two-factor`),
    onSuccess: invalidate,
  });
}

/* Teams */

export function useTeams() {
  return useQuery({
    queryKey: adminKeys.teams(),
    queryFn: () => api.get<{ items: Team[] }>("/teams").then((data) => data.items),
  });
}

export function useTeam(id: string) {
  return useQuery({ queryKey: adminKeys.team(id), queryFn: () => api.get<TeamDetail>(`/teams/${id}`) });
}

function useInvalidateTeams() {
  const client = useQueryClient();
  return async () => {
    await client.invalidateQueries({ queryKey: adminKeys.teams() });
    await client.invalidateQueries({ queryKey: adminKeys.users() });
    await client.invalidateQueries({ queryKey: meQuery.queryKey });
  };
}

export function useCreateTeam() {
  const invalidate = useInvalidateTeams();
  return useMutation({
    mutationFn: (input: CreateTeam) => api.post<TeamDetail>("/teams", input),
    onSuccess: invalidate,
  });
}

export function useUpdateTeam(id: string) {
  const invalidate = useInvalidateTeams();
  return useMutation({
    mutationFn: (input: UpdateTeam) => api.patch<TeamDetail>(`/teams/${id}`, input),
    onSuccess: invalidate,
  });
}

export function useArchiveTeam(id: string) {
  const invalidate = useInvalidateTeams();
  return useMutation({
    mutationFn: (archived: boolean) =>
      api.post<TeamDetail>(`/teams/${id}/${archived ? "archive" : "unarchive"}`),
    onSuccess: invalidate,
  });
}

export function useDeleteTeam(id: string) {
  const invalidate = useInvalidateTeams();
  return useMutation({
    mutationFn: () => api.delete(`/teams/${id}`),
    onSuccess: invalidate,
  });
}

export function useSetTeamMember(teamId: string) {
  const invalidate = useInvalidateTeams();
  return useMutation({
    mutationFn: ({ userId, ...input }: SetTeamMember & { userId: string }) =>
      api.put<TeamDetail>(`/teams/${teamId}/members/${userId}`, input),
    onSuccess: invalidate,
  });
}

export function useRemoveTeamMember(teamId: string) {
  const invalidate = useInvalidateTeams();
  return useMutation({
    mutationFn: (userId: string) => api.delete<TeamDetail>(`/teams/${teamId}/members/${userId}`),
    onSuccess: invalidate,
  });
}

/* Settings */

export function useOrganizationSettings() {
  return useQuery({ queryKey: adminKeys.settings(), queryFn: () => api.get<SettingsResponse>("/settings") });
}

export function useSaveSettings() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: UpdateSettings) => api.put<SettingsResponse>("/settings", input),
    onSuccess: async (data) => {
      client.setQueryData(adminKeys.settings(), data);
      await client.invalidateQueries({ queryKey: meQuery.queryKey });
    },
  });
}

/* Audit */

export function useAudit(query: Partial<AuditQuery>) {
  return useQuery({
    queryKey: adminKeys.audit(query),
    queryFn: ({ signal }) => api.get<AuditList>("/audit", { ...query }, signal),
    placeholderData: keepPreviousData,
  });
}

export function useRecordHistory(type: RecordType, id: string, enabled: boolean) {
  return useInfiniteQuery({
    queryKey: adminKeys.history(type, id),
    queryFn: ({ pageParam, signal }) =>
      api.get<HistoryPage>(`/records/${type}/${id}/history`, { cursor: pageParam, limit: 30 }, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    enabled,
  });
}

/* Status */

export function useSystemStatus(options: { refetchInterval: number | false }) {
  return useQuery({
    queryKey: adminKeys.status(),
    queryFn: ({ signal }) => api.get<SystemStatus>("/status", undefined, signal),
    refetchInterval: options.refetchInterval,
    refetchIntervalInBackground: false,
    staleTime: 0,
    retry: false,
  });
}
