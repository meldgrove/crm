import type { WebhookDeliveryStatus, WebhookStatus } from "@crm/shared/api/webhooks";
import { WEBHOOK_WILDCARD } from "@crm/shared/webhooks";
import { Badge } from "@/components/ui/badge";
import { useT } from "@/i18n";
import { messages, topicKeys, type MessageKey } from "../messages";

type Variant = "secondary" | "outline" | "destructive";

const WEBHOOK_STATUS: Record<WebhookStatus, { label: MessageKey; variant: Variant }> = {
  active: { label: "statusActive", variant: "secondary" },
  paused: { label: "statusPaused", variant: "outline" },
  disabled: { label: "statusDisabled", variant: "destructive" },
};

const DELIVERY_STATUS: Record<WebhookDeliveryStatus, { label: MessageKey; variant: Variant }> = {
  pending: { label: "deliveryPending", variant: "outline" },
  succeeded: { label: "deliverySucceeded", variant: "secondary" },
  failed: { label: "deliveryFailed", variant: "destructive" },
};

export const DELIVERY_STATUS_LABELS: Record<WebhookDeliveryStatus, MessageKey> = {
  pending: "deliveryPending",
  succeeded: "deliverySucceeded",
  failed: "deliveryFailed",
};

export function WebhookStatusBadge({ status }: { status: WebhookStatus }) {
  const t = useT(messages);
  const entry = WEBHOOK_STATUS[status];
  return <Badge variant={entry.variant}>{t(entry.label)}</Badge>;
}

export function DeliveryStatusBadge({ status }: { status: WebhookDeliveryStatus }) {
  const t = useT(messages);
  const entry = DELIVERY_STATUS[status];
  return <Badge variant={entry.variant}>{t(entry.label)}</Badge>;
}

/** "Contacts · Created" with the topic code, or the code alone for unknown topics. */
export function TopicLabel({ topic, withCode = true }: { topic: string; withCode?: boolean }) {
  const t = useT(messages);
  if (topic === WEBHOOK_WILDCARD) return <span>{t("allTopics")}</span>;
  const keys = topicKeys(topic);
  if (!keys) return <code className="text-xs">{topic}</code>;
  return (
    <span className="inline-flex flex-wrap items-baseline gap-x-1.5">
      <span>
        {t(keys.group)} · {t(keys.action)}
      </span>
      {withCode ? <code className="text-muted-foreground text-xs">{topic}</code> : null}
    </span>
  );
}

/** A short summary of a subscription's topics. */
export function TopicsSummary({ topics }: { topics: string[] }) {
  const t = useT(messages);
  if (topics.includes(WEBHOOK_WILDCARD)) return <span>{t("allTopics")}</span>;
  if (topics.length === 1) return <TopicLabel topic={topics[0]!} withCode={false} />;
  return <span>{t("topicCount", { count: topics.length })}</span>;
}
