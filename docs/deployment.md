# Deployment

This guide is for the person who runs the CRM on a Linux server, such as a
VPS with Debian or Ubuntu: requirements, [setup](#setup), HTTPS, processes
and scaling, health checks, migrations, single sign-on, backups, upgrades,
automatic updates, logs and troubleshooting. Every environment variable is
described in [Configuration](configuration.md). To run it on Coolify
instead, see [Coolify](coolify.md).

**Before upgrading CRM 0.3 with existing events**, [stage them locally](event-transfer.md). Keep the old web and worker processes stopped throughout the upgrade.

## Requirements

- **PostgreSQL 16 or later.** It is the only stateful dependency: records,
  sessions, background jobs, rate limits and webhook deliveries all live in
  the database. The schema uses the `pg_trgm` and `unaccent` extensions. Both
  are _trusted_ extensions, so the first migration creates them as long as
  the CRM's database user **owns the database**. If the user does not, have
  a superuser run `CREATE EXTENSION pg_trgm; CREATE EXTENSION unaccent;` in
  the database once.
- **A server with Debian 12 or later** (or a similar system with systemd and
  apt, such as Ubuntu 24.04), with Docker Engine and its Compose plugin, and
  a domain name that points at it. Without Docker you need **Node.js 26**
  (see [Running without Docker](#running-without-docker)).
- **Caddy** (or another reverse proxy on the server) that terminates HTTPS
  in front of the application.
- **An SMTP server** for invitations, password links, confirmations and
  mailings, entered in the app after the start. Without one, nobody can be
  invited.

## What runs

Each [release](https://github.com/meldgrove/crm/releases) publishes one
Docker image, `ghcr.io/meldgrove/crm`, for linux/amd64 and linux/arm64. It is
tagged with its version (`0.1.0`) and its series (`0.1`, which moves to every
later release of the series; from 1.0.0 the series is the major version,
`1`); `latest` is the newest release. A release that needs manual steps
starts a new series, so the releases within a series install without anyone
acting. Development builds are for manual testing. The image may require
authentication even when this repository is public. Run
`docker login ghcr.io` with a GitHub token that has `read:packages` first.

The repository contains the files to run it:

| File                    | Contains                                                                                                                                                            |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Dockerfile`            | The image, one for every process. Its command (`all`, `web`, `worker`, `migrate`) picks the role; `cli` is the [operator command](#settings-from-the-command-line). |
| `compose.yaml`          | A one-off `migrate` service, the `app` service (web server and worker in one process), and the optional `updater`.                                                  |
| `compose.postgres.yaml` | Adds a PostgreSQL 18 container, for servers without a database of their own.                                                                                        |
| `compose.coolify.yaml`  | The same as `compose.yaml`, for [Coolify](coolify.md).                                                                                                              |

The image runs as an unprivileged user (uid 1000) and listens on port 3000.
The Compose files also drop all Linux capabilities (`cap_drop`) and forbid gaining
new ones (`no-new-privileges`); a server gets this when its `compose.yaml` is replaced.
`compose.yaml` publishes that port on `127.0.0.1` only, for a reverse proxy
on the same machine; `CRM_PORT` changes the host port. With several apps on
one server, give each its own port and its own site in the Caddyfile. The
branch `stable` is at the newest release; `main` has changes that are not
released yet.

## Guided installation

For a fresh Linux installation, use a trusted release checkout that
contains `meldgrove`. Start in its root folder, writable only by trusted
operators. Install Docker Engine, Docker Compose 2.24 or newer, Git, curl
and Python 3.10+ on a server with systemd. Have a domain and the sign-in
provider's client registration page ready.

```sh
sudo ./meldgrove install crm
```

Choose the port and either bundled PostgreSQL or an empty external database.
The installer shows the redirect URI, asks for OpenID Connect details,
writes private settings to `.env` and starts the full stack. It enables
**Stable** updates and tests the private updater from the running app.
It reads the exact version from a release tag or asks for the version
matching the checkout. Use only a reviewed, digest-pinned build before
the first release. Keep automatic updates off for local source builds.

Finish HTTPS, [map the first superadmin](staff-identity.md) and configure email.
Back up `.env` privately. The following manual setup is an alternative.

For an existing installation, run these from the active Compose folder.
If the launcher is missing after an image update, copy `meldgrove` from
the trusted checkout of the matching release and make it executable.
Take the Compose files from the same release and update or remove any
`UPDATER_VERSION` in `.env`: repair refuses the host setup script of
another updater version.
The first command only checks. Use the second to restore a missing updater,
token or server watcher. Repair can restart the web service. Keep the
current version pinned and the updater volume intact to retain the selected
mode. Stop separate deployment automation first.

```sh
sudo ./meldgrove check crm
sudo ./meldgrove repair crm
```

The [shared installer](https://github.com/meldgrove/updater#guided-installation)
checks the downloaded files against pinned hashes. The host setup runs as
root. Platform deployments use their own deploy hook.

## Setup

The following steps cover manual setup.

On a server with Debian 12 or later, or a similar system such as Ubuntu,
run the commands as root (`sudo -i`).

1. **Docker:** install Docker Engine and the Compose plugin from Docker's
   apt repository ([Debian](https://docs.docker.com/engine/install/debian/),
   [Ubuntu](https://docs.docker.com/engine/install/ubuntu/)), and Git:
   `apt install git`. While the image is private, sign in to the registry
   as root, with a GitHub user and a token that has `read:packages`:
   `docker login ghcr.io`. Automatic updates pull as root too.

2. **Get the files** at the newest release:

   ```sh
   git clone --branch stable https://github.com/meldgrove/crm.git /srv/crm
   cd /srv/crm
   ```

   While the repository is private, cloning needs credentials: a GitHub
   token that may read it, or an SSH deploy key
   (`git@github.com:meldgrove/crm.git`).

3. **Create `.env`** from `.env.example` (`cp .env.example .env`,
   `chmod 600 .env`). `.env.example` holds development values; replace
   them:

   ```sh
   CRM_VERSION=0.1
   APP_URL=https://crm.example.org
   AUTH_SECRET=<generated>
   ENCRYPTION_KEY=<generated>
   DEFAULT_TIME_ZONE=Europe/Amsterdam
   ```

   `CRM_VERSION` is the release to start with: a version such as `0.1.0`,
   or a series such as `0.1` for its newest release. Once automatic updates
   are set up, the server writes each installed version here (see
   [Automatic updates](#automatic-updates)). Generate `AUTH_SECRET` and
   `ENCRYPTION_KEY` as described in
   [Configuration](configuration.md#generating-auth_secret-and-encryption_key)
   and keep a copy of both in a safe place: you need them to restore a
   backup. Also recommended: `UPDATER_TOKEN=` followed by the output of
   `openssl rand -hex 32`, so that the update service takes only the CRM's
   requests ([Protect the update service](#protect-the-update-service)).

4. **Choose the database.**
   - _Your own PostgreSQL:_ create a user and a database owned by it, and set
     `DATABASE_URL=postgres://crm:<password>@db.example.org:5432/crm`.
   - _A PostgreSQL container next to the CRM:_ add `compose.postgres.yaml`,
     set a password and point `DATABASE_URL` at the `postgres` service. A
     password of letters and digits (`openssl rand -hex 32`) avoids encoding
     problems in the URL:

     ```sh
     COMPOSE_FILE=compose.yaml:compose.postgres.yaml
     POSTGRES_PASSWORD=<letters and digits>
     DATABASE_URL=postgres://crm:<the same password>@postgres:5432/crm
     ```

     With `COMPOSE_FILE` in `.env`, every `docker compose` command in
     `/srv/crm` uses both files.

5. **Start:** `docker compose up -d --pull always`. Compose pulls the
   image, runs `migrate` once, and starts `app` when the migration
   succeeded. `docker compose ps` shows `app` as healthy once it answers
   `/-/readyz`.

6. **HTTPS:** point the domain's DNS at the server, install Caddy
   (`apt install caddy`), and put this site into `/etc/caddy/Caddyfile`, in
   place of the package's example site `:80` and next to the sites of other
   apps:

   ```text
   crm.example.org {
   	reverse_proxy 127.0.0.1:3000
   }
   ```

   Then `systemctl reload caddy`. Caddy gets the certificate itself, passes
   the `Host` header and sets `X-Forwarded-For`
   ([Reverse proxy and HTTPS](#reverse-proxy-and-https)). For a
   [separate address for public pages](#a-separate-address-for-public-pages),
   add a block for that host name too.

7. **Map the first administrator** with the
   [staff sign-in procedure](staff-identity.md). Opening the site never
   grants administrator rights. Designate a superadmin to manage integrations,
   the audit log and software updates.

8. **Set up email**, so that people can be invited: the SMTP server of the
   [system email](email.md#system-email) or an email account, under
   **Administration → Email accounts** or
   [with the operator command](#settings-from-the-command-line), which also
   works before the first administrator exists.

9. Continue with the [Administration guide](admin-guide.md): people,
   pipelines and settings.

10. **Automatic updates:** [set them up](#setup-on-the-server).

### Building the image yourself

To run a change that is not released yet, build the image from the
repository and give it a version of its own:

```sh
docker build --tag ghcr.io/meldgrove/crm:local .
# In .env: CRM_VERSION=local
docker compose up -d
```

Such an image reports no version; the status page shows none.

## Reverse proxy and HTTPS

The reverse proxy, Caddy on the server ([Setup](#setup)), terminates TLS and
forwards to the CRM's port 3000. The proxy must:

- **serve the exact address of `APP_URL`** (scheme, host and port). Cookies,
  passkeys and the check that browser requests come from the app itself all
  depend on it. With `https://` in `APP_URL` the session cookie is marked
  secure.
- **pass the `Host` header** as the browser sent it.
- **set or append to `X-Forwarded-For`** the address the request came from.
  With `TRUST_PROXY=true` (the default in `compose.yaml`) the CRM takes the
  last entry of that header, the one your proxy wrote; with several proxies
  in a row, set `TRUST_PROXY` to their number. Entries further left come
  from the client and are ignored. The CRM uses the address for the rate
  limits of sign-in, public pages and the inbound email webhooks, and shows
  it in the audit log.
- **accept request bodies up to 12 MB** (the API's limit; inbound email can
  be up to 10 MB).
- allow responses that take a while: the full JSON export and large CSV
  exports are built while the request waits. A read timeout of a few minutes
  is enough.

Not needed: WebSocket upgrades, server-sent events, sticky sessions. You may
send `X-Request-Id` (8 to 64 letters, digits, `_` or `-`); the CRM uses it in
its logs and returns it in the response.

Set `TRUST_PROXY=true` only when the application is reachable through the
proxy alone. If clients can reach port 3000 directly, they can send any
`X-Forwarded-For` they like.

### A separate address for public pages

Public pages and links in emails can use their own address, for example
`https://forms.example.org` for `https://crm.example.org`:

1. Set `PUBLIC_URL=https://forms.example.org` and restart.
2. Point the second host name at the same application through the proxy.
   Forward `/public/` for forms, unsubscribe links and the event API.
   Public registration and invitation pages also require `/e/`, `/assets/`
   and `/favicon.svg`. Keep staff routes and `/api/` on the main host.
   Event registration requires JavaScript.

Links in emails that were sent before the change keep the old address, so
keep the old host working too.

## Processes and scaling

One image and one entry point run every part of the CRM. `APP_ROLE` (in
Docker: the container command) picks what a process does:

| Role      | Runs                                                                   |
| --------- | ---------------------------------------------------------------------- |
| `all`     | The web server and the background worker in one process (the default). |
| `web`     | The web server: the web app, the REST API, MCP and the public pages.   |
| `worker`  | Background jobs: sending email, webhooks, IMAP polling, schedules.     |
| `migrate` | Applies database migrations, then exits.                               |

The operator command (`cli …`, below) is no role: it runs once and exits.

**Single process.** `compose.yaml` runs one `all` process. That is the
simplest setup and suits most small organizations.

**Separate web and worker processes** keep a burst of background work
(a large mailing, many webhook deliveries) from slowing down the app, and let
you restart one without the other. In `compose.yaml`, change the command of
`app` to `["web"]` and add a worker service in the same file (it reuses the
`x-app` and `x-app-environment` blocks):

```yaml
services:
  # migrate: unchanged
  app:
    command: ["web"]
    # everything else unchanged
  worker:
    <<: *app
    command: ["worker"]
    restart: unless-stopped
    depends_on:
      migrate:
        condition: service_completed_successfully
    environment:
      <<: *app-environment
      WORKER_HEARTBEAT_FILE: /tmp/worker-heartbeat
    healthcheck:
      test:
        - CMD
        - node
        - -e
        - "const s = require('node:fs').statSync('/tmp/worker-heartbeat'); process.exit(Date.now() - s.mtimeMs < 90000 ? 0 : 1)"
      interval: 30s
      timeout: 5s
      retries: 3
      start_period: 30s
```

Scaling notes:

- **Web processes are stateless.** Sessions, rate-limit counters and
  idempotency records are in PostgreSQL, so you can run several web
  processes behind the proxy without sticky sessions.
- **Several workers can run at once.** Each job runs in one worker only,
  recurring tasks are scheduled once, and jobs that must run in order (the
  deliveries of one webhook, the IMAP poll of one account, the messages of
  one email account) stay in order.
- `WORKER_CONCURRENCY` (default 5) is the number of jobs one worker runs at
  a time. Sending speed is limited by each email account's **Messages per
  minute** rather than by the number of workers.
- **Database connections:** each process opens up to `DATABASE_POOL_SIZE`
  (default 10). Keep the total of all processes, plus your own tools, below
  PostgreSQL's `max_connections` (default 100).
- The worker waits for new jobs with PostgreSQL notifications, which need a
  session-level connection. Connect directly to PostgreSQL, or through a
  connection pooler in session mode, not in transaction mode.
- All processes must run the same version and see the same configuration.

## Health checks

| Check                   | Answers                                                                                                                                                                        |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /-/livez`          | `200 {"ok":true}` while the web server runs. Use it as a liveness check.                                                                                                       |
| `GET /-/readyz`         | `200 {"ok":true}` when the database answers and the migrations have been applied; `503 {"ok":false}` otherwise. Use it as a readiness check and for the proxy's backend check. |
| `WORKER_HEARTBEAT_FILE` | The worker writes the current time to this file every 30 seconds. Consider the worker unhealthy when the file is older than about 90 seconds.                                  |

Both endpoints need no sign-in, return no data, and are not written to the
request log. A worker process (`APP_ROLE=worker`) has no web server; check
it with the heartbeat file. With `APP_ROLE=all`, `/-/readyz` covers the web
part; set `WORKER_HEARTBEAT_FILE` as well if you want to watch the worker.

For a closer look, administrators open **Administration → Status**: waiting
and failed jobs, schedules and when they last ran, failed emails and webhook
deliveries, and the configuration in effect (see
[Administration](administration.md#status-page)). The same data is available
at `GET /api/v1/status` for a signed-in administrator.

### Operational alerts

Every two minutes the web process checks the worker and delivery queues.
It logs new alerts and notifies administrators in the CRM. Open the bell
to go to **Administration → Status**. A worker alert means its scheduled
one-minute job has no recent heartbeat or a runnable job is over five
minutes late. Jobs waiting for a locked queue do not count as runnable.
After a crash, check the queue even if another worker has resumed its
heartbeat. Delivery alerts fire when the number of failed webhooks,
failed or unconfirmed emails, or failed or unconfirmed mailing deliveries
increases between checks. The first check records existing delivery
failures as a baseline. Keep external uptime checks for outages of the
web process or database.

To monitor daily backups, for example, set `BACKUP_MAX_AGE_HOURS=36` in
`.env` and recreate the web service. Have your backup job run the following
command **only after it successfully stores the backup**.

```sh
docker compose run --rm -T migrate cli backup-completed
```

This records the completion time. The CRM alerts if it has never received
a report or the last report is too old. Leave the setting unset if your
backup service cannot report completion. The bundled backup agent does
not call this command automatically. Continue to test restores.

## Database migrations

Migrations are SQL files in `apps/server/drizzle/`, shipped in the image.
They are applied in order and recorded in the database, so each runs once. A
run also creates or updates the job queue's own tables. The CRM uses one
connection for its migration lock and schema changes, then releases it
before the job queue runs its own migrations.

`/-/readyz` checks the timestamp and checksum of every CRM migration shipped
with the running version against the database. It returns `503` if any entry
is missing or differs, even if the migrations table already exists. Check
that the app and migration job use the same release and database. Investigate
checksum differences before retrying an upgrade.

Migration `0014` adds storage for download headers on API retries and
recalculates email status for active contacts using all their addresses.
It increments the version and adds an audit entry only when the status
changes. Existing opt-outs and delivery rules stay in effect.

There are two ways to apply them:

- **The `migrate` role** (recommended): `compose.yaml` runs it before `app`
  starts, every time you run `docker compose up`. To run it by hand:
  `docker compose run --rm migrate`.
- **`RUN_MIGRATIONS=true`** on the web or worker process applies them at
  start. Use it when your platform runs a single container and has no
  one-off step.

Migrations only go forward. To return to an older version, restore the
backup you made before the upgrade.

### Upgrading from appointment scheduling

Before the first upgrade or when restoring a database from that period:

1. Pause automatic updates. Block writes and outbound delivery, then stop
   **all** old CRM web and worker instances. Wait for in-flight mail and
   webhook jobs to finish. Back up the entire database and keys. Check a
   restore in isolation with delivery disabled.
2. Count old appointments (past, future, no date and deleted), participants,
   organizations, links to deals, notes, grants and invitations. Include
   failed and queued sends. Keep this inventory private. For example, count
   appointments by date and deletion state with
   `SELECT deleted_at IS NOT NULL, start_at >= now(), count(*) FROM meetings GROUP BY 1, 2`.
3. Run the new migration role alone. It locks the source tables, archives
   appointments and their related records, checks the copies and removes
   the old scheduling tables and queued deliveries. A locked job or an
   ambiguous email reference aborts the transaction. Resolve the cause and
   repeat the migration with workers stopped. Never replay a send to clear it.
4. Repeat the count on `appointment_archive`. Compare IDs, links and grants
   and check `SELECT kind, count(*) FROM appointment_archive_records GROUP BY kind`.
   Confirm attachments are present. An invitation with no usable calendar UID
   stays sealed without an appointment link. Protect both tables and dumps
   as private data. Check that `outbound_messages` has no
   `kind = 'meeting_invitation'` rows and there are no pending appointment jobs.
5. Start only the upgraded web process. Verify allowed and denied access in
   [the archive](guide/meeting-activities.md) and that contact timelines have
   no old appointment entries. Then restart upgraded workers and restore normal
   delivery. The new processes refuse legacy appointment data. Never restart
   an older scheduler against a restored copy with delivery enabled.

Existing invitations remain in external calendars. Inform organizers that
they must change or cancel them there. CRM sends no updates or cancellations.

## Email

The CRM sends mail through SMTP. Both places that configure it are under
**Administration → Email accounts** and in the
[operator command](#settings-from-the-command-line):

- **Email accounts** (`email-accounts`): sender addresses with their SMTP
  server, optionally an IMAP mailbox for logging mail, and send limits.
- The **system email** (`system-email`): the SMTP server and sender of
  messages no email account applies to. Invitations and password links
  before the first account exists, and any other mail (one-to-one email and
  mailings) while there is no default account.

Without either, the CRM sends nothing, not even invitations.

For mail to arrive, the sending domain needs SPF and DKIM records that cover
your SMTP server. Logging received mail relies on DKIM too. Details:
[Email](email.md).

## Single sign-on

Choose [Meldgrove IAM passkeys](staff-identity.md#meldgrove-iam-passkeys) for
a fresh installation or connect directly to an external OpenID Connect
provider. For bundled ZITADEL, use [the generated CRM settings](staff-identity.md#bundled-zitadel).
An external CRM can [transfer on an offline copy](staff-identity.md#transfer-an-external-crm).
For other providers, register the callback
`<APP_URL>/api/auth/callback/oidc`, configure the provider and review the
account mapping with the operator command. Follow
[Staff sign-in and migration](staff-identity.md) before upgrading an
existing installation, especially if password sign-in is disabled.

## Settings from the command line

The operator command sets what administrators set on the settings pages, and
issues their keys, without a browser. It runs the same checks, stores the
same values and writes the same audit entries (as `operator`, with the
command). Whoever can run it on the server has an administrator's rights over
these settings. In `/srv/crm`:

```sh
docker compose run --rm -T migrate cli settings list
```

| Command                                              | What it does                                                                                                                                                                                     |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `cli settings list [--json]`                         | Every setting: set, not set or incomplete, with hints                                                                                                                                            |
| `cli settings show <name> [--id <id>]`               | The setting as JSON, as the admin page reads it, without secrets                                                                                                                                 |
| `cli settings apply <name> [--id <id>]`              | Saves a JSON body from stdin: what the page sends to the API. Lists: without `--id`, adds an entry. What the body leaves out stays, also a saved password                                        |
| `cli settings remove <name> --id <id>`               | Removes an entry of a list                                                                                                                                                                       |
| `cli settings test <name> …`                         | What the page's test button does: `system-email --to <address>`, `email-accounts --id <id> --to <address>` or `--imap`, `webhooks --id <id>`                                                     |
| `cli tokens create api-key …`                        | An [API key](api.md#managing-api-keys): `--name`, `--role viewer\|member\|manager`, `--scopes contacts:read,deals:read`, `--description`, `--expires <ISO date-time>\|never` (default: one year) |
| `cli tokens create inbound-secret --account <id>`    | A new secret for the [inbound webhooks](email.md#inbound-webhook) of an email account; the old one stops working                                                                                 |
| `cli tokens create webhook-secret --webhook <id>`    | A new [signing secret](webhooks.md#rotating-the-secret) of a webhook; the old one stops working                                                                                                  |
| `cli tokens list [--json]`, `cli tokens revoke <id>` | The API keys; revoke one                                                                                                                                                                         |
| `cli rotate-secrets`                                 | Encrypts stored credentials again after [changing `ENCRYPTION_KEY`](configuration.md#changing-encryption_key)                                                                                    |
| `cli help`                                           | The commands and setting names                                                                                                                                                                   |

Some commands print a secret once: `cli tokens create …` (alone on stdout, so
`> file` keeps only the token) and adding a webhook (`secret` in the JSON).
Run these with `exec`, into a new file that only you can read. Docker's log keeps what
`docker compose run` prints, depending on the log driver also after `--rm`; it
does not keep the output of `docker compose exec`:

```sh
(umask 077; set -C; docker compose exec -T app cli tokens create api-key \
  --name Automation --role member --scopes contacts:read > api-key.txt)
(umask 077; set -C; docker compose exec -T app cli settings apply webhooks < webhook.json > created.json)
```

`set -C` refuses to overwrite a file that is there already.

The exit code is 0 on success, 1 when the CRM refuses (the page's message is on
stderr) and 2 for a wrong command or a body that is not JSON.

| Setting          | Page (Administration)       | Example body                                                                                                                                                                                                                                             |
| ---------------- | --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `organization`   | Settings                    | `{"organizationName": "Example Nonprofit", "defaultTimeZone": "Europe/Amsterdam", "deletedContactDays": 0, "submissionDays": 0, "loggedEmailDays": 0}`                                                                                                   |
| `system-email`   | Email accounts              | `{"smtpUrl": "smtps://crm%40example.org:<password>@smtp.example.org:465", "from": "Example Nonprofit <crm@example.org>"}`                                                                                                                                |
| `email-accounts` | Email accounts              | `{"name": "Office", "fromName": "Example Nonprofit", "fromEmail": "office@example.org", "smtpHost": "smtp.example.org", "smtpPort": 587, "smtpSecurity": "starttls", "smtpUser": "office@example.org", "smtpPassword": "<password>", "isDefault": true}` |
| `attendance`     | [Attendance](attendance.md) | `{"action":"event","origin":"https://event.example.org","token":"<attendance token>"}`                                                                                                                                                                   |
| `webhooks`       | Webhooks                    | `{"name": "Automation", "url": "https://hooks.example.org/crm", "topics": ["contact.created", "contact.updated"]}`                                                                                                                                       |

The [cleanup periods](guide/data-quality.md#automatic-cleanup) default to zero (off).
The fields are those of the API
([OpenAPI document](api.md#openapi)). In `system-email` and
`email-accounts`, `null` removes a saved secret. In `webhooks`,
`"isActive": false` pauses a webhook and `true` turns it back on, also one that
was [disabled](webhooks.md#disabling-after-failures).

Secrets go only on stdin, never in an argument, where `ps` and the shell
history would show them. For AI with access to the server: the secret arrives
as a file; pipe the body into `cli settings apply`, run `cli settings test`,
and delete the file:

```sh
jq -n --rawfile url smtp-url.txt '{smtpUrl: ($url | rtrimstr("\n")), from: "Example Nonprofit <crm@example.org>"}' \
  | docker compose run --rm -T migrate cli settings apply system-email
docker compose run --rm -T migrate cli settings test system-email --to it@example.org
rm smtp-url.txt
```

Without a pipe, leave out `-T`: the command then asks for the body. Paste it
(it is not shown) and press Ctrl-D. In a running container, `cli` is on the
`PATH` (`docker compose exec app cli settings apply system-email`); on
Coolify, see [Coolify](coolify.md#settings-in-a-terminal).

## Backups and restore

### With Meldgrove Backup

The `backup-agent` service in `compose.yaml` sends the database to
[Meldgrove Backup](https://github.com/meldgrove/backup) when Backup asks.
While `BACKUP_URL` is empty, it idles.

1. In Backup, add a source of the kind **Meldgrove app**, and put the two
   lines it shows (`BACKUP_URL`, `BACKUP_TOKEN`) into `.env`.
2. Run `docker compose up -d`, then check the agent:
   `docker compose exec backup-agent backup-agent check`.
3. Let the backup end before the update window (`UPDATE_WINDOW`): automatic
   updates run migrations without anyone present.

Keep `AUTH_SECRET`, `ENCRYPTION_KEY` and `OIDC_CLIENT_SECRET` separate from backups.
Backup lists their names on the source page. A restore needs the first two
keys for stored credentials and the provider secret for staff sign-in.
With bundled ZITADEL, also keep the CRM's `IAM_ZITADEL_TOKEN` separately.
Restore all three pinned origins and the same client ID.

With [automatic updates](#automatic-updates), run the updater's host setup
again once the app's folder has updater 0.2.2 or later (`git pull`): its
deploy script then pulls the agent's image with each update. Without it:
`docker compose pull backup-agent && docker compose up -d`.

Run a full backup after setup. The agent's check only dumps the schema.
Graphile Worker's private queues use row-level security. A separate reader
can pass the check yet fail to dump those tables. Use an account that can
read the entire CRM database. Check for a successful run without warnings.

Follow the [restore guide](https://github.com/meldgrove/backup/blob/main/docs/restore.md)
in a clean, isolated installation. Recover `db.dump` and retrieve the
matching keys and OIDC settings separately. Start just the web process
with the image's `web` command. The default `app` service also starts jobs.
Block outgoing mail, webhooks, the updater and external account access.

Verify fresh sign-in and the owner of a private contact. Check that another
user without access cannot read it. Confirm that encrypted settings are
readable without sending test mail. Invalidate old sessions, reconcile
revoked grants and review queued jobs before reconnecting. Repeat the
[recovery drill](https://github.com/meldgrove/backup/blob/main/docs/recovery-drill.md)
after changes to storage, keys or the schema. Record versions, row counts,
restore time and snapshot age without secret values.

### By hand

**The database is everything.** The CRM keeps no files on disk: records,
email logs, settings, job queue and audit log are all in PostgreSQL. Back up:

1. the database, with `pg_dump`, at least daily;
2. `.env`, including the OIDC provider configuration and secret. Without
   the original `AUTH_SECRET` and `ENCRYPTION_KEY`, a
   restored database loses stored credentials and two-factor secrets (see
   [Configuration](configuration.md#generating-auth_secret-and-encryption_key)).
   Keep them apart from the dumps.

Use a `pg_dump` at least as new as the server.

```sh
# With your own PostgreSQL
pg_dump "postgres://crm:<password>@db.example.org:5432/crm" --format=custom --file=crm-$(date +%F).dump

# With the PostgreSQL container
docker compose -f compose.yaml -f compose.postgres.yaml exec -T postgres \
  pg_dump -U crm -d crm --format=custom > crm-$(date +%F).dump
```

The dump holds all personal data in the CRM. Encrypt it, store it away from
the server, limit who can read it, and test a restore now and then.

To **restore**, stop the application, restore into an empty database, run
the migrations (in case the backup is from an older version) and start
again. With the PostgreSQL container:

```sh
docker compose -f compose.yaml -f compose.postgres.yaml stop app
docker compose -f compose.yaml -f compose.postgres.yaml exec -T postgres dropdb -U crm --force crm
docker compose -f compose.yaml -f compose.postgres.yaml exec -T postgres createdb -U crm crm
docker compose -f compose.yaml -f compose.postgres.yaml exec -T postgres \
  pg_restore -U crm -d crm --no-owner < crm-2026-11-01.dump
docker compose -f compose.yaml -f compose.postgres.yaml run --rm migrate
docker compose -f compose.yaml -f compose.postgres.yaml start app
```

With your own PostgreSQL, do the same with `dropdb`, `createdb` (owned by the
CRM's user) and `pg_restore --no-owner --dbname=…`. Use the `AUTH_SECRET` and
`ENCRYPTION_KEY` that were in use when the backup was made.

Background jobs that were waiting at backup time run again after a restore.
Jobs are written to tolerate this, but emails that were sent between the
backup and the restore can be sent a second time.

## Upgrades

**Upgrading from 0.3 to 0.4** — Use 0.4.0-rc.3 or later for testing.
Skip the earlier candidates and their external Event transfer steps.
Before starting automatic migrations, [prepare staff sign-in](staff-identity.md),
[retain existing events in CRM](event-transfer.md) and
[review the appointment archive procedure](#upgrading-from-appointment-scheduling).
Use the Compose files from the exact candidate tag for testing. The
`stable` branch follows stable releases.

1. Read the release notes of every
   [release](https://github.com/meldgrove/crm/releases) since yours for steps
   that need your attention.
2. Make a backup (see above).
3. Take the steps, then install the new release: in `/srv/crm`, run
   `git pull` (the newest release's `compose.yaml`), change `CRM_VERSION` in
   `.env`, and run `docker compose up -d --pull always`. With automatic
   updates set up, run `git pull` and choose **Install anyway…** in the
   update button instead (see [Automatic updates](#automatic-updates)).

`SMTP_URL` and `MAIL_FROM`, which version 0.2.2 and earlier sent with, are no
longer read: a server that has these values only in `.env` runs version 0.2.3,
which copies them into the database, once before a newer one; then the lines
can go from `.env`.

The deployment pulls the new image, runs `migrate`, and replaces `app` when
the migration succeeded. If the migration fails, the new version does not
start; see the log of `migrate` (`docker compose logs migrate`).

Expect a short interruption while the container is replaced. With separate
web and worker services, all of them are replaced in the same step; don't
run old and new versions side by side for long. From version 0.2.3 or earlier,
stop them all first: its worker can't deliver to a webhook whose URL the new
version has encrypted.

**Before rolling back to a worker without outbound send claims**, stop all
workers (including `APP_ROLE=all`) and check the database.

```sql
select count(*) from outbound_messages where status = 'sending';
```

An older worker can send those messages again. If the count is positive,
run only the current worker until it resolves the outstanding sends. Every
five minutes it marks attempts older than 30 minutes as `unknown`. Stop the
workers and check again. Start the older image only when the count is zero.
Keep `unknown` messages out of the queue until delivery has been checked.

Patch releases bring the security fixes of the Node.js base image. Images you
build yourself need `docker build --pull` regularly instead.

## Automatic updates

The [guided installation](#guided-installation) already configures the updater.
Use its check and repair commands to diagnose an existing Linux installation.

`compose.yaml` includes the `updater` service of
[Meldgrove Updater](https://github.com/meldgrove/updater). Once an hour it
checks for new versions, installs them, and tells superadmins about them
in the CRM. Until the [host setup](#setup-on-the-server) runs, it installs
nothing, but the CRM still shows new releases.

A superadmin selects one mode for the installation in **Updates**.

- **Stable** (default) installs final releases in the current series
  after the configured delay (`UPDATE_COOLDOWN`, normally three days).
- **Unstable** installs the newest eligible release candidate or final
  release. Candidates may include experimental features.
- **main** follows the latest verified build of the current main commit
  for development. It may contain untested changes.
- **Manual only** keeps checking. Each installation needs a click in the app.

Unstable and main skip the delay and install at the next successful check,
normally within an hour. All automatic modes respect `UPDATE_WINDOW` and
`TZ`. Updates that need operator action wait for review. A one-time install
does not change the mode. Changing modes never installs an older version.

Compose defaults to [Meldgrove Updater 0.3.3](https://github.com/meldgrove/updater/releases/tag/v0.3.3).
On an existing Linux installation, check the backup and pin the running
image before leaving a moving tag. Update the Compose files and any
`UPDATER_VERSION` override. Unstable and main require a host that pins
the verified image digest. If the host lacks that support, refresh the
[host setup](https://github.com/meldgrove/updater#debian-and-similar-systems)
on active installations. A saved Preview setting becomes Stable. Disable
external hooks that track development tags.

**Update button.** Superadmins see an update button in the header, next
to the notifications. It shows when an update is available, with its changes
and release notes; a click on it checks right away. **Install now** installs
an update at once, without waiting for the three days: the CRM restarts, and
the page reloads when it is back. If an installation fails, the button says
why, and the version before keeps running. Without a host setup or deploy
hook, it still shows new releases, but nothing installs from the CRM.
**Administration → Settings →
Updates** shows the installed version, source, schedule and one-time offers. The CRM
reaches the updater at `UPDATER_URL`, `http://updater:8080` in
`compose.yaml`; never publish its port. With `UPDATER_TOKEN` set, the
updater takes only requests that carry it
([Protect the update service](#protect-the-update-service)).

1. Schedule backups (see above): migrations run without anyone watching.
2. While the image is private, set `UPDATE_REGISTRY_USERNAME` and
   `UPDATE_REGISTRY_PASSWORD` (a GitHub user and a token with
   `read:packages`), so that the updater can read the image tags.
3. Set it up [on the server](#setup-on-the-server).

After the first automatic update, check that it arrived: the update button
and Administration → Status show the version.

Stable waits three days by default. This gives time to replace a faulty
release before it reaches the server. `UPDATE_COOLDOWN` changes the time:
`0` installs within the hour, `7d` waits a week. Security fixes wait as well;
choose **Install now** to install a release at once. The CRM stops for a
moment while an update installs: `UPDATE_WINDOW`, such as `02:00-05:00` in
the time zone `TZ`, keeps automatic installations out of working hours.

### Setup on the server

As root in `/srv/crm`:

```sh
docker compose up -d --pull always
docker compose run --rm -T --pull always updater host-setup > updater-setup.sh
sh updater-setup.sh
```

The first command starts the version in `CRM_VERSION`. The second writes the
setup script from the updater's image; read it before you run it. The script
installs a systemd unit that waits for the updater's request. It then writes
the exact version into `CRM_VERSION` in `.env` (from then on `.env` names
the version that runs), pulls the image and runs `docker compose up -d
--wait`, `migrate` first. If the new version does not become healthy, it
restores `.env` and starts the version before, and the update button shows
why. While the image is private, it pulls with root's `docker login`
([Setup](#setup), step 1).

It installs images, not files: when a release changes `compose.yaml`, its
notes say so; run `git pull` in `/srv/crm`. `docker compose logs updater`
shows the checks, and `journalctl -u meldgrove-updater-crm.service` each
installation. `sh updater-setup.sh remove` switches it off.

**Set up with an earlier updater?** Digest-pinned installations need
the release that brings the update button, the newest `compose.yaml` and the
host setup again. In `/srv/crm`, set `CRM_VERSION` in `.env` to the release
that brings the update button (or a newer one), then:

```sh
git pull
docker compose up -d --pull always
docker compose run --rm -T --pull always updater host-setup > updater-setup.sh && sudo sh updater-setup.sh
```

The second command starts that release of the CRM, not only the new
updater. Refresh the host setup before enabling updates. A host without digest verification or `CRM_VERSION` cannot install updates through the new updater.

### Protect the update service

Recommended, not required: without it, everything works as before. With
`UPDATER_TOKEN` set, the updater takes only requests that carry this token,
and the CRM sends it. Without it, the updater takes requests from anything on
the CRM's Docker network. **Administration → Settings → Updates** warns
while the token is missing (updater 0.2.4 and later).

First run the release that brings `UPDATER_TOKEN` or a newer one (the update
button installs it, or see [Upgrades](#upgrades)): an older CRM sends no
token, and its update button then stops working. Then, as root in
`/srv/crm`:

```sh
echo "UPDATER_TOKEN=$(openssl rand -hex 32)" >> .env
git pull
docker compose up -d --pull always
```

`git pull` brings the `compose.yaml` that passes the token to both the CRM
and `updater`; `--pull always` also brings the configured updater. The
warning in the settings then goes away.

## Logs

Every process writes one JSON object per line to standard output:

```sh
docker compose logs -f app
```

Each line has `level` (30 info, 40 warning, 50 error, 60 fatal), `time`,
`role` (the process role) and `msg`, plus fields such as ids. Every API and
page request is logged with `requestId`, `method`, `path`, `status`, `ms` and
the kind of `principal` (`user`, `api_key` or none); the request id is also
returned in the `X-Request-Id` response header. Failed jobs are logged with
the task name and job id.

Logs contain ids, never request bodies, email contents, passwords or tokens.
Set `LOG_LEVEL=debug` for more detail while you investigate a problem.
Collect the logs with your container platform's log driver or a log
collector of your choice.

With `SENTRY_DSN` set, errors and crashes of the server and the web app also
go to Sentry, without personal data (see
[Configuration](configuration.md#error-reports)). A report's `requestId`
leads to the matching log lines.

## Running without Docker

You need Node.js 26 and PostgreSQL. In a checkout of the repository:

```sh
npm ci
npm run build
```

Write the production configuration to a file, for example `.env`, with
`NODE_ENV=production` and the variables from [Configuration](configuration.md).
Then apply the migrations and start the application:

```sh
APP_ROLE=migrate node --env-file=.env apps/server/dist/main.mjs
node --env-file=.env apps/server/dist/main.mjs
```

The operator command is
`node --env-file=.env apps/server/dist/cli.mjs settings list`.

Variables set on the command line win over the file, so the first command
runs the migrations and exits. Run the second one under a service manager
that restarts it when it stops. To stop it, send `SIGTERM`; the process
shuts down the web server and the worker cleanly, then exits.

## Troubleshooting

| Symptom                                                                                    | Likely cause and fix                                                                                                                                                                                                    |
| ------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The process exits with `Invalid configuration:`                                            | The listed variables are missing or invalid. `ENCRYPTION_KEY` must decode to exactly 32 bytes; `AUTH_SECRET` needs 32 characters and can't be the example value in production; the three `OIDC_` variables go together. |
| `migrate` fails with `permission denied to create extension`                               | The database user doesn't own the database. Make it the owner, or create `pg_trgm` and `unaccent` once as a superuser.                                                                                                  |
| `/-/readyz` answers `503`                                                                  | The database is unreachable, or the migrations have not been applied. Check `DATABASE_URL` and the `migrate` logs.                                                                                                      |
| Sign-in loops back to the sign-in page, or changes fail with `Cross-site request rejected` | `APP_URL` doesn't match the address in the browser (scheme, host or port), or the proxy changes the `Host` header.                                                                                                      |
| The page says "The web app is not built"                                                   | Without Docker, run `npm run build`, or set `WEB_DIST_DIR`.                                                                                                                                                             |
| All visitors hit "Too many requests" at once                                               | The CRM sees every request coming from the proxy. Set `TRUST_PROXY=true` and make the proxy set `X-Forwarded-For`.                                                                                                      |
| Invitations and other emails don't arrive                                                  | No email account and no system email, or the server refuses them. Check **Administration → Status** (Messages, Recent errors) and use **Send test email** under **Administration → Email accounts**.                    |
| Jobs wait and the status page shows a growing wait time                                    | No worker is running. Run a process with `APP_ROLE=all` or `APP_ROLE=worker`.                                                                                                                                           |
| Single sign-on fails with a redirect error at the provider                                 | The redirect URI registered at the provider must be exactly `<APP_URL>/api/auth/callback/oidc`.                                                                                                                         |
| The single sign-on button does nothing or shows an error                                   | Check discovery, signing keys, issuer, client, group claims and the reviewed [staff mapping](staff-identity.md).                                                                                                        |
| The update button says "No update service"                                                 | The CRM can't reach the `updater` service at `UPDATER_URL`. Check `docker compose ps updater` and its log; `compose.yaml` from an older release has no `updater` 0.2 (run `git pull`).                                  |
| The Updates settings say that the update service needs a token or refused the CRM's token  | `updater` and the CRM have different `UPDATER_TOKEN` values. Set it in `.env` only, run `git pull` (so that `compose.yaml` passes it to both), then `docker compose up -d`.                                             |
| Passkeys stopped working                                                                   | Passkeys belong to the host name of `APP_URL`. After a change of host name, people add their passkeys again.                                                                                                            |
| Everyone was signed out and two-factor codes are refused                                   | `AUTH_SECRET` changed. Put back the previous value.                                                                                                                                                                     |
| Email account passwords or webhook deliveries fail after a move                            | `ENCRYPTION_KEY` changed. Put back the previous value, or re-enter the passwords, the system email's SMTP URL and the webhook URLs, and rotate the webhook secrets.                                                     |
