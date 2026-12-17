# REST API

Everything the web app does goes through one REST API, and integrations,
scripts and AI agents use the same endpoints. The API lives under `/api/v1` on
`APP_URL`, for example `https://crm.example.org/api/v1`.

- The **OpenAPI document** at `/api/v1/openapi.json` (OpenAPI 3.1) describes
  every endpoint, parameter and response. Use it to generate a client or to
  explore the API in a tool of your choice. It contains no data and needs no
  authentication.
- Administrators find a short version of this page in the app under
  **Administration → API**, with examples that use your server's address.
- Changes can be pushed to other systems with [webhooks](webhooks.md).

## Authentication

The [Hub contact lookup and follow-up](hub.md) endpoints use a personal OAuth grant.
The remaining endpoints use the API keys or sessions described below.

Send an API key as a bearer token in the `Authorization` header:

```http
GET /api/v1/contacts?pageSize=25 HTTP/1.1
Host: crm.example.org
Authorization: Bearer crm_…
```

Superadmins create keys in **Administration → API keys**. A key looks like
`crm_` followed by 43 characters. The full key is shown **once**, right after
it is created; the CRM stores only a hash of it and shows its first characters
(the prefix) to tell keys apart. Store the key in a password manager or the
secret store of the system that uses it, never in source code.

Each key has:

- a **name** and an optional **description** (what uses it, who to ask);
- a **role** (viewer, member or manager, see below);
- **scopes**: the parts of the API it may call;
- an **expiry date**. New keys expire after one year unless you choose another
  date. "Never expires" is possible but has to be chosen explicitly.

Keys are separate users of the CRM, not stand-ins for the person who created
them:

- A key sees the records shared with it, or with the whole organization. It
  belongs to no team and does not inherit the access of its creator. Share
  records with a key the same way you share them with a person.
- Records a key creates or changes show the key's name as the author.
- A key keeps working when the person who created it is deactivated. The key
  list marks such keys ("Deactivated" next to the creator) so you can review
  them when someone leaves.

**Revoke** a key to stop it at once; this cannot be undone. Create a new key to
replace it. The list shows when each key was last used (updated at most once a
minute).

API keys can never use account or administration endpoints. A signed-in
administrator can manage users, teams and general settings. Only a signed-in
superadmin can manage integrations and software updates or read the audit log.

The web app authenticates with a session cookie instead of a key. Requests
with a cookie that change data must come from the app's own origin. When the
organization requires two-factor authentication, password accounts must
enroll before using protected endpoints. Reading `/me` and signing out stay
available during enrollment. API keys keep working under their own scopes.

| Status | Meaning                                                                                                               |
| ------ | --------------------------------------------------------------------------------------------------------------------- |
| `401`  | No key, or the key is unknown, expired or revoked.                                                                    |
| `403`  | The key lacks the endpoint's scope, its role does not allow the action, or the endpoint is for signed-in people only. |
| `404`  | The record does not exist or the key may not see it (the two are not distinguished).                                  |

## Roles

The role caps what a key may do with the records it can access.

| Role    | May                                                                                                                                             |
| ------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| viewer  | Read records it may see. Never changes anything, even with write scopes.                                                                        |
| member  | Create records, and change records shared with it for writing. Records shared with it for managing it may also share, delete and restore.       |
| manager | Like a member, and also send, schedule, cancel and retry mailings, and give the templates, forms, segments and mailings it creates to any team. |

Keys belong to no team, so the access a key has comes from what is shared
with it (or with everyone); the role only caps it. A record a key creates is
shared with that key for managing, so the key can read, change and delete it
afterwards.

There are no administrator keys.

## Scopes

A request needs the endpoint's scope **and** a role that allows the action
**and** access to the record. Choose only the scopes an integration needs.
Viewer keys can only hold read scopes.

| Data                  | Read scope           | Write scope           |
| --------------------- | -------------------- | --------------------- |
| Contacts              | `contacts:read`      | `contacts:write`      |
| Organizations         | `organizations:read` | `organizations:write` |
| Deals                 | `deals:read`         | `deals:write`         |
| Forms                 | `forms:read`         | `forms:write`         |
| Segments              | `segments:read`      | `segments:write`      |
| Mailings              | `mailings:read`      | `mailings:write`      |
| Activities (timeline) | `activities:read`    | `activities:write`    |
| Fields and settings   | `metadata:read`      |                       |

A missing scope answers `403` with a message naming the scope. Scopes cannot be
changed after a key is created; create a new key instead.

[Imported attendance](attendance.md) is available only on the contact's
timeline to a signed-in person in the approved audience. API keys do not
receive it, including with `activities:read`.

