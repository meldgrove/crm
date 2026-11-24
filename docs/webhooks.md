# Webhooks

Webhooks tell other systems right away when something happens in the CRM: a
contact is created, a deal changes stage, someone registers for an event. For
each event, the CRM sends a signed JSON `POST` request to the URL of every
webhook that subscribed to it.

Webhooks only push; to read or change data, the receiving system uses the
[REST API](api.md) with an API key.

## Setting up a webhook

Administrators manage webhooks in **Administration → Webhooks**:

1. **Create webhook**: enter a name, the receiver's `https://` URL and the
   events to send (or **All events**). The URL is a secret, as its path often
   holds a token: once saved, the CRM shows only its server.
2. Copy the **signing secret** (`whsec_…`). It is shown only now; the receiver
   needs it to verify deliveries. Lost it? Rotate the secret (see below).
3. **Send test event**: the CRM sends a `webhook.test` event at once and shows
   whether the receiver answered with a 2xx status.

The webhook's page lists its deliveries. Select one to see the exact payload,
the receiver's status and response, the number of attempts and the last error,
and to send it again.

Webhooks can be **paused** (no events are recorded or sent until you resume),
edited and deleted. Deleting a webhook also deletes its delivery log; queued
deliveries are not sent. Every change is recorded in the audit log (category
security).

