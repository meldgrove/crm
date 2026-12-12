# Meldgrove CRM

Meldgrove CRM is a self-hosted CRM for nonprofits and small teams. It keeps your contacts,
organizations and deals in one place, runs your events and forms, sends
mailings, logs the email you exchange with people, and connects to other
systems through a REST API, webhooks and an MCP server for AI agents.

It runs as one application with PostgreSQL as its only dependency, on your
own server, with your data under your control. The interface and the public
pages are available in English and German.

## Features

**Contacts and organizations**

- Contacts with several email addresses, linked to organizations with roles
  and a primary organization; parent and child organizations.
- Duplicate detection and merging of contacts.
- Custom fields (properties) for contacts, organizations, deals and events,
  in groups, with field-level permissions.
- Tags, global search that ignores accents and German spellings, and a
  timeline of notes, calls, emails and other activities on every record.

**Deals and meetings**

- Pipelines with open, won and lost stages; a board with drag and drop
  (also by keyboard), weighted totals and stage history.
- Meetings with participants, organizations and a deal; calendar files and
  email invitations.

**Events and forms**

- Events with a public registration page, sessions, custom questions,
  capacity and waitlist, confirmation by email (double opt-in), invitations
  to a segment, door check-in, scheduled emails and a report.
- Forms with a builder and live preview, publishing and embedding on other
  websites, and contacts created or matched from submissions.
- Public pages work without JavaScript, set no cookies, load nothing from
  other servers, and keep spam out with rate limits, a honeypot and a
  proof-of-work check.

**Outreach**

- Static and dynamic segments.
- Mailings to segments, event registrants or filtered contacts, with
  preview, test sends, scheduling, open and click counts, and a report per
  recipient.
- One-to-one email with templates and merge fields.
- Logging of email people send and receive in their own mail program, over
  IMAP or a webhook, with sender authentication.
- Unsubscribe links, one-click unsubscribe headers, a suppression list, and
  bounce and complaint handling.

**Working together**

- Roles (viewer, member, manager, administrator), teams, record owners and
  sharing with people, teams, API keys or everyone.
- Lists with filters, saved and shared views, inline editing, bulk actions
  and CSV export.
- CSV import with review, and a full JSON export.
- Notifications, an audit log of changes and security events, and a change
  history on every record.
- Two-factor authentication, passkeys, and single sign-on with an OpenID
  Connect identity provider.

**Integrations**

- One REST API for the web app and every integration, described by an
  OpenAPI 3.1 document, with scoped API keys, safe retries and rate limits.
- Signed webhooks for changes, with retries and a delivery log.
- An MCP server, so AI agents can search and work with records with the
  rights of an API key.

## Quick start for development

You need Node.js 26 and Docker.

```sh
docker compose -f compose.dev.yaml up -d   # PostgreSQL and a local mail catcher
cp .env.example .env.local
npm ci
npm run db:migrate
echo '{"smtpUrl": "smtp://localhost:1025"}' | npm run cli -- settings apply system-email
npm run dev
```

Open http://localhost:5173. The CRM asks you to set up the first
administrator; afterwards you are signed in. Every email the CRM sends in
development arrives in the mail catcher at http://localhost:8025.

`npm run dev` starts the Vite dev server (port 5173) and the server (port
3000, web server and background worker). More in
[CONTRIBUTING.md](CONTRIBUTING.md).

## Running in production

Each release publishes the image `ghcr.io/meldgrove/crm`; the Docker Compose
files run it. In short:

```sh
cp .env.example .env        # set CRM_VERSION, APP_URL, DATABASE_URL, AUTH_SECRET, ENCRYPTION_KEY, …
docker compose -f compose.yaml -f compose.postgres.yaml up -d
```

Put a reverse proxy with HTTPS in front of port 3000, open your `APP_URL`,
create the first administrator right away, and enter your mail server under
**Administration → Email accounts**. Operators and AI can set everything the
settings pages hold on the server instead
([operator command](docs/deployment.md#settings-from-the-command-line)). Leave out
`compose.postgres.yaml` when you use a PostgreSQL server of your own.

Read [Deployment](docs/deployment.md) before you go live: it covers the
requirements, the setup on a Linux server (Debian, Ubuntu), HTTPS, separate
web and worker processes, health checks, backups, upgrades and automatic
updates. Every setting is listed in [Configuration](docs/configuration.md).
To run it on Coolify instead, see [Coolify](docs/coolify.md).

## Documentation

The [documentation index](docs/README.md) lists every page. The main
entry points:

- [User guide](docs/user-guide.md) for staff
- [Administration guide](docs/admin-guide.md) for administrators
- [REST API](docs/api.md), [Hub contact lookup](docs/hub.md), [Webhooks](docs/webhooks.md) and
  [MCP server](docs/mcp.md) for integrations
- [Deployment](docs/deployment.md) and [Configuration](docs/configuration.md)
  for operators
- [Architecture](docs/architecture.md) for contributors

## Stack

TypeScript throughout, in one npm workspace:

- **Server** (`apps/server`): Node.js 26, Hono, Better Auth, Drizzle on
  PostgreSQL 16 or later, Graphile Worker for background jobs in
  PostgreSQL.
- **Web app** (`apps/web`): React, built with Vite, with Tailwind CSS and
  `@meldgrove/ui` (the shared Meldgrove theme and shadcn/ui components).
- **Shared** (`packages/shared`): request and response schemas, roles and
  scopes, used by both.
- **Tests**: Vitest for unit and integration tests, Playwright for
  end-to-end tests.
- **Deployment**: one Docker image for every process.

## Contributing

Contributions are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) explains the
development setup, the checks and what a pull request needs;
[AGENTS.md](AGENTS.md) holds the code conventions.

## Security

Please report vulnerabilities privately, as described in
[SECURITY.md](SECURITY.md). It also lists hardening steps for your
installation.

## License

Licensed under the [GNU Affero General Public License, version 3 only](LICENSE)
(`AGPL-3.0-only`).
