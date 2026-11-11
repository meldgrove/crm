import { useMutation } from "@tanstack/react-query";
import { toast } from "sonner";
import type { Registration, RegistrationPatch } from "@crm/shared/api/events";
import { useT } from "@/i18n";
import { api, errorMessage } from "@/lib/api";
import { useInvalidateEvents } from "./api";
import { eventMessages } from "./messages";

/**
 * Staff actions on one registration: check in (with an undo toast), undo
 * the check-in, change status or RSVP, delete. Every action refreshes the
 * event's lists and counts.
 */
export function useRegistrationActions() {
  const t = useT(eventMessages);
  const invalidate = useInvalidateEvents();
  const onError = (error: unknown) => toast.error(errorMessage(error));

  const undoCheckIn = useMutation({
    mutationFn: (registration: Registration) =>
      api.post<Registration>(`/registrations/${registration.id}/undo-check-in`),
    onSuccess: async (_, registration) => {
      toast.success(t("checkInUndone", { name: registration.contact.label }));
      await invalidate();
    },
    onError,
  });

  const checkIn = useMutation({
    mutationFn: (registration: Registration) =>
      api.post<Registration>(`/registrations/${registration.id}/check-in`),
    onSuccess: async (_, registration) => {
      toast.success(t("checkedIn", { name: registration.contact.label }), {
        action: { label: t("undo"), onClick: () => undoCheckIn.mutate(registration) },
      });
      await invalidate();
    },
    onError,
  });

  const update = useMutation({
    mutationFn: ({ registration, patch }: { registration: Registration; patch: RegistrationPatch }) =>
      api.patch<Registration>(`/registrations/${registration.id}`, patch),
    onSuccess: async () => {
      toast.success(t("registrationSaved"));
      await invalidate();
    },
    onError,
  });

  const remove = async (registration: Registration) => {
    try {
      await api.delete(`/registrations/${registration.id}`);
      toast.success(t("registrationDeleted"));
      await invalidate();
    } catch (error) {
      onError(error);
      throw error;
    }
  };

  return { checkIn, undoCheckIn, update, remove };
}
