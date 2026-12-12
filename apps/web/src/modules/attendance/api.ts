import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import type {
  AttendanceSetting,
  AttendanceSettings,
  ReviewDecision,
  ReviewPage,
} from "@crm/shared/api/attendance";
import { api, errorMessage } from "@/lib/api";
import { useT } from "@/i18n";
import { messages } from "./messages";

const path = "/attendance/settings";
export const useAttendance = () =>
  useQuery({
    queryKey: ["attendance", "settings"],
    queryFn: () => api.get<AttendanceSettings>(path),
    refetchInterval: 60000,
  });
export function useSave() {
  const client = useQueryClient();
  const t = useT(messages);
  return useMutation({
    mutationFn: (body: AttendanceSetting) => api.put<AttendanceSettings>(path, body),
    gcTime: 0,
    onSuccess: (result, body) => {
      client.setQueryData(["attendance", "settings"], result);
      void client.invalidateQueries({ queryKey: ["activities"] });
      toast.success(t(body.action === "retry" || body.action === "discover" ? "queued" : "saved"));
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
}
export function useQueue(occurrenceId: string, after?: string) {
  return useQuery({
    queryKey: ["attendance", "review", occurrenceId, after],
    queryFn: () => api.get<ReviewPage>("/attendance/review", { occurrenceId, after }),
    refetchInterval: 60_000,
    gcTime: 0,
  });
}
export function useDecision(id: string) {
  const client = useQueryClient();
  const t = useT(messages);
  return useMutation({
    mutationFn: (body: ReviewDecision) => api.post("/attendance/review/" + id, body),
    onSuccess: () => {
      for (const key of ["attendance", "activities", "contacts"])
        void client.invalidateQueries({ queryKey: [key] });
      toast.success(t("saved"));
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
}
export function useReopen(occurrenceId: string) {
  const client = useQueryClient();
  const t = useT(messages);
  return useMutation({
    mutationFn: (contactId: string) =>
      api.post("/attendance/occurrences/" + occurrenceId + "/reopen", { contactId }),
    onSuccess: () => {
      for (const key of ["attendance", "activities"]) void client.invalidateQueries({ queryKey: [key] });
      toast.success(t("saved"));
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
}
