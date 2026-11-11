import { keepPreviousData, queryOptions, useQueryClient } from "@tanstack/react-query";
import type {
  ContactRegistration,
  EmailSchedule,
  Event,
  EventReport,
  Invitation,
  RegistrationExport,
  RegistrationList,
  RegistrationListQuery,
} from "@crm/shared/api/events";
import { ApiError, api, apiUrl } from "@/lib/api";
import { recordKeys } from "@/lib/records";

/** Query keys of the events module; everything starts with `events`. */
export const eventKeys = {
  all: ["events"] as const,
  detail: (id: string) => recordKeys.detail("event", id),
  registrations: (id: string) => ["events", "registrations", id] as const,
  registrationList: (id: string, query: Partial<RegistrationListQuery>) =>
    ["events", "registrations", id, query] as const,
  report: (id: string) => ["events", "report", id] as const,
  emails: (id: string) => ["events", "emails", id] as const,
  invitations: (id: string) => ["events", "invitations", id] as const,
  contact: (contactId: string) => ["events", "contact", contactId] as const,
};

export function eventQuery(id: string) {
  return queryOptions({
    queryKey: eventKeys.detail(id),
    queryFn: ({ signal }) => api.get<Event>(`/events/${id}`, undefined, signal),
  });
}

export function registrationsQuery(id: string, query: Partial<RegistrationListQuery>) {
  return queryOptions({
    queryKey: eventKeys.registrationList(id, query),
    queryFn: ({ signal }) => api.get<RegistrationList>(`/events/${id}/registrations`, { ...query }, signal),
    placeholderData: keepPreviousData,
  });
}

export function reportQuery(id: string) {
  return queryOptions({
    queryKey: eventKeys.report(id),
    queryFn: ({ signal }) => api.get<EventReport>(`/events/${id}/report`, undefined, signal),
  });
}

export function emailsQuery(id: string) {
  return queryOptions({
    queryKey: eventKeys.emails(id),
    queryFn: async ({ signal }) =>
      (await api.get<{ items: EmailSchedule[] }>(`/events/${id}/emails`, undefined, signal)).items,
  });
}

export function invitationsQuery(id: string) {
  return queryOptions({
    queryKey: eventKeys.invitations(id),
    queryFn: async ({ signal }) =>
      (await api.get<{ items: Invitation[] }>(`/events/${id}/invitations`, undefined, signal)).items,
    // Poll while a run registers contacts.
    refetchInterval: (query) =>
      query.state.data?.some((run) => run.status === "pending" || run.status === "running") ? 2000 : false,
  });
}

export function contactRegistrationsQuery(contactId: string) {
  return queryOptions({
    queryKey: eventKeys.contact(contactId),
    queryFn: async ({ signal }) =>
      (await api.get<{ items: ContactRegistration[] }>("/registrations", { contactId }, signal)).items,
  });
}

/** Invalidates everything of the events module (event, registrations, report, emails). */
export function useInvalidateEvents() {
  const client = useQueryClient();
  return () => client.invalidateQueries({ queryKey: eventKeys.all });
}

/** Posts the export request and saves the CSV file. */
export async function downloadRegistrations(eventId: string, body: RegistrationExport): Promise<void> {
  const response = await fetch(apiUrl(`/events/${eventId}/registrations/export`), {
    method: "POST",
    credentials: "same-origin",
    headers: { accept: "text/csv, application/json", "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    let error: { code?: string; message?: string } | undefined;
    try {
      error = ((await response.json()) as { error?: typeof error }).error;
    } catch {
      error = undefined;
    }
    throw new ApiError(response.status, error?.code ?? "internal_error", error?.message ?? "Export failed");
  }
  const blob = await response.blob();
  const disposition = response.headers.get("content-disposition") ?? "";
  const name = /filename="?([^";]+)"?/i.exec(disposition)?.[1] ?? "registrations.csv";
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
