# AGENTS.md

Meldgrove CRM is a self-hosted CRM for nonprofits and small teams: contacts, organizations,
deals, meeting activities, forms, segments, mailings,
email logging, custom fields, sharing, a REST API, webhooks and an MCP server.
User documentation is in `docs/`; contributor setup is in `CONTRIBUTING.md`.

## Stack

npm workspaces, Node.js 26, strict TypeScript.

- `apps/server`: Hono with `@hono/zod-openapi` (REST API under `/api/v1`, OpenAPI
  at `/api/v1/openapi.json`), Better Auth (`/api/auth`), Drizzle ORM on
  PostgreSQL (16+), Graphile Worker (jobs in PostgreSQL), Nodemailer/ImapFlow,
  hono/jsx for the public pages, pino logs, Vitest.
- `apps/web`: Vite + React 19 single-page app, TanStack Router (code-based
  routes) and TanStack Query, Tailwind CSS 4 with `@meldgrove/ui` (the shared
  Meldgrove theme, shadcn/ui components and update button), TanStack Table,
  dnd-kit, Tiptap, Vitest + Testing Library.
- `packages/shared` (`@crm/shared/*`): zod schemas and pure functions shared by
  both apps: API contracts, roles, custom fields, filters, formatting.

PostgreSQL is the only stateful dependency. One Docker image runs
the web server, the worker, or both (`APP_ROLE`).

## Layout

```
apps/server/src/
  main.ts            entry; APP_ROLE = all | web | worker | migrate
  cli.ts, cli/       the operator command: `cli settings …`, `cli tokens …`
  config.ts          every environment variable (zod); read only via config()
  db/schema/*.ts     Drizzle schema, one file per domain; db/client.ts
  auth/              Better Auth setup, principals, API keys
  access/            the access rule (rule.ts), record access, field permissions
  core/              audit, activities, webhook events, notifications, settings, search text, crypto
  jobs/              enqueue(), task registry (tasks.ts), worker
  http/              app factory, middleware, OpenAPI helpers, errors, rate limits
  modules/<name>/    routes.ts (thin) · service.ts (logic) · tasks.ts · public.tsx · tests
  public/            layout and assets of the public site (/public/*)
  email/             SMTP transport, system email, transactional outbox, system mail
  mcp/               MCP endpoint (/mcp)
apps/web/src/
  routes/            root, signed-in app route, sign-in pages
  modules/<name>/    routes.tsx · pages · components · api.ts · messages.ts
  components/        layout, shared record components
  i18n/  lib/  hooks/
packages/shared/src/ roles, entities, custom-fields, filters, format, api/<module>.ts
```

## Server rules

- **Routes are thin.** A route validates input with a shared zod schema
  (`createRoute` + `c.req.valid`), builds the context with `ctx(c)` (throws 401
  for anonymous requests), calls a service, and returns `c.json(result, 200)`.
  Put logic in `service.ts`. Mount new routers in `src/modules/index.ts`.
- **In-app updates** (`modules/updates/`): the answers come from
  `@meldgrove/ui/updates/server`; the CRM adds the admin check and the audit
  entries. The server bundles it (scripts/build.mjs): keep `@meldgrove/ui` a
  root devDependency, never one of `apps/server`, or the image installs React.
- **One API for everyone.** The web app, integrations and AI agents use the
  same REST endpoints. Never add endpoints only the web app can use unless
  they are inherently interactive (sign-in, setup).
- **Access.** Every query that returns records for a principal uses
  `visibleWhere(ctx, type, level)` (or `accessWhere`); single-record reads and
  writes call `requireAccess(ctx, type, id, level)`, which answers 404 for
  invisible records. Viewers are read-only. API keys need the matching scope
  (`requireScope`); administration endpoints use `requireAdmin`/`requireUser`
  (never API keys). To count readable records use `visibleCount`; add
  `fewVisible` ids to queries that walk a large index in order, for people
  who can read next to nothing. Field-level restrictions:
  `assertFieldsWritable`. A shareable item an API key creates gets
  `grantCreatorAccess` (keys own nothing, so the key keeps manage access
  through a grant).
  Contacts shown inside other records (deal contacts,
  participants, submissions) use `readableContact`/`seesContacts`
  (`access/contacts.ts`; `readableBy` applies it), so API keys see them only
  with `contacts:read`; requests that name a contact also call
  `requireScope(ctx, "contacts:read")`.
