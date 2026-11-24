import { createWebhookSchema, updateWebhookSchema, type Webhook } from "@crm/shared/api/webhooks";
import { parseInput } from "../http/openapi";
import {
  createWebhook,
  deleteWebhook,
  getWebhook,
  listWebhooks,
  sendTestEvent,
  updateWebhook,
} from "../modules/webhooks/service";
import type { Setting, SettingRow } from "./settings";

/** What the webhook list shows at a glance. Only the receiver's address: a path can hold a token. */
function row(webhook: Webhook): SettingRow {
  return {
    name: "webhooks",
    id: webhook.id,
    state: "set",
    hints: [
      `"${webhook.name}" ${new URL(webhook.url).origin}`,
      webhook.status,
      webhook.topics.includes("*") ? "all topics" : `${webhook.topics.length} topics`,
      ...(webhook.lastDelivery ? [`last delivery ${webhook.lastDelivery.status}`] : []),
    ],
  };
}

/** `webhooks`: the receivers of events, a list (Webhooks, /api/v1/webhooks). */
export const webhooks: Setting = {
  name: "webhooks",
  label: "the receivers of events (Webhooks)",
  list: true,
  async rows(ctx) {
    const { items } = await listWebhooks(ctx);
    return items.length === 0
      ? [{ name: "webhooks", state: "not set", hints: ["no webhooks"] }]
      : items.map(row);
  },
  show: (ctx, id) => (id === undefined ? listWebhooks(ctx) : getWebhook(ctx, id)),
  async apply(ctx, body, id) {
    if (id !== undefined) {
      return { json: await updateWebhook(ctx, id, parseInput(updateWebhookSchema, body)) };
    }
    const { webhook, secret } = await createWebhook(ctx, parseInput(createWebhookSchema, body));
    return {
      json: { ...webhook, secret },
      note: `Added the webhook ${webhook.name}. ID: ${webhook.id}\nThe signing secret is not shown again.`,
    };
  },
  async remove(ctx, id) {
    const webhook = await getWebhook(ctx, id);
    await deleteWebhook(ctx, id);
    return `Deleted the webhook ${webhook.name}.`;
  },
  async test(ctx, id) {
    const delivery = await sendTestEvent(ctx, id!);
    const ok = delivery.status === "succeeded";
    return {
      ok,
      message: ok
        ? `The receiver answered HTTP ${delivery.responseStatus}.`
        : (delivery.lastError ?? "The delivery failed"),
    };
  },
};
