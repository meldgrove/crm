import type { MeetingStatus } from "@crm/shared/api/meetings";
import { Badge } from "@/components/ui/badge";
import { useFormatter } from "@/hooks/use-me";
import { useT } from "@/i18n";
import { meetingMessages } from "./messages";

const STATUS_VARIANTS = {
  planned: "outline",
  completed: "secondary",
  cancelled: "destructive",
} as const satisfies Record<MeetingStatus, "outline" | "secondary" | "destructive">;

export function MeetingStatusBadge({ status }: { status: MeetingStatus }) {
  const t = useT(meetingMessages);
  return <Badge variant={STATUS_VARIANTS[status]}>{t(`status_${status}`)}</Badge>;
}

/**
 * "Mon, 4 May 2030, 09:30 – 10:30" in the person's time zone and format;
 * the end shows its date only when it falls on another day.
 */
export function useMeetingTime() {
  const format = useFormatter();
  return (startAt: string | null, endAt: string | null): string => {
    if (!startAt) return "";
    if (!endAt) return format.dateTime(startAt);
    const sameDay = format.date(startAt) === format.date(endAt);
    return `${format.dateTime(startAt)} – ${sameDay ? format.time(endAt) : format.dateTime(endAt)}`;
  };
}
