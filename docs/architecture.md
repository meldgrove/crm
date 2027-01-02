# Architecture

An overview for contributors: how the parts of the CRM fit together and why
they are built the way they are. The rules for writing code (where things
go, which helper to call) are in [AGENTS.md](../AGENTS.md); setup and checks
are in [CONTRIBUTING.md](../CONTRIBUTING.md).

## Overview

```
                 browser (web app, public pages)      integrations, AI agents
                               │                                │
                               ▼                                ▼
              ┌──────────────────────────────────────────────────────────┐
              │ web process (Hono)                                       │
              │  /api/auth   sign-in, sessions, two-factor, passkeys     │
              │  /oauth/hub  personal Hub grants for contact lookup      │
              │  /api/v1     REST API + OpenAPI document                 │
              │  /mcp        MCP server (calls /api/v1 in-process)       │
              │  /public     server-rendered public pages                │
              │  /           built web app (React single-page app)       │
              │  /-/livez, /-/readyz                                     │
              └───────────────────────────┬──────────────────────────────┘
                                          │ one transaction per change:
                                          │ rows + audit + jobs + webhooks
                                          ▼
              ┌──────────────────────────────────────────────────────────┐
              │ PostgreSQL: records, sessions, rate limits, job queue    │
              └───────────────────────────┬──────────────────────────────┘
                                          ▲
              ┌───────────────────────────┴──────────────────────────────┐
              │ worker process (Graphile Worker)                         │
              │  SMTP sending · IMAP polling · webhook deliveries        │
              │  mailings · schedules · cleanup                          │
              └──────────────────────────────────────────────────────────┘
```

The repository is an npm workspace with three packages:

| Package           | Contains                                                                                                                       |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `apps/server`     | Hono web server, REST API, Better Auth, Drizzle schema and migrations, Graphile Worker tasks, email, public pages, MCP server. |
| `apps/web`        | The staff app: a React single-page app built with Vite, using `@meldgrove/ui` and Tailwind CSS.                                |
| `packages/shared` | Request and response schemas, roles and scopes, custom field and filter definitions, formatting. Used by both apps.            |

The shared schemas are the contract: the server validates requests with
them and generates the OpenAPI document from them, and the web app types
its API calls with them.

## Processes

`apps/server/src/main.ts` is the only entry point. `APP_ROLE` decides what
it starts:

- `web`: the HTTP server.
- `worker`: the background worker.
- `all`: both in one process (the default and the simplest deployment).
- `migrate`: applies the SQL migrations and the job queue's schema under an
  advisory lock, then exits.

The production build bundles the server into `apps/server/dist/main.mjs` and
the operator command into `dist/cli.mjs`; the web app is built into `apps/web/dist` and served by the same server.
One Docker image runs every role.

PostgreSQL is the only stateful dependency. There is no cache, message
broker or file storage: sessions, rate-limit counters, idempotency records,
the job queue, webhook deliveries and queued emails are all tables. This
keeps operations simple (one backup holds everything) and lets every write
be one transaction.

## Request flow

`apps/server/src/http/app.ts` assembles the application. A request passes:

1. **Request id and log.** Every response carries `X-Request-Id`; one log
   line per request records method, path, status, duration and the kind of
   principal.
2. **Security headers**: a strict content security policy and
   `frame-ancestors 'none'`, relaxed only for public form pages so they can
   be embedded.
3. **Health checks** (`/-/livez`, `/-/readyz`).
4. **`/api/auth/*`** goes to Better Auth. The app first replaces a
   client-supplied client-address header with the address it trusts
   (`http/client-ip.ts`, `TRUST_PROXY`).
5. **`/oauth/hub/*`** handles authorization, token exchange and revocation
   for [Hub connections](hub.md). **`/api/v1/hub/*`** checks the delegated
   token, requested scope and current access of the approving user.
   This router runs before the usual session and API key middleware.
6. **`/api/v1/*`**, the rest of the REST API, through this middleware:
   - `sameOrigin`: requests with a cookie that change data must come from
     `APP_URL` or `PUBLIC_URL` (cross-site request protection); bearer-token
     requests are exempt because they carry no ambient credentials;
   - `authenticate`: resolves the **principal** (see below);
   - `apiKeyRateLimit` (API keys only);
   - `requestSize`: at most 12 MB, or 64 KB for anonymous requests, so that
     strangers can't fill the memory;
   - `idempotency` (API keys only);
   - the module routers listed in `src/modules/index.ts`.