- **Writes** run in one transaction (`ctx.db.transaction(async (tx) => …)`)
  that also writes the audit entry (`audit`), timeline entries
  (`addActivity`), webhook events (`emitEvent`), queued emails
  (`queueMessage`) and jobs (`enqueue`). Jobs and webhook deliveries are rows
  in the same database, so they exist exactly when the transaction commits.
  Inside it, read through `tx` as well, never through `ctx.db`: that takes a
  second connection, and under load the app stands still
  (`db/pool.int.test.ts`).
- Core records (contacts, organizations, deals) have
  `deleted_at` (soft delete: always filter it), `version` (edits send the
  version they started from; a mismatch is a 409), attribution columns
  (`createdByColumns`/`updatedByColumns` from `actorOf(ctx.principal)`), and
  `search_text`. Change an existing one only with `changeRecord`
  (`records/lifecycle.ts`), also when only its links change: it writes the
  version, attribution, search text, audit entry, owner notification and
  webhook event together.
- **Errors:** throw `AppError` helpers from `http/errors.ts` (`notFound`,
  `forbidden`, `conflict`, `validationError`, `fieldError`). Messages are shown
  to users: short, plain, no internals.
- **Jobs:** define tasks with `defineTask` in the module's `tasks.ts` and list
  them in `jobs/tasks.ts`. Handlers must be idempotent; throwing retries.
- **Settings** of the organization: `getSettings(db)` (catalog in
  `core/settings.ts`). Environment: `config()` only, for what the CRM needs
  before it can read its database; document new variables in
  `docs/configuration.md`. Credentials of outside services live in the
  database, encrypted.
  Name a new encrypted column in `cli/rotate-secrets.ts`. Keep
  `core/envelope.ts`, `core/rotate-secrets.ts` and
  `core/envelope-vectors.json` the same as in the other Meldgrove apps.
- **Operator command** (`src/cli/`): everything an administrator sets on a
  settings page can also be set with `cli settings` or `cli tokens`, with the
  same services. Such a service takes an `AdminContext` and calls
  `requireAdminOrOperator`; only `src/cli` creates an operator. A new settings
  page gets a `Setting` there and a row in
  `docs/deployment.md#settings-from-the-command-line`.
- **Public pages** (`/public/...`) are server-rendered with hono/jsx inside
  `PublicLayout`, work without JavaScript (plain form posts and redirects),
  are translated (en, de), rate-limited, and never reveal whether an email
  address or a private record exists. Build them from `src/public/`:
  `negotiateLocale`/`publicT` (i18n.ts), `loadBrand`, `PublicFields` +
  `parsePublicFields` (fields.tsx), `CaptchaField` + `verifySolution`, and
  `publicIntakeGuard` (rate limit + honeypot) — see docs/public-pages.md.
- **Notifications:** `notify(tx, { userId, type, title, body?, entity? })`
  from `core/notify.ts` inside your transaction (skips
  inactive people and duplicates within a minute). Record services call
  `notifyOwnerChange(tx, ctx, change)` from the same file whenever they set
  `owner_id` (create, update, bulk `set_owner`), with `change` =
  `{ entityType, entityId, title, previousOwnerId, newOwnerId }`; it notifies
  only a new owner other than the person acting.
- Logging: `logger` from `logger.ts`, with ids, never personal data or
  secrets. No `console.*`, no `any`.

## Web rules

- Each module exports its routes from `modules/<name>/routes.tsx`
  (`getParentRoute: () => appRoute`); `modules/index.ts` collects them. Use
  the route object's hooks (`route.useParams()`, `route.useSearch()`); search
  params are validated with zod (`validateSearch`).
