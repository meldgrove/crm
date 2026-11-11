import type { EmailStatus, SuppressionReason } from "@crm/shared/api/email";
import { Badge } from "@/components/ui/badge";
import { useT } from "@/i18n";
import { messages } from "../messages";

type Variant = "secondary" | "outline" | "destructive";

const STATUS_VARIANT: Record<EmailStatus, Variant> = {
  queued: "outline",
  sent: "secondary",
  received: "secondary",
  delivered: "secondary",
  unknown: "outline",
  failed: "destructive",
  bounced: "destructive",
  complained: "destructive",
};

export function EmailStatusBadge({ status }: { status: EmailStatus }) {
  const t = useT(messages);
  return <Badge variant={STATUS_VARIANT[status]}>{t(`status_${status}`)}</Badge>;
}

export function SuppressionBadge({ reason }: { reason: SuppressionReason }) {
  const t = useT(messages);
  return (
    <Badge variant={reason === "manual" || reason === "unsubscribed" ? "outline" : "destructive"}>
      {t(`reasonLabel_${reason}`)}
    </Badge>
  );
}

/** "Ada Moreno <ada@example.org>", or the address alone. */
export function formatAddress(address: { email: string; name?: string | null }): string {
  return address.name ? `${address.name} <${address.email}>` : address.email;
}
