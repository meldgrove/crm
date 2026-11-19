import type { EventStatus, Registration, RegistrationState } from "@crm/shared/api/events";
import { isOpenInvitation } from "@crm/shared/api/events";
import { Badge } from "@meldgrove/ui/badge";
import { useT } from "@/i18n";
import { cn } from "@meldgrove/ui/utils";
import { eventMessages } from "./messages";

const TONES = {
  gray: "border-border bg-muted text-muted-foreground",
  green: "border-transparent bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200",
  amber: "border-transparent bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200",
  red: "border-transparent bg-red-100 text-red-900 dark:bg-red-950 dark:text-red-200",
  blue: "border-transparent bg-sky-100 text-sky-900 dark:bg-sky-950 dark:text-sky-200",
  purple: "border-transparent bg-violet-100 text-violet-900 dark:bg-violet-950 dark:text-violet-200",
} as const;
type Tone = keyof typeof TONES;

export function ToneBadge({
  tone,
  children,
  className,
}: {
  tone: Tone;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <Badge variant="outline" className={cn(TONES[tone], className)}>
      {children}
    </Badge>
  );
}

const EVENT_TONES: Record<EventStatus, Tone> = {
  draft: "gray",
  published: "green",
  cancelled: "red",
  completed: "blue",
};

export function EventStatusBadge({ status }: { status: EventStatus }) {
  const t = useT(eventMessages);
  return <ToneBadge tone={EVENT_TONES[status]}>{t(`status_${status}`)}</ToneBadge>;
}

const STATE_TONES: Record<RegistrationState, Tone> = {
  open: "green",
  draft: "gray",
  cancelled: "red",
  past: "gray",
  closed: "amber",
  deadline_passed: "amber",
  full: "amber",
};

export function RegistrationStateBadge({ state }: { state: RegistrationState }) {
  const t = useT(eventMessages);
  return <ToneBadge tone={STATE_TONES[state]}>{t(`state_${state}`)}</ToneBadge>;
}

const REGISTRATION_TONES: Record<Registration["status"], Tone> = {
  pending: "amber",
  registered: "green",
  waitlisted: "purple",
  cancelled: "red",
  attended: "blue",
  no_show: "gray",
};

/** The status of a registration; open invitations show as "Invited". */
export function RegistrationStatusBadge({
  registration,
}: {
  registration: Pick<Registration, "status" | "invitedAt">;
}) {
  const t = useT(eventMessages);
  if (isOpenInvitation(registration)) return <ToneBadge tone="amber">{t("reg_invited")}</ToneBadge>;
  return (
    <ToneBadge tone={REGISTRATION_TONES[registration.status]}>{t(`reg_${registration.status}`)}</ToneBadge>
  );
}
