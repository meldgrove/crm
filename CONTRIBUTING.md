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
echo '{"smtpUrl": "smtp://localhost:1025"}' | npm run cli -- settings apply system-email
npm run dev
```

| Service        | Address                                              |
| -------------- | ---------------------------------------------------- |
| Web app (Vite) | http://localhost:5173                                |
| Server         | http://localhost:3000 (web server and worker)        |
| PostgreSQL     | `localhost:55433`, user, password and database `crm` |
| Mail catcher   | http://localhost:8025 (SMTP on port 1025)            |

[Map the first administrator](docs/staff-identity.md) and open http://localhost:5173. The Vite dev
server forwards `/api`, `/public`, `/mcp` and `/-` to the server, so the app,
the public pages and the API share one address (`APP_URL` in `.env.local`).
Every email the CRM sends ends up in the mail catcher.

Other commands:

- `npm run dev:server` or `npm run dev:web` start one side only.
- `npm run worker` starts a separate background worker.
- `npm run cli -- help` runs the operator command against the development
  database.
- `docker compose -f compose.dev.yaml down -v` removes the development
  database; run `npm run db:migrate` again afterwards.

The server restarts when you change its files; the web app reloads in the
browser.

## Project layout

```
apps/server/      Hono server: REST API, auth, jobs, email, public pages, MCP
  src/modules/    one folder per feature: routes.ts, service.ts, tasks.ts, tests
  src/db/schema/  Drizzle schema; migrations in apps/server/drizzle/
apps/web/         React web app (Vite, @meldgrove/ui, Tailwind CSS)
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
  dependency audit, the integration tests and a Docker image build. It also
  starts the new image with the compose files of the newest release (branch
  `stable`), as a server does after an automatic update. A pull request needs
  green checks before it can be merged.

## Performance checks

Run `npm run benchmark -- 50000 --check` with the development PostgreSQL
running. The command creates a separate, randomly named database on the
server selected by `TEST_DATABASE_URL`, runs the shipped migrations and drops
that database on exit. The role needs permission to create databases. Choose
1,000 to 100,000 synthetic contacts. Each gets one note and there is about
one deal per ten contacts.

The benchmark sends requests through the API as one signed-in member. It
checks the results and reports the median and 95th percentile of 20 requests
after a warm-up. Duplicate review runs once. At 50,000 contacts the local
targets are 250 ms at the 95th percentile for lists, searches, the dashboard
and the deal board, and 10 seconds for duplicate review. `--check` exits with
an error if a target is exceeded. Omit it to explore other sizes. Compare
runs on the same machine with no other tests running. Network time, browser
rendering and concurrent users are outside these measurements.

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

## Releases

After CI passes on main, the development image workflow publishes a
commit-specific `X.Y.Z-main.N` image. It never advances a release tag,
changes an update subscription or deploys a server. Administrators may
confirm one exact build through a compatible updater. Release candidates
use `-rc.N`. Keep the registry credentials private.

A release bundles everything merged to `main` since the previous one.
Maintainers start it by hand; nothing is released on merge. A release is a
`vX.Y.Z` tag on a `main` commit that passed CI. No file holds the version
(the root `package.json` stays at `0.0.0`), and releasing pushes nothing to
`main`.

**Version numbers** say whether a release installs without anyone acting.
While the version is below 1.0.0:

- **Patch** (the default): everything that the people who run the CRM need
  not act on. Fixes, dependency and base image updates, and also new
  features, settings, endpoints, and database migrations that run on their
  own.
- **Minor:** only when they must act on upgrade, for example a new required
  setting, a changed requirement (PostgreSQL, Node.js for setups without
  Docker), or a manual step. Label the pull request `breaking`; the release
  notes say what to do.
- **Major:** 1.0.0 is the maintainers' deliberate decision.

From 1.0.0, a release that needs action is a major version, new features are
minor versions, and fixes are patches.

A release that needs action therefore starts a new series, and a series tag
such as `0.1` (from 1.0.0 the major version, `1`) receives every release that
needs none: servers that follow it stay current. The workflow refuses a
smaller version when a pull request merged since the last release is labelled
`breaking`.