**Contacts inside other records** need `contacts:read` as well. Deal contacts and form submissions show
a contact's name and email, so a key without `contacts:read` sees none of
them. Contact filters match nothing for that key. Requests that name a contact (`contactId`, `contactIds`, the contact
links of deals and organizations) answer `403` without the scope.
`POST /emails/send` still sends to plain addresses, but does not match them
to contacts: no contact name, merge fields or timeline link.

`GET /emails/accounts`, the accounts a key can send from, needs `mailings:write`
like sending does. The mailings in `GET /segments/{id}/usage` need
`mailings:read`; without it the answer only counts them.

## Managing API keys

Superadmins manage keys in the app, or with these endpoints while signed in
(they do not accept API keys):

| Method and path              | Does                                                                                                                                                                                    |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api-keys`              | Lists keys: name, description, prefix, role, scopes, last use, expiry, status (`active`, `expired`, `revoked`) and the creator, with `isActive: false` when the creator is deactivated. |
| `POST /api-keys`             | Creates a key and returns `{ apiKey, token }`. The token is never returned again.                                                                                                       |
| `PATCH /api-keys/{id}`       | Changes the name or description.                                                                                                                                                        |
| `POST /api-keys/{id}/revoke` | Revokes the key at once. Revoking twice changes nothing.                                                                                                                                |

```json
{
  "name": "Newsletter sync",
  "description": "Reads contacts for the newsletter tool. Ask Ada.",
  "role": "member",
  "scopes": ["contacts:read", "contacts:write"],
  "expiresAt": "2027-06-30T23:59:59Z"
}
```

Leave out `expiresAt` for the default of one year; send `null` for a key that
never expires. Creating, changing and revoking keys is recorded in the audit
log (category security).

On the server, the
[operator command](deployment.md#settings-from-the-command-line) creates keys
(`cli tokens create api-key`, with `exec` and into a private file, as shown
there), lists and revokes them. The creator of such a key is empty.

## Requests and responses

- Request and response bodies are JSON (`Content-Type: application/json`).
  Bodies may be at most 12 MB; without a valid sign-in or key, a body over
  64 KB answers `401`.
- Dates and times are ISO 8601 strings in UTC, such as
  `2026-05-04T09:30:00.000Z`; dates without a time are `2026-05-04`.
  Dates of records need a year from 1000 on; `0026-05-04` is refused.
- Records carry a `version`. Send the version you started from with an edit;
  if someone changed the record in the meantime, the answer is `409` and
  nothing is saved. Read the record again and repeat the change.
  Mailings have no `version`: send the `updatedAt` you read as
  `expectedUpdatedAt` when you change or send one. Without it nothing is
  checked.
- Deleted records are not returned (except to administrators where noted).
- Responses may gain new properties. Ignore properties you do not know.

## Pagination

Lists are paged:

| Parameter  | Default | Meaning                      |
| ---------- | ------- | ---------------------------- |
| `page`     | 1       | The page, starting at 1.     |
| `pageSize` | 50      | Items per page, at most 200. |

The response holds the items and the numbers to page through them:

```json
{ "items": [], "total": 134, "page": 2, "pageSize": 50 }
```

Pages are counted at request time: when records are added or removed while you
page, an item can move to another page. When you read everything, sort by a
field that does not change, such as the creation time.

## List filters

Record lists also take:

| Parameter   | Meaning                                                            |
| ----------- | ------------------------------------------------------------------ |
| `q`         | Search text, matched against the record's searchable fields.       |
| `sort`      | A field key to sort by.                                            |
| `direction` | `asc` or `desc`.                                                   |
| `filter`    | A filter as JSON (the same filters the list views in the app use). |

The fields of each record type, which of them can be filtered and sorted, and
the filter format are described in [Records](records.md). The field catalog of
your installation, including custom fields, is available from the API
(`metadata:read`).

## Errors

Every error has the same body:

```json
{
  "error": {
    "code": "validation_error",
    "message": "Check the highlighted fields",
    "fields": { "email": ["Enter a valid email address"] }
  }
}
```

Branch on `code`, never on `message`: messages are meant for people and may
change. `fields` comes with validation errors and names the fields by their
path (`organizations.0.role`).

| Code                | Status | Meaning                                                                                  |
| ------------------- | ------ | ---------------------------------------------------------------------------------------- |
| `bad_request`       | 400    | The request is malformed, e.g. invalid JSON or an invalid `Idempotency-Key`.             |
| `unauthorized`      | 401    | Not signed in, or the API key is unknown, expired or revoked.                            |
| `forbidden`         | 403    | Not allowed: missing scope, role or access.                                              |
| `not_found`         | 404    | The record or endpoint does not exist, or you may not see it.                            |
| `conflict`          | 409    | The record changed meanwhile, a unique value is taken, or an `Idempotency-Key` conflict. |
| `payload_too_large` | 413    | The body is larger than allowed.                                                         |
| `validation_error`  | 422    | Invalid input; see `fields`.                                                             |
| `rate_limited`      | 429    | Too many requests; wait `Retry-After` seconds.                                           |
| `internal_error`    | 500    | Unexpected error. Details are only in the server log.                                    |
| `unavailable`       | 503    | The server cannot answer right now; try again later.                                     |

## Safe retries with Idempotency-Key

A network error can leave you unsure whether a change was made. Send an
`Idempotency-Key` header with `POST`, `PATCH`, `PUT` and `DELETE` requests to
retry safely:

```http
POST /api/v1/contacts HTTP/1.1
Host: crm.example.org
Authorization: Bearer crm_…
Content-Type: application/json
Idempotency-Key: 3f6c1c8e-6a5e-4d43-9a57-0b7e2f1d9c21