7. **`/mcp`**, the MCP endpoint.
8. **`/public/*`**, the public site.
9. Everything else: the built web app (`index.html` for app routes, hashed
   assets under `/assets/`, sent in the compressed form the build wrote).

A route is thin: it validates input with a shared schema, builds the
service context with `ctx(c)` (which answers 401 without a principal), calls
a service and returns JSON. Errors are thrown as `AppError` and become the
uniform error body `{ error: { code, message, fields } }`.

## Authentication and principals

Every API request runs as a **principal**:

| Principal | Comes from                            | Notes                                                                                                                                                        |
| --------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `user`    | the Better Auth session cookie        | Loaded with role and active team memberships. Deactivated people and revoked sessions are refused at once (the session row is checked, not only the cookie). |
| `api_key` | `Authorization: Bearer crm_…`         | Has a role and scopes, belongs to no team. Only a hash of the key is stored.                                                                                 |
| `system`  | background work (`systemPrincipal()`) | Full access; used by jobs that act for the organization, never for a request.                                                                                |

Better Auth manages sessions and legacy credentials. The OIDC plugin uses
`openid-client` to verify the authorization code exchange and signed ID
token. The [staff policy](staff-identity.md) binds an issuer and subject to
a reviewed CRM ID. Directory snapshots expire and never overwrite local
assignments. Sessions and personal Hub grants recheck access on each use.

Services receive a `ServiceContext` (`core/context.ts`): the database, the
principal and request metadata for the audit log. Helpers check the role
(`requireRole`), an API key's scope (`requireScope`), and that the caller
is a signed-in person (`requireUser`, `requireAdmin`, `requireSuperadmin`) for account and
administration endpoints that API keys must never use.

The **operator command** (`cli.ts`, `src/cli/`) calls the services of the
settings pages as an `OperatorPrincipal`: an object only the command can
create (a symbol, so no request can carry one) and only services with
`requireAdminOrOperator` or `requireSuperadminOrOperator` accept. It is no `Principal`: record services never
see it.

## The access rule

One rule (`access/rule.ts`) decides what a principal may do with a record.
The level is the highest of:

- **manage** for administrators and the system;
- **manage** for the record's owner;
- **write** for members of the record's team, **manage** for team leads
  and for people with the manager role in that team;
- the level of any **grant** (`object_grants`) to the person, one of their
  teams, the API key, or the whole organization.

The role caps the result: viewers only ever read. API keys belong to no team,
so they see only what is shared with them or with everyone.

The rule exists twice, side by side: `levelFor` judges a loaded record in
memory, and `accessWhere` expresses the same condition in SQL for lists.
`rule.test.ts` runs one matrix of cases through both, so they cannot drift.
Services use the wrappers in `access/records.ts`:

- `visibleWhere(ctx, type, level)` in every query that lists records;
- `requireAccess(ctx, type, id, level)` before reading or writing one
  record. An invisible record answers **404**, never 403, so nobody learns
  that it exists.

Contacts inside other records (deal contacts,
form submissions) carry a contact's name and email, so an API
key sees them only with `contacts:read`, whatever scope the other record
needs. `access/contacts.ts` holds that rule: `seesContacts(principal)` and
`readableContact(principal)` (SQL on `contacts`); `readableBy` in
`records/sql.ts` applies it to contact relations. Requests that name a
contact call `requireScope(ctx, "contacts:read")`.

Field permissions (`access/fields.ts`) add a second check: some fields can
be restricted to roles or teams, and `assertFieldsWritable` refuses changes
to them.

## Records platform

Contacts, organizations and deals share one platform in
`apps/server/src/records/` (user-facing behavior: [Records](records.md)):

- A **record type definition** (`records/types/<type>.ts`) declares the
  table, the API scopes, the default sort and every field: its key, label,
  kind and how SQL reads it. Custom fields are added from the database at
  run time.
- From that definition the platform builds the **field catalog**
  (`GET /metadata/{type}/fields`), the **list engine** (`listRecords`: access,
  search, filters, sort, columns, pages and row access in one query), the
  **filter compiler** (rules validated against field kinds, then compiled to
  SQL), **CSV export**, and the conditions of **dynamic segments**.
