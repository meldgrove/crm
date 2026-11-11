import type { MailingRecipientStatus, MailingStatus } from "@crm/shared/api/mailings";
import { Badge } from "@/components/ui/badge";
import { useT } from "@/i18n";
import { mailingMessages } from "../messages";

type Variant = "default" | "secondary" | "outline" | "destructive";

const MAILING_VARIANT: Record<MailingStatus, Variant> = {
  draft: "outline",
  scheduled: "secondary",
  sending: "default",
  sent: "secondary",
  failed: "destructive",
  cancelled: "outline",
};

export function MailingStatusBadge({ status }: { status: MailingStatus }) {
  const t = useT(mailingMessages);
  return <Badge variant={MAILING_VARIANT[status]}>{t(`status_${status}`)}</Badge>;
}

const RECIPIENT_VARIANT: Record<MailingRecipientStatus, Variant> = {
  pending: "outline",
  sending: "outline",
  sent: "secondary",
  failed: "destructive",
  suppressed: "outline",
  bounced: "destructive",
  unknown: "outline",
  cancelled: "outline",
};

export function RecipientStatusBadge({ status }: { status: MailingRecipientStatus }) {
  const t = useT(mailingMessages);
  return <Badge variant={RECIPIENT_VARIANT[status]}>{t(`rstatus_${status}`)}</Badge>;
}
