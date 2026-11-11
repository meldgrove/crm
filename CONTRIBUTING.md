# Contributing

Thank you for helping. This page explains how to set up a development
environment, which checks a change has to pass, and what a pull request
needs. The code conventions (where things go, which helpers to use) are in
[AGENTS.md](AGENTS.md); read it before your first change. How the parts fit
together is in [docs/architecture.md](docs/architecture.md).

For larger changes, open an issue first and describe what you want to do,
so we can agree on the approach before you invest the time.

## Development setup

You need:

- **Node.js 26** (`engines` in `package.json`);
- **Docker** with Docker Compose, for PostgreSQL and a local mail catcher.

Then, in the repository:

```sh
docker compose -f compose.dev.yaml up -d   # PostgreSQL 18 and a mail catcher
cp .env.example .env.local
npm ci
npm run db:migrate
npm run dev
```

| Service        | Address                                              |
| -------------- | ---------------------------------------------------- |
| Web app (Vite) | http://localhost:5173                                |
| Server         | http://localhost:3000 (web server and worker)        |
| PostgreSQL     | `localhost:55433`, user, password and database `crm` |
| Mail catcher   | http://localhost:8025 (SMTP on port 1025)            |

Open http://localhost:5173 and create the first administrator. The Vite dev
server forwards `/api`, `/public`, `/mcp` and `/-` to the server, so the app,
the public pages and the API share one address (`APP_URL` in `.env.local`).
Every email the CRM sends ends up in the mail catcher.

Other commands:

- `npm run dev:server` or `npm run dev:web` start one side only.
- `npm run worker` starts a separate background worker.
- `docker compose -f compose.dev.yaml down -v` removes the development
  database; run `npm run db:migrate` again afterwards.

The server restarts when you change its files; the web app reloads in the
browser.

## Project layout

```
apps/server/      Hono server: REST API, auth, jobs, email, public pages, MCP
  src/modules/    one folder per feature: routes.ts, service.ts, tasks.ts, tests
  src/db/schema/  Drizzle schema; migrations in apps/server/drizzle/
apps/web/         React web app (Vite, shadcn/ui, Tailwind CSS)
  src/modules/    one folder per feature: routes, pages, components, messages
packages/shared/  schemas, roles, filters and formatting shared by both apps
e2e/              end-to-end tests (Playwright)
docs/             documentation for users, administrators and operators
```

[AGENTS.md](AGENTS.md) describes the layout in detail, with the rules for
routes, services, access checks, transactions, jobs, public pages and the
web app.

## Checks

Run these before you open a pull request:

```sh
npm run lint              # code quality rules, no warnings allowed
npm run format:check      # formatting; npm run format fixes it
npm run typecheck         # TypeScript in every package
npm test                  # unit tests (server, web app, shared)
npm run test:integration  # server integration tests; needs compose.dev.yaml running
npm run build             # production build of the web app and the server
```

- **Integration tests** use the database `crm_test` on the development
  PostgreSQL (or `TEST_DATABASE_URL`). They drop and recreate it, and they
  read sent mail from the mail catcher, so keep `compose.dev.yaml` running.
- **End-to-end tests** run in a browser against a built application with
  its own database. [e2e/README.md](e2e/README.md) explains how to start
  them.
- The CI workflow runs the checks on every pull
  request, together with a check that migrations match the schema, a
  dependency audit, the integration tests and a Docker image build. A pull
  request needs green checks before it can be merged.

## Database changes

1. Change the schema in `apps/server/src/db/schema/` (one file per domain).
2. Generate the migration:

   ```sh
   npm run db:generate
   ```

3. Read the generated SQL in `apps/server/drizzle/`, apply it with
   `npm run db:migrate`, and commit it with the schema change.

Notes:

- Integration tests build their database from the TypeScript schema, so they
  pass before the migration exists. CI fails when the schema has changes
  without a migration.
- Don't edit a migration that is already on the main branch; add a new one.
- Migrations run while the previous version may still be serving requests
  for a moment. Prefer additive changes (new columns and tables), and split
  removals into a later release.
- A migration that drops or rewrites data needs a clear note in the pull
  request.
- Extensions and the search function live in
  `apps/server/src/db/sql/bootstrap.sql`.

## Translations

Every text people see exists in **English (US) and German**:

- In the web app, each module keeps its texts in `messages.ts` with an `en`
  and a `de` catalog, used through `useT(messages)`. TypeScript reports a
  German catalog that misses a key. Words used across modules are in
  `apps/web/src/i18n/common.ts`.
- Public pages use the catalogs in `apps/server/src/public/i18n.ts` and the
  module's public texts.
- Write short, plain sentences. Error messages say what to do, without
  internal details. Format dates and numbers with the formatter helpers, never
  by hand.

If you don't write German, add your best attempt and say so in the pull
request; a reviewer will check it.

## Tests

- New behavior comes with tests; a bug fix comes with a test that fails
  without the fix.
- Server logic that touches the database gets an integration test
  (`*.int.test.ts`) that calls the route or the service. Test access too: a
  person or API key without access gets 404 or 403, a viewer can't change
  anything.
- Pure functions get unit tests next to the code (`*.test.ts`).
- Web components with logic get component tests (`*.test.tsx`).
- User journeys that cross several screens belong in `e2e/`.

## Documentation

- Change the documentation in `docs/` together with the behavior it
  describes.
- A new environment variable goes into `apps/server/src/config.ts` and
  [docs/configuration.md](docs/configuration.md).
- A new endpoint is documented by its OpenAPI description (summary, request
  and response schemas); add it to the guide of its area when people need
  to know about it.

## Pull requests

- Keep each pull request to one topic. Smaller pull requests get reviewed
  faster.
- Describe what changes and why, how you tested it, and anything a reviewer
  should look at closely (migrations, access rules, security).
- For changes to the interface, describe what changes on screen and check
  it with the keyboard and at a narrow width (360 pixels).
- Make sure all checks pass.

## Data, secrets and privacy

- **Never commit real personal data**, or data from a real organization, not
  even in tests, fixtures, screenshots or issue reports. Use addresses at
  `example.org` and invented names.
- Never commit secrets. `.env.local` and `.env` are ignored; keep it that
  way.
- Don't log personal data or secrets; log ids.

Security problems are reported privately; see [SECURITY.md](SECURITY.md).
