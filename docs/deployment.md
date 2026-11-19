# Deployment

This guide is for the person who runs the CRM on a server: requirements, the
setup on [Coolify](#coolify) or on a [Debian server](#debian), HTTPS,
processes and scaling, health checks, migrations, single sign-on, backups,
upgrades, automatic updates, logs and troubleshooting. Every environment
variable is described in [Configuration](configuration.md).

## Requirements

- **PostgreSQL 16 or later.** It is the only stateful dependency: records,
  sessions, background jobs, rate limits and webhook deliveries all live in
  the database. The schema uses the `pg_trgm` and `unaccent` extensions. Both
  are _trusted_ extensions, so the first migration creates them as long as
  the CRM's database user **owns the database**. If the user does not, have
  a superuser run `CREATE EXTENSION pg_trgm; CREATE EXTENSION unaccent;` in
  the database once.
- **Coolify, or a server with Debian 12 or later** (or a similar system with
  systemd and apt, such as Ubuntu 24.04), with Docker Engine and its Compose
  plugin. Without Docker you need **Node.js 26** (see
  [Running without Docker](#running-without-docker)).
- **A reverse proxy that terminates HTTPS** in front of the application:
  Coolify's own, or Caddy on Debian.
- **An SMTP server** for invitations, password links, confirmations and
  mailings. Without one, nobody can be invited.

## What runs

Each [release](https://github.com/meldgrove/crm/releases) publishes one
Docker image, `ghcr.io/meldgrove/crm`, for linux/amd64 and linux/arm64. It is
tagged with its version (`0.1.0`) and its series (`0.1`, which moves to every
later release of the series; from 1.0.0 the series is the major version,
`1`); `latest` is the newest release. A release that needs manual steps
starts a new series, so the releases within a series install without anyone
acting. Every change on `main` whose checks pass is published as a preview,
such as `0.1.1-preview.3` (three changes after 0.1.0); `preview` is the
newest. While the repository is private, so is the image: run
`docker login ghcr.io` with a GitHub token that has `read:packages` first.

The repository contains the files to run it:

| File                    | Contains                                                                                                           |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `Dockerfile`            | The image, one for every process. Its command (`all`, `web`, `worker`, `migrate`) picks the role.                  |
| `compose.yaml`          | A one-off `migrate` service, the `app` service (web server and worker in one process), and the optional `updater`. |
| `compose.postgres.yaml` | Adds a PostgreSQL 18 container, for servers without a database of their own.                                       |

The image runs as an unprivileged user (uid 1000) and listens on port 3000.
`compose.yaml` publishes that port on `127.0.0.1` only, for a reverse proxy
on the same machine. The branch `stable` is at the newest release; `main`
has changes that are not released yet.

## Coolify

1. **Database:** create a PostgreSQL resource (16 or later) and copy its
   internal URL.
2. **Application:** create a Docker Compose resource from the repository
   `https://github.com/meldgrove/crm`, branch `stable`, Docker Compose
   location `/compose.yaml`. While the repository is private, Coolify needs
   a deploy key for it, and the server needs `docker login ghcr.io` for the
   image (see [What runs](#what-runs)). Under Advanced, set Auto deploy to
   "Manual deployments only", so that only releases deploy, and turn on
   "Connect To Predefined Network", so that the app reaches the database.
3. **Domain:** assign the domain, such as `https://crm.example.org`, to
   `app`, port 3000, and a second one if you use a
   [separate address for public pages](#a-separate-address-for-public-pages).
4. **Environment variables** of the resource: `CRM_VERSION` (a series such
   as `0.1`, or `preview`; see [On Coolify](#on-coolify)), `APP_URL` (the
   domain), `DATABASE_URL` (the database's internal URL), `AUTH_SECRET` and
   `ENCRYPTION_KEY`, `SMTP_URL`, `MAIL_FROM` and `DEFAULT_TIME_ZONE`.
   Generate `AUTH_SECRET` and `ENCRYPTION_KEY` as described in
   [Configuration](configuration.md#generating-auth_secret-and-encryption_key)
   and keep a copy of both in a safe place: you need them to restore a
   backup.
5. **Deploy**, then **create the first administrator right away.** Open
   `APP_URL`: the CRM shows **Set up your CRM** until the first account
   exists. Enter the organization name, your name, email address and a
   password. Until this is done, anyone who reaches the address can create
   the administrator account. Set `SETUP_TOKEN` in the environment variables
   to make the setup ask for that value, or do it before you announce the
   address.
6. Continue with the [Administration guide](admin-guide.md): email accounts,
   people, pipelines and settings.
7. **Automatic updates:** set them up [on Coolify](#on-coolify).

## Debian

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
   SMTP_URL=smtps://crm%40example.org:<password>@smtp.example.org:465
   MAIL_FROM="Example Nonprofit <crm@example.org>"
   DEFAULT_TIME_ZONE=Europe/Amsterdam
   ```

   `CRM_VERSION` is the release to start with: a version such as `0.1.0`,
   or a series such as `0.1` for its newest release. Once automatic updates
   are set up, the server writes each installed version here (see
   [Automatic updates](#automatic-updates)). Generate `AUTH_SECRET` and
   `ENCRYPTION_KEY` as described in
   [Configuration](configuration.md#generating-auth_secret-and-encryption_key)
   and keep a copy of both in a safe place: you need them to restore a
   backup.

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
   (`apt install caddy`), and replace `/etc/caddy/Caddyfile` with:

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

7. **Create the first administrator right away.** Open `APP_URL`: the CRM
   shows **Set up your CRM** until the first account exists. Enter the
   organization name, your name, email address and a password. Until this is
   done, anyone who reaches the address can create the administrator
   account. Set `SETUP_TOKEN` in `.env` to make the setup ask for that
   value, or do it before you announce the address.

8. Continue with the [Administration guide](admin-guide.md): email accounts,
   people, pipelines and settings.

9. **Automatic updates:** set them up [on Debian](#on-debian).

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

The reverse proxy, Coolify's own or Caddy on [Debian](#debian), terminates
TLS and forwards to the CRM's port 3000. The proxy must:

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
   Forwarding only paths that start with `/public/` keeps the staff app off
   that host.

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

## Database migrations

Migrations are SQL files in `apps/server/drizzle/`, shipped in the image.
They are applied in order and recorded in the database, so each runs once. A
run also creates or updates the job queue's own tables. Runs hold a database
lock: two runs at the same time wait for each other.

There are two ways to apply them:

- **The `migrate` role** (recommended): `compose.yaml` runs it before `app`
  starts, every time you run `docker compose up`. To run it by hand:
  `docker compose run --rm migrate`.
- **`RUN_MIGRATIONS=true`** on the web or worker process applies them at
  start. Use it when your platform runs a single container and has no
  one-off step.

Migrations only go forward. To return to an older version, restore the
backup you made before the upgrade.

## Email

The CRM sends mail through SMTP. Two places configure it:

- `SMTP_URL` and `MAIL_FROM` in the environment: a fallback server for
  system mail (invitations, password links), needed before anyone can be
  invited.
- **Email accounts** in the app (Administration → Email accounts): sender
  addresses with their SMTP server, optionally an IMAP mailbox for logging
  mail, and send limits. They take over from the fallback once a default
  account exists.

For mail to arrive, the sending domain needs SPF and DKIM records that cover
your SMTP server. Logging received mail relies on DKIM too. Details:
[Email](email.md).

## Single sign-on

People can sign in through an OpenID Connect identity provider, in addition
to (or instead of) passwords.

1. In the identity provider, register a web application (a confidential
   client using the authorization code flow) with this **redirect URI**:

   ```
   <APP_URL>/api/auth/callback/oidc
   ```

   for example `https://crm.example.org/api/auth/callback/oidc`. Allow the
   scopes `openid email profile`. The CRM uses PKCE and needs the person's
   email address in the ID token or from the user info endpoint.

2. Set the variables and restart:

   ```sh
   OIDC_ISSUER=https://id.example.org
   OIDC_CLIENT_ID=crm
   OIDC_CLIENT_SECRET=<from the identity provider>
   OIDC_PROVIDER_NAME="Example ID"
   ```

   The CRM reads `<OIDC_ISSUER>/.well-known/openid-configuration`, so the
   server must be able to reach that address.

3. Sign out and check that the sign-in page shows **Continue with Example
   ID**. **Administration → Status** shows single sign-on as configured.

4. Decide who may sign in:
   - By default, only people who were invited (or already have an account)
     can sign in through the provider. The first sign-in links the account
     when the provider confirms the same email address.
   - With `OIDC_AUTO_CREATE_USERS=true`, everyone the provider lets through
     gets a **viewer** account at their first sign-in. Restrict access to the
     CRM in the identity provider when you use this.

5. Optional: after every administrator has signed in through the provider
   once, set `DISABLE_PASSWORD_LOGIN=true` to hide the password form.

What people see, and how it works with two-factor authentication:
[Users and access](users-and-access.md#single-sign-on).

## Backups and restore

**The database is everything.** The CRM keeps no files on disk: records,
email logs, settings, job queue and audit log are all in PostgreSQL. Back up:

1. the database, with `pg_dump`, at least daily;
2. `.env`, or at least `AUTH_SECRET` and `ENCRYPTION_KEY`. Without them a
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

1. Read the release notes of every
   [release](https://github.com/meldgrove/crm/releases) since yours for steps
   that need your attention.
2. Make a backup (see above).
3. Take the steps, then install the new release:
   - **Coolify:** change `CRM_VERSION` in the resource's environment
     variables and redeploy. Coolify reads `compose.yaml` from `stable`,
     which is at the newest release.
   - **Debian:** in `/srv/crm`, run `git pull` (the newest release's
     `compose.yaml`), change `CRM_VERSION` in `.env`, and run
     `docker compose up -d --pull always`. With automatic updates set up,
     run `git pull` and choose **Install anyway…** in the update button
     instead (see [Automatic updates](#automatic-updates)).

The deployment pulls the new image, runs `migrate`, and replaces `app` when
the migration succeeded. If the migration fails, the new version does not
start; see the log of `migrate` (on Debian: `docker compose logs migrate`).

Expect a short interruption while the container is replaced. With separate
web and worker services, all of them are replaced in the same step; don't
run old and new versions side by side for long.

Patch releases bring the security fixes of the Node.js base image. Images you
build yourself need `docker build --pull` regularly instead.

## Automatic updates

`compose.yaml` includes the `updater` service of
[Meldgrove Updater](https://github.com/meldgrove/updater). Once an hour it
checks for new versions, installs them, and tells administrators about them
in the CRM. Until it is set up [on Coolify](#on-coolify) or
[on Debian](#on-debian), it installs nothing, but the CRM still shows new
releases.

There are two channels:

- **Stable** (default): releases. A release of the series that runs, such
  as 0.1.4 after 0.1.3, needs no action and installs three days after it
  came out. A release that needs upgrade steps starts a new series (0.2.0):
  the CRM shows it, but it never installs on its own; that is an
  [upgrade](#upgrades).
- **Preview**: every change on `main` as soon as its checks pass, days or
  weeks before a release, and every release. Previews install at the next
  check, without waiting. New features first, and now and then a new bug.
  Previews have no release notes.

Switching from Preview back to Stable installs nothing and never goes back
to an older version: the CRM keeps the preview until a release is newer, as
a database that a newer version migrated may not work with an older one.

**Update button.** Administrators see an update button in the header, next
to the notifications. It shows when an update is available, with its changes
and release notes; a click on it checks right away. **Install now** installs
an update at once, without waiting for the three days: the CRM restarts, and
the page reloads when it is back. If an installation fails, the button says
why, and the version before keeps running. With automatic updates off on
the server, it still shows new releases, but nothing installs from the CRM.
**Administration → Settings →
Updates** shows the installed version and when updates install, and
switches the channel (on Debian; on Coolify the image tag decides). The CRM
reaches the updater at `UPDATER_URL`, `http://updater:8080` in
`compose.yaml`; the updater's API has no authentication, so never publish
its port.

1. Schedule backups (see above): migrations run without anyone watching.
2. While the image is private, set `UPDATE_REGISTRY_USERNAME` and
   `UPDATE_REGISTRY_PASSWORD` (a GitHub user and a token with
   `read:packages`), so that the updater can read the image tags.
3. Set it up [on Coolify](#on-coolify) or [on Debian](#on-debian).

After the first automatic update, check that it arrived: the update button
and Administration → Status show the version.

A release installs three days after it came out, so that a faulty one can be
replaced before it reaches your server. `UPDATE_COOLDOWN` changes the time:
`0` installs within the hour, `7d` waits a week. Security fixes wait as well;
choose **Install now** to install a release at once. The CRM stops for a
moment while an update installs: `UPDATE_WINDOW`, such as `02:00-05:00` in
the time zone `TZ`, keeps automatic installations out of working hours.

### On Coolify

Coolify pulls the images whenever it deploys. The tag in `CRM_VERSION`
decides what installs, so the channel setting in the CRM is locked:

- a series such as `0.2` (from 1.0.0 the major version, such as `1`):
  every release of that series. A release with upgrade steps starts the next
  series; moving to it is an [upgrade](#upgrades) by hand;
- `latest`: every release. A release with upgrade steps then installs
  before anyone has taken them; watch the releases on GitHub (Watch →
  Custom → Releases) and take the steps right away;
- `preview`: the Preview channel.

1. Under Settings > Advanced, turn on API Access if it is off.
2. Under Keys & Tokens > API Tokens, create a token with only the `deploy`
   permission; clear `read`. Coolify shows it only once.
3. In the CRM resource, select Webhooks and copy Deploy Webhook.
4. In the resource's environment variables, set `UPDATE_DEPLOY_HOOK_URL` to
   the webhook and `UPDATE_DEPLOY_HOOK_TOKEN` to the token, then redeploy.

The `updater` log then names the tag it watches.

### On Debian

As root in `/srv/crm`, with `UPDATE_DEPLOY_HOOK_URL` empty:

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
([Debian](#debian), step 1).

It installs images, not files: when a release changes `compose.yaml`, its
notes say so; run `git pull` in `/srv/crm`. `docker compose logs updater`
shows the checks, and `journalctl -u meldgrove-updater-crm.service` each
installation. `sh updater-setup.sh remove` switches it off.

**Set up with an earlier updater?** The channels and **Install now** need
the release that brings the update button, the newest `compose.yaml` and the
host setup again. In `/srv/crm`, set `CRM_VERSION` in `.env` to the release
that brings the update button (or a newer one), then:

```sh
git pull
docker compose up -d --pull always
docker compose run --rm -T --pull always updater host-setup > updater-setup.sh && sudo sh updater-setup.sh
```

The second command starts that release of the CRM, not only the new
updater. Until the setup runs again, the updater follows the tag in
`CRM_VERSION` as before, and the settings say that the channel needs it.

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
| Invitations and other emails don't arrive                                                  | No email account and no `SMTP_URL`, or the server refuses them. Check **Administration → Status** (Messages, Recent errors) and use **Send test email** on the email account.                                           |
| Jobs wait and the status page shows a growing wait time                                    | No worker is running. Run a process with `APP_ROLE=all` or `APP_ROLE=worker`.                                                                                                                                           |
| Single sign-on fails with a redirect error at the provider                                 | The redirect URI registered at the provider must be exactly `<APP_URL>/api/auth/callback/oidc`.                                                                                                                         |
| The single sign-on button does nothing or shows an error                                   | The CRM can't read the provider's discovery document. Check `OIDC_ISSUER` and the logs for a discovery error.                                                                                                           |
| The update button says "No update service"                                                 | The CRM can't reach the `updater` service at `UPDATER_URL`. Check `docker compose ps updater` and its log; `compose.yaml` from an older release has no `updater` 0.2 (run `git pull`).                                  |
| Passkeys stopped working                                                                   | Passkeys belong to the host name of `APP_URL`. After a change of host name, people add their passkeys again.                                                                                                            |
| Everyone was signed out and two-factor codes are refused                                   | `AUTH_SECRET` changed. Put back the previous value.                                                                                                                                                                     |
| Email account passwords or webhook deliveries fail after a move                            | `ENCRYPTION_KEY` changed. Put back the previous value, or re-enter the passwords and rotate the webhook secrets.                                                                                                        |
