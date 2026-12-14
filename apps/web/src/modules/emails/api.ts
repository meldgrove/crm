import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ListResponse } from "@crm/shared/api/common";
import type {
  EmailDetail,
  EmailListQuery,
  EmailSummary,
  RecipientSuggestions,
  SendEmail,
  SendEmailResult,
  Suppression,
  SuppressionInput,
  SuppressionListQuery,
} from "@crm/shared/api/email";
import type {
  EmailAccount,
  EmailAccountCreate,
  EmailAccountPatch,
  EmailAccountTestResult,
  InboundSecret,
  SenderAccount,
} from "@crm/shared/api/email-accounts";
import type {
  EmailPreview,
  EmailPreviewInput,
  EmailTemplate,
  EmailTemplateCreate,
  EmailTemplateListQuery,
  EmailTemplatePatch,
} from "@crm/shared/api/email-templates";
import type { SystemEmail, SystemEmailInput } from "@crm/shared/api/system-email";
import type { Team } from "@crm/shared/api/teams";
import { api } from "@/lib/api";

/** Query keys of the emails module. */
export const emailKeys = {
  all: ["emails"] as const,
  list: (query: Partial<EmailListQuery>) => ["emails", "list", query] as const,
  detail: (id: string, remoteImages: boolean) => ["emails", "detail", id, remoteImages] as const,
  recipients: (query: { q?: string; ids?: string }) => ["emails", "recipients", query] as const,
  senders: () => ["emails", "senders"] as const,
  templates: () => ["emails", "templates"] as const,
  templateList: (query: Partial<EmailTemplateListQuery>) => ["emails", "templates", "list", query] as const,
  categories: () => ["emails", "templates", "categories"] as const,
  accounts: () => ["emails", "accounts"] as const,
  systemEmail: () => ["emails", "system-email"] as const,
  suppressions: (query: Partial<SuppressionListQuery>) => ["emails", "suppressions", query] as const,
  teams: () => ["emails", "teams"] as const,
};

/* The email log */

export function useEmails(query: Partial<EmailListQuery>) {
  return useQuery({
    queryKey: emailKeys.list(query),
    queryFn: ({ signal }) => api.get<ListResponse<EmailSummary>>("/emails", { ...query }, signal),
    placeholderData: keepPreviousData,
  });
}

export function useEmail(id: string, remoteImages: boolean) {
  return useQuery({
    queryKey: emailKeys.detail(id, remoteImages),
    queryFn: ({ signal }) =>
      api.get<EmailDetail>(`/emails/${id}`, { remoteImages: remoteImages ? "true" : undefined }, signal),
  });
}

/* Sending */

export function useSendEmail() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: SendEmail) => api.post<SendEmailResult>("/emails/send", input),
    onSuccess: () => client.invalidateQueries({ queryKey: emailKeys.all }),
  });
}

export function useSenderAccounts(enabled = true) {
  return useQuery({
    queryKey: emailKeys.senders(),
    queryFn: () => api.get<{ items: SenderAccount[] }>("/emails/accounts").then((data) => data.items),
    enabled,
    staleTime: 60_000,
  });
}

/** Contacts with an address, by search text or ids, with their suppression. */
export function useRecipientSuggestions(query: { q?: string; ids?: string }, enabled = true) {
  return useQuery({
    queryKey: emailKeys.recipients(query),
    queryFn: ({ signal }) => api.get<RecipientSuggestions>("/emails/recipients", query, signal),
    enabled: enabled && Boolean(query.q || query.ids),
    placeholderData: keepPreviousData,
    staleTime: 10_000,
  });
}

export function usePreview() {
  return useMutation({
    mutationFn: (input: EmailPreviewInput) => api.post<EmailPreview>("/email-templates/preview", input),
  });
}

/* Templates */

export function useTemplates(query: Partial<EmailTemplateListQuery>, enabled = true) {
  return useQuery({
    queryKey: emailKeys.templateList(query),
    queryFn: ({ signal }) => api.get<ListResponse<EmailTemplate>>("/email-templates", { ...query }, signal),
    placeholderData: keepPreviousData,
    enabled,
  });
}

