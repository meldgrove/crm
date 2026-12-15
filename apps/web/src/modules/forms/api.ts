import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  ContactSubmissionList,
  Form,
  FormCreate,
  FormList,
  FormPatch,
  FormStatus,
  FormSubmissionDetail,
  SubmissionExport,
  SubmissionList,
  SubmissionOutcomeFilter,
} from "@crm/shared/api/forms";
import { ApiError, api, apiUrl } from "@/lib/api";
import { csvBlob } from "@/lib/records";

export type FormListParams = { q?: string; status?: FormStatus; page: number };
export type SubmissionParams = { q?: string; outcome?: SubmissionOutcomeFilter; page: number };

export const SUBMISSIONS_PAGE_SIZE = 25;
export const FORMS_PAGE_SIZE = 50;

export const formKeys = {
  all: ["forms"] as const,
  list: (params: FormListParams) => ["forms", "list", params] as const,
  detail: (id: string) => ["forms", "detail", id] as const,
  submissions: (id: string, params: SubmissionParams) => ["forms", "submissions", id, params] as const,
  submission: (id: string) => ["forms", "submission", id] as const,
  contact: (contactId: string) => ["forms", "contact", contactId] as const,
};

export function useForms(params: FormListParams) {
  return useQuery({
    queryKey: formKeys.list(params),
    queryFn: ({ signal }) =>
      api.get<FormList>(
        "/forms",
        { q: params.q, status: params.status, page: params.page, pageSize: FORMS_PAGE_SIZE },
        signal,
      ),
    placeholderData: keepPreviousData,
  });
}

export function useForm(id: string) {
  return useQuery({
    queryKey: formKeys.detail(id),
    queryFn: ({ signal }) => api.get<Form>(`/forms/${id}`, undefined, signal),
  });
}

export function useSubmissions(formId: string, params: SubmissionParams) {
  return useQuery({
    queryKey: formKeys.submissions(formId, params),
    queryFn: ({ signal }) =>
      api.get<SubmissionList>(
        `/forms/${formId}/submissions`,
        { q: params.q, outcome: params.outcome, page: params.page, pageSize: SUBMISSIONS_PAGE_SIZE },
        signal,
      ),
    placeholderData: keepPreviousData,
  });
}

export function useSubmission(id: string | undefined) {
  return useQuery({
    queryKey: formKeys.submission(id ?? ""),
    queryFn: ({ signal }) => api.get<FormSubmissionDetail>(`/submissions/${id}`, undefined, signal),
    enabled: Boolean(id),
  });
}

export function useContactSubmissions(contactId: string) {
  return useQuery({
    queryKey: formKeys.contact(contactId),
    queryFn: ({ signal }) =>
      api.get<ContactSubmissionList>("/submissions", { contactId, pageSize: 50 }, signal),
  });
}

function useInvalidate() {
  const client = useQueryClient();
  return () => client.invalidateQueries({ queryKey: formKeys.all });
}

export function useCreateForm() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (input: FormCreate) => api.post<Form>("/forms", input),
    onSuccess: invalidate,
  });
}

export function useUpdateForm(id: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: FormPatch) => api.patch<Form>(`/forms/${id}`, input),
    onSuccess: (form) => {
      client.setQueryData(formKeys.detail(id), form);
      void client.invalidateQueries({ queryKey: formKeys.all });
    },
  });
}

export function useFormAction() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, action }: { id: string; action: "publish" | "close" | "reopen" | "duplicate" }) =>
      api.post<Form>(`/forms/${id}/${action}`),
    onSuccess: (form, { id, action }) => {
      if (action !== "duplicate") client.setQueryData(formKeys.detail(id), form);
      void client.invalidateQueries({ queryKey: formKeys.all });
    },
  });
}

export function useDeleteForm() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.delete<{ ok: true }>(`/forms/${id}`),
    // Refresh the lists, but not the deleted form's own queries: its page is still open
    // until the app navigates away, and refetching them would only answer 404.
    onSuccess: (_result, id) =>
      client.invalidateQueries({
        queryKey: formKeys.all,
        predicate: (query) => !query.queryKey.includes(id),
      }),
  });
}

export function useDeleteSubmission() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.delete<{ ok: true }>(`/submissions/${id}`),
    onSuccess: (_result, id) => {
      // The submission's sheet is still open while it closes: don't refetch it (404).
      void client.invalidateQueries({
        queryKey: formKeys.all,
        predicate: (query) => !query.queryKey.includes(id),
      });
      void client.invalidateQueries({ queryKey: ["activities"] });
    },
  });
}

/** Downloads `POST /forms/{id}/submissions/export` as a file. */
export async function downloadSubmissions(formId: string, body: SubmissionExport): Promise<void> {
  const response = await fetch(apiUrl(`/forms/${formId}/submissions/export`), {
    method: "POST",
    credentials: "same-origin",
    headers: { accept: "text/csv, application/json", "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    let error: { code?: string; message?: string; fields?: Record<string, string[]> } | undefined;
    try {
      error = ((await response.json()) as { error?: typeof error }).error;
    } catch {
      error = undefined;
    }
    throw new ApiError(
      response.status,
      error?.code ?? "internal_error",
      error?.message ?? `Request failed (${response.status})`,
      error?.fields,
    );
  }
  const blob = csvBlob(await response.text());
  const disposition = response.headers.get("content-disposition") ?? "";
  const name =
    /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(disposition)?.[1] ??
    `submissions-${new Date().toISOString().slice(0, 10)}.csv`;
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = decodeURIComponent(name);
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