On the server, the
[operator command](deployment.md#settings-from-the-command-line) does the same
as `cli settings apply webhooks`. Adding one prints its secret: use `exec` and
a private file, as shown there.

## Topics

| Topic                        | Sent when                                                                                      |
| ---------------------------- | ---------------------------------------------------------------------------------------------- |
| `contact.created`            | A contact was created (in the app, by import, form, event registration, email logging or API). |
| `contact.updated`            | A contact was changed.                                                                         |
| `contact.deleted`            | A contact was deleted.                                                                         |
| `contact.merged`             | Two contacts were merged into one.                                                             |
| `organization.created`       | An organization was created.                                                                   |
| `organization.updated`       | An organization was changed.                                                                   |
| `organization.deleted`       | An organization was deleted.                                                                   |
| `deal.created`               | A deal was created.                                                                            |
| `deal.updated`               | A deal was changed.                                                                            |
| `deal.stage_changed`         | A deal moved to another stage.                                                                 |
| `deal.deleted`               | A deal was deleted.                                                                            |
| `meeting.created`            | A meeting was created.                                                                         |
| `meeting.updated`            | A meeting was changed.                                                                         |
| `meeting.deleted`            | A meeting was deleted.                                                                         |
| `event.created`              | An event was created.                                                                          |
| `event.updated`              | An event was changed.                                                                          |
| `event.deleted`              | An event was deleted.                                                                          |
| `event.registration_created` | Someone registered for an event.                                                               |
| `event.registration_updated` | A registration changed, e.g. it was cancelled.                                                 |
| `form.submission_created`    | A form was submitted.                                                                          |
| `mailing.sent`               | A mailing was sent.                                                                            |
| `activity.created`           | An entry was added to a timeline (note, call, email, …).                                       |

Subscribe to `*` to receive every topic, including topics added in later
versions. `webhook.test` is only sent by the test button and cannot be
subscribed to.

## Payload

Every delivery has the same envelope:

```json
{
  "id": "6f1c2b3a-9d4e-4f5a-8b6c-7d8e9f0a1b2c",
  "topic": "contact.created",
  "createdAt": "2026-05-04T09:30:00.000Z",
  "data": { "id": "…", "firstName": "Ada", "lastName": "Example" }
}
```

| Field       | Meaning                                                             |
| ----------- | ------------------------------------------------------------------- |
| `id`        | The event id. It stays the same for every attempt and redelivery.   |
| `topic`     | The topic.                                                          |
| `createdAt` | When the event happened (not when it was sent).                     |
| `data`      | The record as the REST API returns it, or the details of the event. |

The event exists only if the change was saved: a change that fails sends
nothing. Ignore properties you do not know; new ones may be added.

## Headers

| Header                | Value                                                                                                             |
| --------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `Content-Type`        | `application/json`                                                                                                |
| `x-webhook-id`        | The event id (same as `id` in the body).                                                                          |
| `x-webhook-topic`     | The topic.                                                                                                        |
| `x-webhook-timestamp` | Unix seconds when this attempt was signed.                                                                        |
| `x-webhook-signature` | `sha256=` followed by the lowercase hex HMAC-SHA256 of `<timestamp>.<raw body>`, keyed with the webhook's secret. |

## Verifying deliveries

Anyone who knows the receiver's URL can send it requests. Accept a delivery
only after these checks:

1. Read the **raw request body** as bytes, before any JSON parsing. Parsing and
   re-serializing changes the bytes and breaks the signature.
2. Check that `x-webhook-timestamp` is a whole number and **at most five
   minutes** away from your clock. Keep the receiver's clock synchronized.
3. Compute `HMAC-SHA256(secret, timestamp + "." + raw body)` as lowercase hex,
   prefix it with `sha256=`, and compare it with `x-webhook-signature` in
   **constant time**. The secret is the full `whsec_…` text, used as is.
4. Only then parse the JSON. Deliveries can arrive more than once (retries,
   redeliveries): remember the event `id`s you processed and skip repeats.

Node.js, without dependencies:

```js
import { createHmac, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";

const secret = process.env.CRM_WEBHOOK_SECRET; // whsec_…

/** True when the request was signed with the secret in the last five minutes. */
function verify(rawBody, headers) {
  const timestamp = headers["x-webhook-timestamp"] ?? "";
  const signature = headers["x-webhook-signature"] ?? "";
  if (!/^\d+$/.test(timestamp)) return false;
  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return false;
  const expected =
    "sha256=" + createHmac("sha256", secret).update(`${timestamp}.`).update(rawBody).digest("hex");
  return (
    signature.length === expected.length && timingSafeEqual(Buffer.from(signature), Buffer.from(expected))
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
}).listen(8080);
```

Python:

```python
import hashlib
import hmac
import time


def verify(secret: str, raw_body: bytes, timestamp: str, signature: str) -> bool:
    """True when the request was signed with the secret in the last five minutes."""
    if not timestamp.isdigit() or abs(time.time() - int(timestamp)) > 300:
        return False
    digest = hmac.new(secret.encode(), timestamp.encode() + b"." + raw_body, hashlib.sha256)
    return hmac.compare_digest("sha256=" + digest.hexdigest(), signature)
```

Keep processed event ids at least as long as deliveries can repeat: about a
day covers all automatic retries; keep them longer if administrators may
redeliver older events.

## Responding

Answer with any **2xx** status within **10 seconds**. Do slow work after
answering, for example by queueing the event. Any other answer, a timeout or a
network error counts as a failed attempt. Redirects are not followed: a `3xx`
answer is a failure, so use the final URL.

The CRM keeps the receiver's status code and the first 4,096 characters of its
response with the delivery, to help find problems. Do not answer with secrets
or personal data.

## Retries

A failed attempt is retried with growing pauses, up to 12 attempts over about
16 hours:

| After attempt | Next attempt in |
| ------------- | --------------- |
| 1             | 3 seconds       |
| 2             | 7 seconds       |
| 3             | 20 seconds      |
| 4             | 1 minute        |
| 5             | 2.5 minutes     |
| 6             | 7 minutes       |
| 7             | 18 minutes      |
| 8             | 50 minutes      |
| 9             | 2.3 hours       |
| 10, 11        | 6 hours         |

Every attempt sends the same event id and body, with a new timestamp and
signature. Deliveries to one webhook are sent one at a time, but a retry can
arrive after newer events; use `createdAt` or the record's `version` to order
them.

A delivery **fails** when its last attempt fails. A target refused by the
network rules (below) fails at once, without retries.

## Disabling after failures

When **20 deliveries in a row fail** (each after all its attempts), the
webhook is **disabled**: no new events are recorded for it and queued
deliveries are not sent. Administrators see it as "Disabled" in the list, with
the time and the failure count. A successful delivery resets the count; test
events do not count either way.

To start again: fix the receiver, send a test event, then **Enable** the
webhook (on the server: `cli settings apply webhooks --id <id>` with
`{"isActive": true}`). Enabling resets the failure count. Events that happened
while the webhook was disabled are not sent; failed deliveries can be sent
again from the delivery log.

## Redelivering

**Send again** on a delivery (or `POST /webhooks/deliveries/{id}/redeliver`)
queues it with a fresh set of attempts. It keeps the event id and the body and
is signed with the current time and the current secret. Deduplicate by id if
the receiver already processed it. The webhook must be active (not paused or
disabled).

The delivery log keeps finished deliveries for 30 days.

## Rotating the secret

**Rotate secret** creates a new secret and shows it once. The old secret stops
working immediately, so deliveries fail verification until the receiver uses
the new one; failed deliveries can be sent again afterwards. On the server:
`cli tokens create webhook-secret --webhook <id>`, with `exec` and into a
private file ([Deployment](deployment.md#settings-from-the-command-line)).

## Network rules

To keep webhooks from reaching into your own network (server-side request
forgery):

- URLs must use `https://`. Plain `http://` is allowed only when `NODE_ENV` is
  `development` or `WEBHOOK_ALLOW_HTTP=true`.
- URLs cannot contain a user name or password.
- Before every attempt, the host name is resolved, and the delivery is refused
  if **any** of its addresses is private, loopback, link-local, unique-local or
  otherwise not public: for example `10.0.0.0/8`, `172.16.0.0/12`,
  `192.168.0.0/16`, `127.0.0.0/8`, `169.254.0.0/16` (including cloud metadata
  addresses), `100.64.0.0/10`, `0.0.0.0/8`, multicast and reserved ranges,
  `::1`, `fc00::/7`, `fe80::/10`, and IPv4 addresses inside IPv6 (such as
  `::ffff:127.0.0.1`). The connection then uses only the checked addresses, so
  the name cannot be switched to another address in between.
- Saving a webhook already rejects `localhost`, `*.localhost`, `*.local` and
  literal private addresses.
- Redirects are never followed.

To deliver to systems in your own network (for example a self-hosted
automation tool next to the CRM), set `WEBHOOK_ALLOW_PRIVATE_NETWORKS=true`.
Do this only when everyone who can create webhooks (administrators) may reach
those systems.

## API

Administrators can manage webhooks with these endpoints while signed in (API
keys cannot use them):

| Method and path                                    | Does                                                               |
| -------------------------------------------------- | ------------------------------------------------------------------ |
| `GET /webhooks`                                    | Lists webhooks with status and last delivery.                      |
| `POST /webhooks`                                   | Creates a webhook; returns `{ webhook, secret }`.                  |
| `GET /webhooks/{id}`                               | One webhook. The URL and the secret are never returned.            |
| `PATCH /webhooks/{id}`                             | Changes `name`, `url`, `topics` or `isActive` (pause).             |
| `DELETE /webhooks/{id}`                            | Deletes the webhook and its deliveries.                            |
| `POST /webhooks/{id}/rotate-secret`                | New secret; returns `{ webhook, secret }`.                         |
| `POST /webhooks/{id}/test`                         | Sends `webhook.test` now; returns the delivery.                    |
| `POST /webhooks/{id}/enable`                       | Turns a paused or disabled webhook on and resets its failures.     |
| `GET /webhooks/{id}/deliveries`                    | Deliveries, newest first (`page`, `pageSize` up to 100, `status`). |
| `GET /webhooks/deliveries/{deliveryId}`            | One delivery with payload, response body and next attempt.         |
| `POST /webhooks/deliveries/{deliveryId}/redeliver` | Sends a delivery again.                                            |

## Configuration

| Variable                         | Default | Meaning                                                         |
| -------------------------------- | ------- | --------------------------------------------------------------- |
| `WEBHOOK_ALLOW_HTTP`             | `false` | Allow `http://` URLs (always allowed in development).           |
| `WEBHOOK_ALLOW_PRIVATE_NETWORKS` | `false` | Allow deliveries to private, loopback and link-local addresses. |

URLs and signing secrets are stored encrypted with `ENCRYPTION_KEY`; `urlHint`
in the API is the URL's server (`https://hooks.example.org`), or null when the
URL can't be read with the current key. Audit log entries show the server too;
those written by version 0.2.3 and earlier still hold the whole URL in the
database. All environment variables are described in
[Configuration](configuration.md).