- `routes.tsx` stays light: it loads its pages with `lazyPage`/`withPage`
  (`lib/lazy-page.ts`) and never imports one directly, or every visitor
  downloads it with the first page. Large libraries (charts, editor) load with
  the component that needs them, through `lazyPart` (`components/lazy-part.tsx`).
- Data: TanStack Query with the `api` client (`lib/api.ts`) and types from
  `@crm/shared/api/*`. Query keys start with the module name
  (`["contacts", "list", params]`). Invalidate after mutations; show success
  and errors with `toast` from `sonner`.
- UI: components from `@meldgrove/ui` for every control
  (`@meldgrove/ui/<name>`, `cn` from `@meldgrove/ui/utils`; the app keeps no
  copies, and a missing component or a fix goes into that package);
  `Page`/`PageHeader`, `LoadingState`/`ErrorState`/`EmptyState`
  (`@meldgrove/ui/states`). Forms label every input, show
  field errors from `ApiError.fields`, and keep input after a failed submit.
  An editor of something saved keeps its values in `useDraft`
  (`components/draft.tsx`; `useRecordDraft` for the record forms): typed text
  stays when the data is read again, and `DraftConflict` offers the newer
  version. In a dialog, put it into `DraftDialog`, which asks before closing
  over typed text. Other forms that hold written text report it with
  `useUnsavedChanges` (`lib/unsaved.ts`). Navigate with `ignoreBlocker: true`
  after saving.
  Everything works with the keyboard and at 360px width.
- Text: every string goes through `useT(messages)` with an English and a
  German catalog in the module's `messages.ts` (shared words in
  `i18n/common.ts`). Dates and numbers: `useFormatter()` (the person's
  preferences).
- Roles only hide affordances (`useHasRole`); the server enforces access.

## Database

Change the schema in `apps/server/src/db/schema/`, then run
`npm run db:generate` and commit the migration. Integration tests build their
database from the TypeScript schema directly, so they work before a
migration exists. An index for "newest first" lists uses `newestFirst(column)`
(`db/schema/columns.ts`): plain `.desc()` sorts nulls differently from the
queries, and PostgreSQL then ignores the index. `src/db/sql/bootstrap.sql`
holds extensions and the `crm_fold()` search function.

## Tests

- Unit tests sit next to the code (`*.test.ts`); integration tests too
  (`*.int.test.ts`, server only). Integration tests call `resetDatabase()` in
  `beforeEach` and use the helpers in `src/test/helpers.ts` (`createUser`,
  `createApiKey`, `contextFor`, `request`, `signIn`, `pendingJobs`,
  `drainJobs`).
- `TEST_DATABASE_URL` selects the test database (default `crm_test` on the
  development PostgreSQL); the setup drops and recreates it.
- Web components with logic get Testing Library tests (`*.test.tsx`).

## Commands

```sh
docker compose -f compose.dev.yaml up -d   # PostgreSQL 18 (port 55433) and Mailpit (http://localhost:8025)
cp .env.example .env.local
npm ci
npm run db:migrate
echo '{"smtpUrl": "smtp://localhost:1025"}' | npm run cli -- settings apply system-email
npm run dev                                # web app http://localhost:5173, server :3000 (web + worker)

npm run lint && npm run typecheck && npm test
npm run test:integration                   # needs the PostgreSQL from compose.dev.yaml
npm run build
```

Maintainers release by hand with `.github/workflows/release.yml` (Actions →
Release → Run workflow): it tags the next version, taken from the latest
`vX.Y.Z` tag, and publishes the image `ghcr.io/meldgrove/crm` for amd64 and
arm64 and a GitHub release (`CONTRIBUTING.md`, Releases). No file holds the
version: the root `package.json` stays at `0.0.0`. Release notes come from pull
request titles; label a pull request `breaking` when the people who run the
CRM must act on upgrade.

## Content

UI text is English (US) with German translations; short and plain. Never
commit secrets, real personal data or data from a real organization, also
not in tests and fixtures: use `example.org` addresses.