- The **record lifecycle** (`records/lifecycle.ts`) changes, deletes and
  restores records and runs bulk actions, for every type. Every change to a
  record, also of its links, goes through `changeRecord`, which writes
  version, attribution, search text, audit entry, owner notification and
  webhook together. A record module passes
  its type's writer, whose hooks add what only that type does.
- Global search, sharing, saved views, tags, custom field administration,
  history and the timeline work for every registered type.

Core records carry `deleted_at` (soft delete), `version` (optimistic
locking: an edit sends the version it started from, a mismatch is a 409),
attribution columns (who created and last changed it: a person, an API key,
an import, a public form, …) and `search_text`, a folded copy of the
searchable fields. Folding (`crm_fold()`, from the `unaccent` extension)
lowercases, removes accents and folds German umlaut spellings, so "Müller",
"Mueller" and "muller" match; trigram indexes (`pg_trgm`) keep the search
fast.

## Writes and jobs in PostgreSQL

A change runs in **one database transaction** that writes:

- the record itself;
- the audit entry (`audit`);
- timeline entries (`addActivity`);
- webhook deliveries (`emitEvent`: one delivery row and one job per
  matching webhook);
- queued emails (`queueMessage`: an outbound message row and its job);
- other background jobs (`enqueue`).

Background jobs are rows in Graphile Worker's tables in the **same
database**, added with the same transaction. A job therefore exists if and
only if the change committed: a rolled-back change sends no email and no
webhook, and a committed change cannot lose its follow-up work in a crash.
This is why there is **no outbox table, no polling relay and no recovery
logic** around jobs. A separate queue would need all of that to keep the
database and the queue consistent.

The worker (`jobs/worker.ts`) runs the tasks registered in `jobs/tasks.ts`:

- Each task validates its payload with a schema; an invalid payload is
  logged and dropped.
- **Handlers are idempotent.** A job can run again after a crash or a retry;
  throwing retries it with exponential backoff until its attempts run out.
- **Named queues** keep order where it matters: the deliveries of one
  webhook, the IMAP poll of one account, the messages of one email account.
- **Job keys** replace a waiting job instead of adding a second one (a
  redelivery replaces a pending retry).
- **Recurring tasks** (cron expressions in UTC) check optional follow-up reminders every ten minutes, start mailings when they are due, poll IMAP every minute, refresh segment counts,
  and clean up old rows (rate limits, idempotency records, webhook
  deliveries, inbound mail, notifications, audit entries when retention is
  set).

The **status page** (`modules/status`) reads the same tables to show waiting
and failed jobs, schedules and recent errors.

## Email pipeline

**Sending.** `queueMessage` stores the message (with its Message-ID, so
retries keep it) and enqueues `email.send-outbound`. The job picks the
sender (the chosen account, a team default, the organization default, or the
system email, `email/system-email.ts`) and hands the message to the SMTP
server. Sent messages can be stored in the email log and on contacts'
timelines.

**The handoff** (`handOff` in `email/handoff.ts`) is the one way single
messages and mailings reach the SMTP server, so nobody gets a message twice:

1. It takes a slot of the account's per-minute send limit
   (`email/throttle.ts`, counted in PostgreSQL so all workers share it).
   Without a slot, or when the system email can't be decrypted (another
   `ENCRYPTION_KEY`), the job is rescheduled, not failed.
2. The caller claims its record (`pending` to `sending`) and commits that.
3. It sends the message and says what became of it: sent; refused for good
   (`5xx`), which fails at once; failed for now, which is tried again; or
   unknown, when the server got the message but did not confirm it (no answer,
   or the connection closed, after the body). An unknown message is never sent
   again, as it may have arrived.

A record still `sending` after 30 minutes belongs to a worker that crashed. A
sweep every five minutes makes it unknown too. For a mailing it also frees the
job (`releaseInterruptedJobs` in `jobs/queue.ts`), as Graphile Worker keeps the
locks of a dead worker on its job and queue for 4 hours.

**Mailings** freeze their recipients when they start: the audience's
contacts the sender can read, one message per address, minus the
suppression list. Delivery jobs of up to 50 recipients run on one queue per
sending account. A recipient whose message is unknown shows as "unclear". Every
attempt for a recipient has the same Message-ID.

