import { beforeEach, describe, expect, it } from "vitest";
import { sha256 } from "../core/crypto";
import { insertAccount } from "../email/test-support";
import { createApiKey, resetDatabase } from "../test/helpers";
import { createApp } from "./app";

const CHUNK = 16 * 1024;

/** Posts a body without saying its size, as `Transfer-Encoding: chunked` does. */
async function post(path: string, body: Buffer, headers: Record<string, string>) {
  let sent = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent >= body.length) return controller.close();
      const chunk = body.subarray(sent, sent + CHUNK);
      controller.enqueue(new Uint8Array(chunk));
      sent += chunk.length;
    },
  });
  const request = new Request(`http://localhost:3000${path}`, {
    method: "POST",
    headers,
    body: stream,
    duplex: "half",
  } as RequestInit);
  const response = await createApp().request(request);
  return { status: response.status, sent };
}

const json = { "content-type": "application/json" };
const contact = (bytes: number) =>
  Buffer.from(JSON.stringify({ firstName: "Ada", padding: "x".repeat(bytes) }));

describe("request size", () => {
  beforeEach(resetDatabase);

  it("reads little of a body before it knows who sends it", async () => {
    const anonymous = await post("/api/v1/contacts", contact(5 * 1024 * 1024), json);
    expect(anonymous.status).toBe(401);
    expect(anonymous.sent).toBeLessThan(200 * 1024);

    const { token } = await createApiKey({ scopes: ["contacts:write"] });
    const headers = { ...json, authorization: `Bearer ${token}` };
    expect((await post("/api/v1/contacts", contact(5 * 1024 * 1024), headers)).status).toBe(200);
    expect((await post("/api/v1/contacts", contact(12 * 1024 * 1024), headers)).status).toBe(413);
  });

  it("reads a logged message only with the secret of its account", async () => {
    const { account } = await insertAccount({ inboundSecretHash: sha256("inbound-secret") });
    const message = Buffer.from(
      `From: ada@example.org\r\nTo: grace@example.net\r\n\r\n${"x".repeat(1024 * 1024)}`,
    );
    const send = (secret: string, raw = message) =>
      post(`/api/v1/inbound-email/${account.id}`, raw, {
        "content-type": "message/rfc822",
        authorization: `Bearer ${secret}`,
      });
    const stranger = await send("wrong");
    expect(stranger.status).toBe(401);
    expect(stranger.sent).toBeLessThan(200 * 1024);
    expect((await send("inbound-secret")).status).toBe(202);
    expect((await send("inbound-secret", Buffer.alloc(10 * 1024 * 1024 + 1, 97))).status).toBe(413);
  });
});