export function useTemplateCategories() {
  return useQuery({
    queryKey: emailKeys.categories(),
    queryFn: () =>
      api.get<{ categories: string[] }>("/email-templates/categories").then((data) => data.categories),
  });
}

function useInvalidate(key: readonly string[]) {
  const client = useQueryClient();
  return () => client.invalidateQueries({ queryKey: key });
}

export function useSaveTemplate() {
  const invalidate = useInvalidate(emailKeys.templates());
  return useMutation({
    mutationFn: ({ id, ...input }: EmailTemplateCreate & { id?: string }) =>
      id
        ? api.patch<EmailTemplate>(`/email-templates/${id}`, input satisfies EmailTemplatePatch)
        : api.post<EmailTemplate>("/email-templates", input),
    onSuccess: invalidate,
  });
}

export function useDeleteTemplate() {
  const invalidate = useInvalidate(emailKeys.templates());
  return useMutation({
    mutationFn: (id: string) => api.delete(`/email-templates/${id}`),
    onSuccess: invalidate,
  });
}

/* Accounts (administrators) */

export function useEmailAccounts() {
  return useQuery({
    queryKey: emailKeys.accounts(),
    queryFn: () => api.get<{ items: EmailAccount[] }>("/email-accounts").then((data) => data.items),
  });
}

export function useSaveEmailAccount() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...input }: EmailAccountPatch & { id?: string }) =>
      id
        ? api.patch<EmailAccount>(`/email-accounts/${id}`, input)
        : api.post<EmailAccount>("/email-accounts", input as EmailAccountCreate),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: emailKeys.accounts() });
      void client.invalidateQueries({ queryKey: emailKeys.senders() });
    },
  });
}

export function useDeleteEmailAccount() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.delete(`/email-accounts/${id}`),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: emailKeys.accounts() });
      void client.invalidateQueries({ queryKey: emailKeys.senders() });
    },
  });
}

export function useTestEmailAccount() {
  const invalidate = useInvalidate(emailKeys.accounts());
  return useMutation({
    mutationFn: ({ id, kind }: { id: string; kind: "smtp" | "imap" }) =>
      api.post<EmailAccountTestResult>(`/email-accounts/${id}/test-${kind}`),
    onSettled: invalidate,
  });
}

export function useRotateInboundSecret() {
  const invalidate = useInvalidate(emailKeys.accounts());
  return useMutation({
    mutationFn: (id: string) => api.post<InboundSecret>(`/email-accounts/${id}/inbound-secret`),
    onSuccess: invalidate,
  });
}

/* The system email (administrators) */

export function useSystemEmail() {
  return useQuery({
    queryKey: emailKeys.systemEmail(),
    queryFn: () => api.get<SystemEmail>("/system-email"),
  });
}

export function useSaveSystemEmail() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: SystemEmailInput) => api.put<SystemEmail>("/system-email", input),
    onSuccess: (saved) => client.setQueryData(emailKeys.systemEmail(), saved),
  });
}

export function useTestSystemEmail() {
  return useMutation({ mutationFn: () => api.post<EmailAccountTestResult>("/system-email/test") });
}

export function useTeams(enabled = true) {
  return useQuery({
    queryKey: emailKeys.teams(),
    queryFn: () => api.get<{ items: Team[] }>("/teams", { archived: "false" }).then((data) => data.items),
    enabled,
    staleTime: 60_000,
  });
}

/* Suppressions (administrators) */

export function useSuppressions(query: Partial<SuppressionListQuery>) {
  return useQuery({
    queryKey: emailKeys.suppressions(query),
    queryFn: ({ signal }) => api.get<ListResponse<Suppression>>("/suppressions", { ...query }, signal),
    placeholderData: keepPreviousData,
  });
}

export function useAddSuppression() {
  const invalidate = useInvalidate([...emailKeys.all, "suppressions"]);
  return useMutation({
    mutationFn: (input: SuppressionInput) => api.post<Suppression>("/suppressions", input),
    onSuccess: invalidate,
  });
}

export function useRemoveSuppression() {
  const invalidate = useInvalidate([...emailKeys.all, "suppressions"]);
  return useMutation({
    mutationFn: (addressHash: string) => api.delete(`/suppressions/${addressHash}`),
    onSuccess: invalidate,
  });
}