## Records

Contacts, organizations and deals share one platform in
`apps/server/src/records/` (behavior for users and integrators:
docs/records.md):

- `definition.ts`: `RecordTypeDefinition` — table, noun, API scopes,
  default sort, custom field support and the core fields. Each field has a
  key (camelCase; custom fields are `custom.<key>`), a label, a `kind`
  (FieldKind) and how SQL reads it: `sql` (typed by kind: text, numeric,
  date, timestamptz, boolean, text[]), a uuid column for `user`/`team`,
  attribution columns for `actor`, or a `RelationSpec` for `relation`
  (related rows under alias `r`; only readable ones are shown or matched).
  `input`/`editable` mark fields of the write API (field permissions apply).
- `registry.ts` lists the registered types; `fields.ts` adds custom fields;
  `catalog.ts` builds `GET /metadata/{type}/fields`.
- `listing.ts`: `listRecords(ctx, type, query)` (access, search, filter,
  sort, pages, columns, row access in one query plus a count),
  `prepareList`/`selectRows` (reuse for other projections) and
  `filterCondition(ctx, type, state)` — the SQL condition of a FilterState
  on the type's (unaliased) table, for dynamic segments. Add a condition to a
  prepared list with `narrowList`.
- `filters.ts`: the filter compiler (`checkRule` validates a rule against a
  field kind; `compileFilter`); `export.ts`: `exportRecords` (CSV);
  `custom-values.ts`: `applyCustomValues` (validates and merges submitted
  custom values); `tags.ts`: `ensureTags`; `locks.ts`: definition locks;
  `source-ids.ts`: `moveSourceIds`, import IDs follow a merge.
- `lifecycle.ts`: `changeRecord`, the one way to change a record (see Server
  rules), and delete, restore and bulk actions of every type
  (`deleteRecord`, `restoreRecord`, `bulkRecords`, and `markDeleted` for a
  delete without a webhook), each in one transaction with access check,
  version, attribution, audit, owner notification and webhook. A module
  passes its type's `RecordWriter`: table, `lock` (load and lock one row),
  `representation` (webhook payload), `title`, and hooks for steps only that
  type has (`afterDelete`, `beforeRestore`, `afterRestore`). Also the shared
  checks `requireRecordWriter` (write scope, no viewers), `levelOnRecord`
  (access level on a row, deleted ones too) and `assertOwnerAndTeam`.

Adding a record type (e.g. organizations):

1. Write `records/types/<type>.ts` exporting its `RecordTypeDefinition`
   (spread `ownershipFields(table)` and `lifecycleFields(table)`; exactly one
   `primary` field; `sortSql` for a custom sort) and add it to `TYPES` in
   `records/registry.ts`. `records/catalog.test.ts` checks every registered
   type.
2. Routes: `GET /<path>` → `listRecords(ctx(c), type, c.req.valid("query"))`
   with `recordListQuerySchema`/`recordListSchema`; `POST /<path>/export` →
   `exportRecords` (see `modules/contacts/routes.ts`).
3. Delete, restore and bulk: define the type's `RecordWriter` in its service
   and call `records/lifecycle.ts` (see `modules/deals/service.ts` for
   hooks); `records/lifecycle.int.test.ts` runs every registered type.
   Create and update in the service, inside the transaction:
   `lockDefinitionsShared(tx, type)`, `loadCustomDefinitions` +
   `applyCustomValues` (create: all required fields; update: only submitted
   ones), `ensureTags` for tags, `assertFieldsWritable` with the catalog keys
   of the changed fields (`custom.<key>` for custom ones). Then update calls
   `changeRecord`; create calls `refreshSearchText`, `audit`, `emitEvent` and
   `notifyOwnerChange`. Owner and team changes need manage access. Other paths that create or change a
   record (copy, merge) run the same checks. `modules/contacts/service.ts` is the
   reference.
4. Global search (`modules/search/service.ts`), sharing, saved views, tags and
   custom field administration already cover all record types.