**Release notes** come from the titles of the merged pull requests, so write
titles as release-note lines. Label a pull request `breaking` when the
people who run the CRM must act on upgrade, and describe the steps in it:
the notes list it first, under "Upgrade steps needed". Dependency updates
(label `dependencies`) come last (`.github/release.yml`).

### Cut a release

1. Wait for CI to pass on the latest `main` commit.
2. Open **Actions → Release → Run workflow**, choose patch, minor or major,
   and tick **Dry run**. It builds and starts the image on amd64 and arm64
   and shows the version, image tags, and notes, without publishing.
3. Run it again without **Dry run**.
4. When the release needs action, edit its notes on GitHub and put the
   steps at the top.

Servers that let the updater follow a series or `latest` install a release
once its cooldown is over, three days unless the server sets another
(docs/deployment.md, Automatic updates). Before releasing changes that
need action, make sure their steps are ready for the notes.

The `Release` workflow (`.github/workflows/release.yml`) calls the workflow
that every Meldgrove project shares
([meldgrove/.github](https://github.com/meldgrove/.github#release-workflow)).
It stops without changes when it was not started from `main`, when CI has not
passed for that commit, when nothing changed since the last release, or when
the chosen version is too small for a pull request labelled `breaking`.
Otherwise it:

- raises the latest `vX.Y.Z` tag by the chosen part, tags the commit, and
  pushes only the tag. The first release starts from 0.0.0, so minor makes it
  0.1.0;
- publishes the image `ghcr.io/meldgrove/crm` for amd64 and arm64 as
  `X.Y.Z`, `X.Y`, from 1.0.0 also `X`, and `latest`;
- attests where the image was built and creates the GitHub Release;
- moves the branch `stable` to the released commit. Servers take the
  Compose files from `stable` (`git pull`), and Coolify reads
  `compose.coolify.yaml` from it, so the files they run belong to the newest
  release.

If a job fails after the tag was pushed, fix the cause and use **Re-run
failed jobs**: it publishes from the tag. Do not start a new release for the
same changes.

**Release candidates:** tick **Release candidate** to publish
`X.Y.Z-rc.N` for testing on a staging server. It publishes only that image
tag (never `latest`) and marks the GitHub Release as a prerelease. Release
with the same choice of patch, minor or major afterwards.

Pull requests that change the `Dockerfile`, `.dockerignore`,
`docker-entrypoint.sh`, or the workflow build and start both images without
publishing. Release images set `APP_VERSION`: Administration → Status shows
it, and Sentry names the release `crm@X.Y.Z` unless `SENTRY_RELEASE` is set.

### Repository settings

- **Package visibility:** the GitHub Container Registry creates a new package
  as private. Once the repository is public, an organization owner makes the
  package public too: on the package page
  (https://github.com/orgs/meldgrove/packages/container/package/crm),
  **Package settings** → **Change visibility** → **Public**. Then check that
  `docker pull ghcr.io/meldgrove/crm:<version>` works without logging in.
- **Immutable releases** are on: a published release's tag can never move or
  be deleted, while its notes stay editable. Fix a bad release with a new
  patch release.
- **Protected `main`:** releases push only a tag, so a ruleset that requires
  pull requests on `main` needs no bypass actor. Do not restrict creating
  `v*` tags: the workflow pushes them with its own token.
- **Code owners:** `.github/CODEOWNERS` assigns `.github/` (workflows and
  release settings) to the `maintainers` team, so a pull request that
  changes it asks the team for review. The team needs write access to the
  repository, or GitHub ignores the line.

## Data, secrets and privacy

- **Never commit real personal data**, or data from a real organization, not
  even in tests, fixtures, screenshots or issue reports. Use addresses at
  `example.org` and invented names.
- Never commit secrets. `.env.local` and `.env` are ignored; keep it that
  way.
- Don't log personal data or secrets; log ids.

Security problems are reported privately; see [SECURITY.md](SECURITY.md).
