/** Code samples of the developer page. Kept in step with docs/api.md and docs/webhooks.md. */

export function listExample(baseUrl: string): string {
  return `curl "${baseUrl}/contacts?pageSize=25&q=example" \\
  -H "Authorization: Bearer $CRM_API_KEY"`;
}

export function createExample(baseUrl: string): string {
  return `curl -X POST "${baseUrl}/contacts" \\
  -H "Authorization: Bearer $CRM_API_KEY" \\
  -H "Content-Type: application/json" \\
  -H "Idempotency-Key: 3f6c1c8e-6a5e-4d43-9a57-0b7e2f1d9c21" \\
  -d '{"firstName":"Ada","lastName":"Example","email":"ada@example.org"}'`;
}

export const errorExample = `{
  "error": {
    "code": "validation_error",
    "message": "Check the highlighted fields",
    "fields": { "email": ["Enter a valid email address"] }
  }
}`;

export const webhookPayloadExample = `{
  "id": "6f1c2b3a-9d4e-4f5a-8b6c-7d8e9f0a1b2c",
  "topic": "contact.created",
  "createdAt": "2026-05-04T09:30:00.000Z",
  "data": { "id": "…", "firstName": "Ada", "lastName": "Example" }
}`;

export const verifyExample = `import { createHmac, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";

const secret = process.env.CRM_WEBHOOK_SECRET; // whsec_…

/** True when the request was signed with the secret in the last five minutes. */
function verify(rawBody, headers) {
  const timestamp = headers["x-webhook-timestamp"] ?? "";
  const signature = headers["x-webhook-signature"] ?? "";
  if (!/^\\d+$/.test(timestamp)) return false;
  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return false;
  const expected =
    "sha256=" + createHmac("sha256", secret).update(\`\${timestamp}.\`).update(rawBody).digest("hex");
  return (
    signature.length === expected.length &&
    timingSafeEqual(Buffer.from(signature), Buffer.from(expected))
  );
}

const handled = new Set(); // use a database table in production

createServer((req, res) => {
  const chunks = [];
  req.on("data", (chunk) => chunks.push(chunk));
  req.on("end", () => {
    const rawBody = Buffer.concat(chunks); // verify the exact bytes, before JSON.parse
    if (!verify(rawBody, req.headers)) {
      res.writeHead(401).end();
      return;
    }
    const event = JSON.parse(rawBody.toString("utf8"));
    if (!handled.has(event.id)) {
      handled.add(event.id);
      // … process event.topic and event.data, or queue them
    }
    res.writeHead(204).end();
  });
}).listen(8080);`;