**Receiving.** Mail reaches the CRM by IMAP polling (one queue per account,
UID-based so nothing is lost) or by the inbound webhook. Each raw message is
stored and processed by `email.process-inbound`: parse, de-duplicate by
Message-ID, require sender authentication (a valid DKIM signature of the
From domain, or a trusted `Authentication-Results` header), decide whose
mail it is, match or create contacts, thread it, and record it with
sanitized HTML. The outcome stays on the inbound row for troubleshooting.

**Suppression and unsubscribe.** The suppression list is keyed by a keyed
hash of the address, so an opt-out outlives the contact. Every mailing
message carries a signed unsubscribe link and one-click unsubscribe headers.
Delivery events (bounces, complaints) arrive through the email-events
webhook.

Details for users and integrators: [Email](email.md).

## Public site

`/public/*` holds forms, and the pages behind
links in emails (unsubscribe,
tracking). These pages are rendered on the server with hono/jsx inside
`PublicLayout` and work without JavaScript: plain form posts and
redirects. They set no cookies, load nothing from other servers and are
available in English and German.

Every intake goes through `publicIntakeGuard`: a rate limit by client
address (counters in PostgreSQL, keyed by a hash of the address), a hidden
honeypot field, and for forms an optional proof-of-work security check that
runs in the browser and is verified on the server, so no third-party
service is involved. Answers never reveal whether an email address or a
private record exists; anything specific goes to the address by email.

Building blocks and rules: [Public pages](public-pages.md#for-developers).

## API, OpenAPI and MCP

There is **one API for everyone**: the web app, integrations and AI agents
use the same endpoints under `/api/v1`. Only inherently interactive steps
(sign-in, legacy setup) exist for the web app alone.

- Routes are declared with Hono's OpenAPI integration and the shared
  schemas, so `GET /api/v1/openapi.json` (OpenAPI 3.1) always matches the
  running code.
- API keys get a per-key rate limit and `Idempotency-Key` support for safe
  retries of writes. Webhooks push changes out, signed with HMAC-SHA256.
- The **MCP server** (`/mcp`, stateless Streamable HTTP) offers a few tools
  (search, describe a record type, list, get, create, update, timeline,
  notes and pipelines). Each tool calls the REST API **in-process**
  with the caller's API key (`mcp/client.ts`), so authentication, scopes,
  access, validation, rate limits, idempotency, audit and webhooks apply
  exactly as for a direct API call. There is no second permission model.

Integration guides: [REST API](api.md), [Webhooks](webhooks.md),
[MCP](mcp.md).

## Web app

The staff app is a React single-page app (`apps/web`). Each module under
`src/modules/<name>/` exports its routes, pages, components, API calls and
its English and German messages. Data is fetched from the REST API with
typed queries; mutations invalidate the affected queries. Components, the
theme, the update button and the app frame (sidebar, header with
breadcrumbs, search, shortcuts, sign-in layout) come from `@meldgrove/ui`
(shared by the Meldgrove apps); the CRM passes its navigation
(`src/app/navigation.ts`) and its search. Shared record components (list page, filter builder, column
settings, inline editing, sharing dialog, record preview) live in
`src/components/records/`.

The web app hides what a person's role does not allow, but it never decides
access: the server does.

## Testing strategy

| Level       | Where                                 | Runs with                       | Covers                                                                                                          |
| ----------- | ------------------------------------- | ------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Unit        | `*.test.ts(x)` next to the code       | `npm test` (Vitest)             | Pure logic: the access rule matrix, filters, formatting, merge fields, sanitizing; web components with logic.   |
| Integration | `apps/server/src/**/*.int.test.ts(x)` | `npm run test:integration`      | Services and HTTP routes against a real PostgreSQL, jobs drained in-process, mail sent to a local mail catcher. |
| End-to-end  | `e2e/`                                | `npm run test:e2e` (Playwright) | User journeys in a browser against a built application.                                                         |

Integration tests build their database from the TypeScript schema, so they
run before a migration exists; CI separately checks that the committed
migrations match the schema. Access rules, filters and search are SQL, so
they are tested against PostgreSQL rather than against mocks.