{"firstName":"Ada","lastName":"Example","email":"ada@example.org"}
```

- The key is any text of 1 to 200 printable ASCII characters. Use a new UUID
  for each intended change, and store it with the job that sends the request
  so a retry after a crash uses the same key.
- The first request with a key runs normally. Its status and body are stored
  with a fingerprint of the method, the path with its query, and the body.
  The CRM commits the response, record changes and queued work together.
  If the connection drops before you get the response, retry the identical
  request with the same key. This also protects against queueing an email twice.
- Repeating the **same request with the same key** returns the stored response
  without running the request again. The response has the header
  `Idempotent-Replayed: true`. CSV exports keep their original filename
  and content type.
- The same key with a **different request** (another body, path or method)
  answers `409`.
- A repeat **while the first request is still running** answers `409` with
  `Retry-After: 1`. Wait, then send it again.
- Responses that changed nothing are not stored: invalid input (`400`, `422`),
  rate limits (`429`) and server errors (`5xx`). Fix the request and send it
  again with the same key.
- Keys belong to one API key and are kept for **24 hours**. After that, the
  same key runs the request again.

The header only applies to API keys; requests from the web app ignore it.

## Rate limits

Each API key may send `API_RATE_LIMIT_PER_MINUTE` requests per minute (600
unless the server is configured otherwise), counted in fixed one-minute
windows shared by all server processes. Above the limit the API answers `429`
with a `Retry-After` header in seconds. Wait at least that long, and back off
with random jitter when you retry other temporary errors (`503`, network
errors).

Sign-in and the public pages have their own limits.

## OpenAPI

`GET /api/v1/openapi.json` returns the OpenAPI 3.1 document of the running
version. Two security schemes describe the authentication: `apiKey` (HTTP
bearer) and `session` (the web app's cookie). Administration endpoints list
only `session`. Each endpoint has a tag (Contacts, Webhooks, …), a summary and
its error responses.

## Configuration

| Variable                    | Default | Meaning                                                                |
| --------------------------- | ------- | ---------------------------------------------------------------------- |
| `API_RATE_LIMIT_PER_MINUTE` | `600`   | Requests per minute per API key on `/api/v1`; `0` turns the limit off. |

Idempotency records older than 24 hours are removed by the hourly maintenance
job. All environment variables are described in
[Configuration](configuration.md).

## Private appointments and deliberate meeting entries

These operations require an interactive session. API keys, MCP and delegated
contact lookup cannot access the archive or post meetings.

- `GET /appointment-archive` accepts an optional `after` cursor.
  `GET /appointment-archive/{id}` returns a permitted read-only view.
- `POST /meeting-activities/preview` checks the current user's contact write
  access and returns the normalized entry, contact, audience and a ten-minute
  confirmation for that exact change. Use a fresh UUID as `operationId`.
- After explicit review, send the returned `entry`, `expiresAt` and
  `confirmation` with `confirmed: true` to `POST /meeting-activities/confirm`.
  Retry the same body after a timeout. Each installation and user has an
  independent receipt per operation. A changed entry conflicts. CRM checks
  current access and the target even on a retry.
- `DELETE /meeting-activities/{id}` retracts a saved entry on its contact.
  See [Meeting activities](guide/meeting-activities.md) for the correction
  and retention rules.

## Follow-ups

`GET /follow-ups` lists the signed-in person's open actions, with today's
date in their CRM time zone. `GET /follow-ups/{entityType}/{entityId}`
returns the current `followUp` or null. Use `contact`, `organization` or
`deal`. API keys need the record type's read scope for this lookup and
write scope for the change. The record's access rules apply.

To create, send a PUT to the same record path with this body.

```json
{ "revision": null, "value": { "action": "Call back", "dueDate": "2027-04-15", "remind": true } }
```

For edits, send the revision from the latest GET. To finish, send that
revision and `"value": null`. A stale revision or missing owner returns 409.
