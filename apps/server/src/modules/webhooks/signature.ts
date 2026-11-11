import { createHmac, timingSafeEqual } from "node:crypto";
import { WEBHOOK_TOLERANCE_SECONDS } from "@crm/shared/webhooks";
import { randomToken } from "../../core/crypto";

/** A new signing secret. Shown once; stored encrypted. */
export function generateWebhookSecret(): string {
  return `whsec_${randomToken(32)}`;
}

/** `sha256=<hex HMAC-SHA256(secret, "<timestamp>.<body>")>` (header `x-webhook-signature`). */
export function signWebhook(secret: string, timestamp: number, body: string): string {
  return `sha256=${createHmac("sha256", secret).update(`${timestamp}.`).update(body).digest("hex")}`;
}

/**
 * What a receiver does (docs/webhooks.md): recompute the signature over the
 * raw body, compare in constant time and reject stale timestamps.
 */
export function verifyWebhookSignature(input: {
  secret: string;
  body: string;
  timestamp: string | null | undefined;
  signature: string | null | undefined;
  nowSeconds?: number;
  toleranceSeconds?: number;
}): boolean {
  const { timestamp, signature } = input;
  if (!timestamp || !/^\d{1,12}$/.test(timestamp)) return false;
  if (!signature || !/^sha256=[0-9a-f]{64}$/.test(signature)) return false;
  const now = input.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (Math.abs(now - Number(timestamp)) > (input.toleranceSeconds ?? WEBHOOK_TOLERANCE_SECONDS)) return false;
  const expected = signWebhook(input.secret, Number(timestamp), input.body);
  return timingSafeEqual(Buffer.from(expected), Buffer.from(signature));
}
