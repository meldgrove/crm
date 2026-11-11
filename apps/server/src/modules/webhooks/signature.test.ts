import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { generateWebhookSecret, signWebhook, verifyWebhookSignature } from "./signature";

const secret = "whsec_test-secret";
const body = '{"id":"7f1d5d1e-8d7e-4a43-9a8f-1f0b7c1e2d3a","topic":"contact.created","data":{"name":"Ada"}}';

describe("webhook signatures", () => {
  it("signs '<timestamp>.<body>' with HMAC-SHA256", () => {
    const expected = createHmac("sha256", secret).update(`1700000000.${body}`).digest("hex");
    expect(signWebhook(secret, 1_700_000_000, body)).toBe(`sha256=${expected}`);
  });

  it("verifies a fresh signature and rejects tampering", () => {
    const signature = signWebhook(secret, 1_700_000_000, body);
    const base = { secret, body, timestamp: "1700000000", signature, nowSeconds: 1_700_000_100 };
    expect(verifyWebhookSignature(base)).toBe(true);
    expect(verifyWebhookSignature({ ...base, body: `${body} ` })).toBe(false);
    expect(verifyWebhookSignature({ ...base, secret: "whsec_other" })).toBe(false);
    expect(verifyWebhookSignature({ ...base, timestamp: "1700000001" })).toBe(false);
    expect(verifyWebhookSignature({ ...base, signature: signature.toUpperCase() })).toBe(false);
    expect(verifyWebhookSignature({ ...base, signature: undefined })).toBe(false);
  });

  it("rejects timestamps outside the five-minute window", () => {
    const signature = signWebhook(secret, 1_700_000_000, body);
    const base = { secret, body, timestamp: "1700000000", signature };
    expect(verifyWebhookSignature({ ...base, nowSeconds: 1_700_000_300 })).toBe(true);
    expect(verifyWebhookSignature({ ...base, nowSeconds: 1_700_000_301 })).toBe(false);
    expect(verifyWebhookSignature({ ...base, nowSeconds: 1_699_999_699 })).toBe(false);
    expect(verifyWebhookSignature({ ...base, timestamp: "-1" })).toBe(false);
  });

  it("generates distinct secrets with a recognizable prefix", () => {
    const first = generateWebhookSecret();
    expect(first).toMatch(/^whsec_[\w-]{43}$/);
    expect(generateWebhookSecret()).not.toBe(first);
  });
});
