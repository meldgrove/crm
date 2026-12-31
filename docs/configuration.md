# Configuration

The CRM reads its configuration from environment variables when a process
starts. The source of truth is `apps/server/src/config.ts`; this page lists
every variable it reads, plus the few that other parts of the code read
directly.

Settings of the organization are not environment variables: its name, brand
color and sign-in rules, the mail servers, webhooks and API keys. They are in
the database and apply at once. Administrators change them in the app
(see [Administration](administration.md#organization-settings)); operators
can also use the
[operator command](deployment.md#settings-from-the-command-line).

## How variables are read

- Every process (web, worker and migrate) validates the **whole**
  configuration at start. Set the required variables for every process, the
  `migrate` one included. An invalid value stops the process with a message
  such as:

  ```
  Invalid configuration:
    ENCRYPTION_KEY: Must be 32 bytes, base64-encoded
  ```

- An empty value counts as unset, so `OIDC_ISSUER=` is the same as leaving
  the variable out. The one exception is `UPDATER_URL` where the CRM reads
  its environment directly (without Docker, or in development): there empty
  switches the update button off. Under Docker Compose, `compose.yaml` passes
  the default for an empty `UPDATER_URL`.
- Yes/no variables (`TRUST_PROXY`, `RUN_MIGRATIONS`, …) accept `true`, `1`,
  `yes` or `on` for yes; anything else means no.
- Values are read once. **Every change needs a restart** of the processes
  that read the variable (the "Read by" column below). With Docker Compose,
  `docker compose up -d` recreates the containers whose environment changed.
- In development, `npm run dev` and `npm run db:migrate` read `.env.local` in
  the repository root. The production build does not read any file: pass the
  variables through the environment (Docker Compose reads `.env` next to
  `compose.yaml`; without Docker use `node --env-file=.env …`).

**Read by** names the processes that use a variable: _web_ (the web server),
_worker_ (the background worker), _migrate_ (the migration run), or _all_. A
process with `APP_ROLE=all` is both web and worker.

**In compose.yaml** says whether the production `compose.yaml` passes the
variable to the containers. To set a variable marked "no", see
[Variables that compose.yaml does not pass](#variables-in-docker-compose).

## Required variables

Three variables have no default, and the CRM does not start without them:
`DATABASE_URL`, `AUTH_SECRET` and `ENCRYPTION_KEY`. Set `APP_URL` too in
every real installation: its default, `http://localhost:3000`, only suits a
quick local try. `compose.yaml` refuses to start without all four.

## Generating AUTH_SECRET and ENCRYPTION_KEY

Generate each value separately, with 32 random bytes in base64:

```sh
node -p "require('node:crypto').randomBytes(32).toString('base64')"
```

Without Node.js on the machine, run the same command in the Node.js image:

```sh
docker run --rm node:26-bookworm-slim node -p "require('node:crypto').randomBytes(32).toString('base64')"
```

The result has 44 characters and serves for both variables. Never use the
values from `.env.example` outside development: with `NODE_ENV=production`
the CRM refuses to start with the example `AUTH_SECRET`.

Store both values in your password manager or secret store, and keep them
with your backups (but not in the same place as the database dumps). A
database restored without them is only partly usable:

- **Without the original `ENCRYPTION_KEY`**, stored SMTP and IMAP passwords,
  the system email's SMTP URL, and webhook URLs and signing secrets can't be
  decrypted. Re-enter every email account password, the SMTP URL and every
  webhook URL, and rotate every webhook secret. Messages that go through the
  system email wait until its URL is entered again.
- **Without the original `AUTH_SECRET`**, or after changing it:
  - everyone is signed out;
  - two-factor authentication stops working for everyone who set it up (an
    administrator has to turn it off for each person, see
    [Users and access](users-and-access.md#two-factor-authentication));
  - links in emails already sent stop working: unsubscribe links and mailing tracking links.

  The suppression list doesn't depend on `AUTH_SECRET`: addresses that
  unsubscribed, bounced or complained stay suppressed.

Treat `AUTH_SECRET` as permanent once the CRM is in use. There is no
rotation procedure for it.

## Changing ENCRYPTION_KEY

`ENCRYPTION_KEY` takes several keys, separated by commas. The first one
encrypts, all of them decrypt.

1. Create a key: `openssl rand -base64 32`.
2. Set `ENCRYPTION_KEY=<new>,<old>` in `.env` and run `docker compose up -d`.
   `docker compose restart` would keep the old value.
3. Run `docker compose run --rm -T migrate cli rotate-secrets`. It encrypts
   every stored credential again. Repeat it until it reports
   `Encrypted again: 0` and nothing else to do.
4. Set `ENCRYPTION_KEY=<new>` and run `docker compose up -d` again. Keep the old
   key for as long as you keep backups made with it.

Links in event emails are signed with the first key and accepted with all of
them. Once the old key is gone, links in earlier emails stop working: keep it
until those events are over.

The command names what cannot be read: enter that password or URL again, or rotate that
webhook secret. Until
then, keep the old key.

A value in `sessions` belongs to one sign-in and cannot be entered again: it
goes away when that person signs out or the session ends.

Stored credentials name the format they were encrypted in
(`apps/server/src/core/envelope.ts`). When a release changes the algorithm,
its notes say so; the same command then moves the stored credentials to it.

## Core

| Variable            | Default                 | Read by | In compose.yaml  | What it does                                                                                                                                                                                                                                                                                                                                         |
| ------------------- | ----------------------- | ------- | ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NODE_ENV`          | `development`           | all     | set by the image | `development`, `test` or `production`. The Docker image sets `production`. Set it yourself when you run the build without Docker: in `development` the example `AUTH_SECRET` is accepted and `http://` webhook URLs are allowed.                                                                                                                     |
| `APP_ROLE`          | `all`                   | all     | yes (command)    | What the process runs: `all` (web server and worker), `web`, `worker`, or `migrate` (apply migrations, then exit). In Docker the container command sets it (`all`, `web`, `worker` or `migrate`).                                                                                                                                                    |
| `APP_URL`           | `http://localhost:3000` | all     | yes (required)   | The address people use for the staff app, for example `https://crm.example.org`, without a path. It must match the address in the browser exactly. Used for links in emails, the allowed origin of browser requests, secure cookies (when it starts with `https://`), passkeys (bound to its host name), the OpenAPI server address and Message-IDs. |
| `HUB_ORIGIN`        | none                    | web     | yes              | Exact HTTPS origin of the one [Hub installation](hub.md) allowed to request [app switching](app-switching.md) or personal contact lookup, e.g. `https://hub.example.org`. Leave empty to disable it. When enabled, `APP_URL` must also use an HTTPS origin. Local development allows HTTP on a loopback address for CRM.                             |
| `APP_NAME`          | `Meldgrove CRM`         | all     | yes              | Up to 100 characters. Shown in authenticator apps (two-factor), passkey prompts, the API document title, calendar files and the webhook `User-Agent`; the sender name of the [system email](email.md#system-email) when none is set; and the organization name until an administrator changes it.                                                    |
| `PORT`              | `3000`                  | web     | set by the image | The port the web server listens on.                                                                                                                                                                                                                                                                                                                  |
| `HOST`              | `0.0.0.0`               | web     | set by the image | The address the web server binds to. Use `127.0.0.1` to accept only local connections when you run without Docker.                                                                                                                                                                                                                                   |
| `DEFAULT_LOCALE`    | `en`                    | all     | yes              | `en` or `de`. The default of the organization's default language (Administration → Settings), and the language of public pages and emails when nothing else decides.                                                                                                                                                                                 |
| `DEFAULT_TIME_ZONE` | `UTC`                   | all     | yes              | A time zone name such as `Europe/Amsterdam`. The default of the organization's default time zone (Administration → Settings).                                                                                                                                                                                                                        |

`DEFAULT_LOCALE` and `DEFAULT_TIME_ZONE` only provide defaults. Once an
administrator saves the settings page, the stored settings win.

## Database

| Variable             | Default | Read by     | In compose.yaml | What it does                                                                                                                                                                                                                                                                                              |
| -------------------- | ------- | ----------- | --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`       | none    | all         | yes (required)  | `postgres://user:password@host:5432/database`. Encode special characters in the password (`@` as `%40`, `/` as `%2F`, …). Add `?sslmode=require` to connect over TLS. The user must own the database (see [Deployment](deployment.md#requirements)).                                                      |
| `DATABASE_POOL_SIZE` | `10`    | all         | no              | Connections each process may open (1–200). The total of all processes must stay below the server's `max_connections`. With `APP_ROLE=all` the web server and the worker share one pool; keep it larger than `WORKER_CONCURRENCY`. A request that gets no connection within 10 seconds ends with an error. |
| `RUN_MIGRATIONS`     | `false` | web, worker | no              | Apply database migrations before the process starts. Useful when you run a single container and no separate migration step. Several processes may do it at once: a database lock makes them wait for each other. Not needed with `compose.yaml`, which runs `migrate` first.                              |

## Security

| Variable                   | Default          | Read by | In compose.yaml | What it does                                                                                                                                                                                                                                                                                                             |
| -------------------------- | ---------------- | ------- | --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `SETUP_TOKEN`              | unset            | web     | yes             | Legacy setup only. Never enables first-run setup on a new installation.                                                                                                                                                                                                                                                  |
| `AUTH_SECRET`              | none             | all     | yes (required)  | At least 32 characters. Signs sessions, cookies and links, and encrypts two-factor secrets. See [above](#generating-auth_secret-and-encryption_key).                                                                                                                                                                     |
| `ENCRYPTION_KEY`           | none             | all     | yes (required)  | 32 bytes, base64-encoded; several separated by commas while [changing it](#changing-encryption_key). Encrypts SMTP and IMAP passwords, the system email's SMTP URL, webhook URLs and signing secrets, and native IAM logout hints (AES-256-GCM).                                                                         |
| `TRUST_PROXY`              | `false`          | web     | yes, `true`     | How many reverse proxies in front of the CRM add to `X-Forwarded-For`: `true` (one), a number, or `false`. The CRM takes the client address from that many entries from the right of the header, the part your proxies wrote. Without it, all visitors appear with the proxy's address and share one rate-limit counter. |
| `AUDIT_LOG_RETENTION_DAYS` | unset (keep all) | worker  | yes             | Delete audit log entries older than this many days (1–36500), every night at 03:41 UTC. See [Administration](administration.md#audit-log-retention).                                                                                                                                                                     |

`compose.yaml` sets `TRUST_PROXY=true` by default because it publishes the
port on `127.0.0.1` only, so only a reverse proxy on the same machine can
reach it. If you publish the port on a public address, set
`TRUST_PROXY=false`.

## Email

No variables. Mail servers are set under **Administration → Email accounts**
or with the [operator command](deployment.md#settings-from-the-command-line):
[email accounts](email.md#email-accounts), and the
[system email](email.md#system-email) for messages no account applies to.
`SMTP_URL` and `MAIL_FROM` of earlier versions are no longer read
([Upgrades](deployment.md#upgrades)).

## Single sign-on

New staff installations require a provider and a reviewed
[staff mapping](staff-identity.md). Set the first three variables together
for every process. Without them public pages remain available.

| Variable                 | Default                | Read by | In compose.yaml | What it does                                                                                                     |
| ------------------------ | ---------------------- | ------- | --------------- | ---------------------------------------------------------------------------------------------------------------- |
| `OIDC_ISSUER`            | unset                  | web     | yes             | The issuer URL of the provider. The CRM reads `<OIDC_ISSUER>/.well-known/openid-configuration`.                  |
| `OIDC_CLIENT_ID`         | unset                  | web     | yes             | The client id the provider issued for the CRM.                                                                   |
| `OIDC_CLIENT_SECRET`     | unset                  | web     | yes             | The client secret.                                                                                               |
| `IAM_ORIGIN`             | unset                  | all     | yes             | HTTPS IAM origin for bundled ZITADEL or the isolated local pilot.                                                |
| `IAM_ZITADEL_TOKEN`      | unset                  | all     | yes             | Dedicated 32-byte hex secret for IAM access checks. Requires `IAM_NATIVE=1` and `IAM_ORIGIN`.                    |
| `IAM_BUNDLED`            | `0`                    | all     | yes             | Enable [bundled ZITADEL](staff-identity.md#bundled-zitadel) on a fresh install or offline transfer.              |
| `IAM_NATIVE`             | `0`                    | all     | yes             | Set to `1` for [Meldgrove IAM passkeys](staff-identity.md#meldgrove-iam-passkeys). Also used by bundled ZITADEL. |
| `OIDC_PROVIDER_NAME`     | `Single sign-on`       | web     | yes             | The name on the sign-in button ("Continue with …") and in invitation emails.                                     |
| `OIDC_SCOPES`            | `openid email profile` | web     | no              | External provider scopes. Native IAM requests `openid profile email` plus `groups` unless using ZITADEL.         |
| `DISABLE_PASSWORD_LOGIN` | `false`                | web     | yes             | Disable the legacy password path during migration. OIDC policies always block it.                                |

## Public site

Forms and the pages behind links in emails. See
[Public pages](public-pages.md).

| Variable                    | Default   | Read by | In compose.yaml | What it does                                                                                                                                                                                                 |
| --------------------------- | --------- | ------- | --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `PUBLIC_URL`                | `APP_URL` | all     | yes             | A separate address for public pages and the links in emails, for example `https://forms.example.org`. It must reach the same application. Requests from this origin are also allowed to send form posts.     |
| `PUBLIC_CAPTCHA_DIFFICULTY` | `250000`  | web     | no              | Work of the forms' security check: the largest number a browser may have to try (half on average), 1000 to 50000000. Raise it when spam gets through; lower it when visitors with old devices wait too long. |

## Webhooks and API

| Variable                         | Default | Read by     | In compose.yaml | What it does                                                                                                                                                                                 |
| -------------------------------- | ------- | ----------- | --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `API_RATE_LIMIT_PER_MINUTE`      | `600`   | web         | no              | Requests per minute per API key on `/api/v1` (0 turns the limit off). The MCP endpoint counts its own messages against a separate allowance of the same size. See [API](api.md#rate-limits). |
| `WEBHOOK_ALLOW_HTTP`             | `false` | web, worker | no              | Allow `http://` webhook URLs. Always allowed when `NODE_ENV` is `development`.                                                                                                               |
| `WEBHOOK_ALLOW_PRIVATE_NETWORKS` | `false` | web, worker | no              | Allow webhook deliveries to private, loopback and link-local addresses. See [Webhooks](webhooks.md#network-rules).                                                                           |

## Background worker

| Variable                | Default | Read by | In compose.yaml | What it does                                                                                                                                                                             |
| ----------------------- | ------- | ------- | --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `WORKER_CONCURRENCY`    | `5`     | worker  | no              | Jobs one worker process runs at the same time (1–50).                                                                                                                                    |
| `WORKER_HEARTBEAT_FILE` | unset   | worker  | no              | A file path, for example `/tmp/worker-heartbeat`. The worker writes the current time to it every 30 seconds, for container health checks. See [Deployment](deployment.md#health-checks). |
| `BACKUP_MAX_AGE_HOURS`  | unset   | web     | no              | Alert if no successful backup was reported in this many hours (1–8760). Only enable with the [backup success command](deployment.md#operational-alerts).                                 |

## Logging

| Variable    | Default | Read by | In compose.yaml | What it does                                                                                            |
| ----------- | ------- | ------- | --------------- | ------------------------------------------------------------------------------------------------------- |
| `LOG_LEVEL` | `info`  | all     | yes             | `fatal`, `error`, `warn`, `info`, `debug`, `trace` or `silent`. Logs are JSON lines on standard output. |

## Error reports

The CRM can send error reports to [Sentry](https://sentry.io) or a compatible
service. Without `SENTRY_DSN` nothing is sent.

| Variable             | Default             | Read by | In compose.yaml  | What it does                                                                                                                                                                                                                                       |
| -------------------- | ------------------- | ------- | ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SENTRY_DSN`         | unset               | all     | yes              | The project's DSN, `https://<key>@<host>/<project>`. Turns error reports on.                                                                                                                                                                       |
| `SENTRY_ENVIRONMENT` | `NODE_ENV`          | all     | yes              | Up to 64 characters, for example `production` or `staging`.                                                                                                                                                                                        |
| `SENTRY_RELEASE`     | `crm@<APP_VERSION>` | all     | yes              | Up to 200 characters: the version in reports, for example the Git commit of the running image.                                                                                                                                                     |
| `APP_VERSION`        | unset               | all     | set by the image | The version of a release image, for example `1.4.0`. Release images set it; don't set it yourself. It names the release in reports (`crm@1.4.0`) unless `SENTRY_RELEASE` is set, and the status page shows it. Images built from source have none. |

What becomes a report:

- On the server: every error the CRM logs at `error` or `fatal` (unexpected
  request errors, failed jobs, …) and crashes. A `LOG_LEVEL` above `error`
  also turns these reports off.
- In the web app: errors that break a page and other uncaught errors. The
  server passes the settings to the web app, and the browser sends its
  reports straight to the DSN's host, which the Content-Security-Policy then
  allows. Failed API requests are reported by the server, not the browser.

A report keeps the error type, the code locations (file, function, line),
the route pattern (such as `GET /api/v1/contacts/:id`), the process role and
the server's log message with its ids and codes. It never contains error
messages, request data such as addresses, headers, cookies or bodies, people
or IP addresses, local variables, or breadcrumbs: error messages can quote
email addresses and other record data. Outgoing requests, webhooks included,
get no tracing headers. The rules are in
`packages/shared/src/error-reports.ts`.

## Updates

| Variable      | Default               | Read by | In compose.yaml | What it does                                                                                                                                                                                                                                                                            |
| ------------- | --------------------- | ------- | --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `UPDATER_URL` | `http://updater:8080` | web     | yes             | The API of the update service, the `updater` of `compose.yaml`, for superadmins' update button and the **Updates** settings. Under Docker Compose, empty or unset gives the default; where the CRM reads its environment directly, empty switches them off. Never make that API public. |

| `UPDATER_TOKEN` | none | web | yes | Recommended. The token the update service requires: `compose.yaml` passes the same value to `updater` (as `API_TOKEN`), and the CRM sends it with every request. Make one with `openssl rand -hex 32`. Unset: the update service takes requests from anything on the CRM's Docker network, as before, and the **Updates** settings warn (updater 0.2.4 and later). |

See [Automatic updates](deployment.md#automatic-updates) and
[Protect the update service](deployment.md#protect-the-update-service).

## File locations

You need these only for an unusual layout, for example when you package the
build yourself.

| Variable            | Default                                                         | Read by | What it does                                  |
| ------------------- | --------------------------------------------------------------- | ------- | --------------------------------------------- |
| `WEB_DIST_DIR`      | `apps/web/dist`                                                 | web     | The built web app.                            |
| `MIGRATIONS_DIR`    | `apps/server/drizzle`                                           | migrate | The SQL migrations.                           |
| `PUBLIC_ASSETS_DIR` | `apps/server/dist/public-assets` (sources: `src/public/assets`) | web     | Style sheets and scripts of the public pages. |

## Variables in Docker Compose

`compose.yaml` passes every variable in `.env` to the containers and stops
with a message when `DATABASE_URL`, `APP_URL`, `AUTH_SECRET` or
`ENCRYPTION_KEY` is missing. It sets `TRUST_PROXY=true` unless `.env` says
otherwise.

These variables are for `compose.yaml` itself, not for the CRM:

| Variable                                               | What it does                                                                                                                                                                                                                                                      |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CRM_VERSION`                                          | Required. The tag of `ghcr.io/meldgrove/crm` to run: a release such as `0.1.0`, a tag that moves such as `0.1`, `latest` or `preview`, or `local` for an image you built. On a server set up for automatic updates, the server writes the installed version here. |
| `CRM_PORT`                                             | The host port `compose.yaml` publishes the CRM on, on `127.0.0.1` only. Default `3000`.                                                                                                                                                                           |
| `UPDATE_DEPLOY_HOOK_URL`, `UPDATE_DEPLOY_HOOK_TOKEN`   | Coolify only (`compose.coolify.yaml`): the deploy link the `updater` service calls when the tag in `CRM_VERSION` points to a new image, and its bearer token ([Coolify](coolify.md#automatic-updates)).                                                           |
| `UPDATE_COOLDOWN`                                      | How long a release must be out before the updater installs it: `3d`, `12h`, `30m`, or a number of seconds. Default `3d`; `0` installs within the hour.                                                                                                            |
| `UPDATE_WINDOW`                                        | Install only between two times of day, such as `02:00-05:00`, in the time zone `TZ` (default UTC). Empty: at any time.                                                                                                                                            |
| `UPDATE_REGISTRY_USERNAME`, `UPDATE_REGISTRY_PASSWORD` | Only while the image is private: a GitHub user and a token with `read:packages`, for the updater to read the tag.                                                                                                                                                 |

See [Automatic updates](deployment.md#automatic-updates).

## Development and tests only

These variables are read by development tools and tests, never by the
production server.

| Variable            | Default                                       | Read by                                                                         |
| ------------------- | --------------------------------------------- | ------------------------------------------------------------------------------- |
| `TEST_DATABASE_URL` | `postgres://crm:crm@localhost:55433/crm_test` | Server tests. The integration tests drop and recreate this database.            |
| `E2E_BASE_URL`      | `http://localhost:3000`                       | End-to-end tests: the address of the running application (see `e2e/README.md`). |
| `CRM_SERVER_URL`    | `http://localhost:3000`                       | The Vite dev server: where it forwards `/api`, `/public`, `/mcp` and `/-`.      |
| `VITE_PORT`         | `5173`                                        | The Vite dev server's port.                                                     |
| `VITE_CACHE_DIR`    | `node_modules/.vite`                          | The Vite cache, so several dev servers can run at once.                         |
| `CI`                | unset                                         | End-to-end tests: one retry and an HTML report when set.                        |

The integration and end-to-end tests read mail from the local mail catcher of
`compose.dev.yaml` (`http://localhost:8025`); `apps/server/src/email/test-support.ts`
and `e2e/support/` show how to point them elsewhere.
