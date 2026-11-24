import { createWebhookSchema, updateWebhookSchema, type Webhook } from "@crm/shared/api/webhooks";
import { parseInput } from "../http/openapi";
import {
  createWebhook,
  deleteWebhook,
  enableWebhook,
  getWebhook,
  listWebhooks,
  sendTestEvent,
  updateWebhook,
} from "../modules/webhooks/service";
import type { Setting, SettingRow } from "./settings";

/** What the webhook list shows at a glance. */
function row(webhook: Webhook): SettingRow {
  return {
    name: "webhooks",
    id: webhook.id,
    state: webhook.urlHint === null ? "incomplete" : "set",
    hints: [
      `"${webhook.name}" ${webhook.urlHint ?? "…"}`,
      webhook.status,
      webhook.topics.includes("*") ? "all topics" : `${webhook.topics.length} topics`,
      ...(webhook.lastDelivery ? [`last delivery ${webhook.lastDelivery.status}`] : []),
      ...(webhook.urlHint === null
        ? ["the saved URL can't be read with this ENCRYPTION_KEY: apply it again"]
        : []),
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
      const input = parseInput(updateWebhookSchema, body);
      const webhook = await updateWebhook(ctx, id, input);
      // The page's Enable button.
      const enable = input.isActive === true && webhook.status === "disabled";
      return { json: enable ? await enableWebhook(ctx, id) : webhook };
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
