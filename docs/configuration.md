# Configuration

The CRM reads its configuration from environment variables when a process
starts. The source of truth is `apps/server/src/config.ts`; this page lists
every variable it reads, plus the few that other parts of the code read
directly.

Organization settings such as the organization name, brand color or the
two-factor requirement are not environment variables. Administrators change
them in the app under **Administration → Settings**, and they apply at once
(see [Administration](administration.md#organization-settings)).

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
[Variables that compose.yaml does not pass](#variables-that-composeyaml-does-not-pass).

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

- **Without the original `ENCRYPTION_KEY`**, stored SMTP and IMAP passwords
  and webhook signing secrets can't be decrypted. Re-enter every email
  account password and rotate every webhook secret.
- **Without the original `AUTH_SECRET`**, or after changing it:
  - everyone is signed out;
  - two-factor authentication stops working for everyone who set it up (an
    administrator has to turn it off for each person, see
    [Users and access](users-and-access.md#two-factor-authentication));
  - links in emails already sent stop working: unsubscribe links, event
    registration confirmation and manage links, mailing tracking links.

  The suppression list doesn't depend on `AUTH_SECRET`: addresses that
  unsubscribed, bounced or complained stay suppressed.

Treat `AUTH_SECRET` as permanent once the CRM is in use. There is no
rotation procedure for either value.

## Core

| Variable            | Default                 | Read by | In compose.yaml  | What it does                                                                                                                                                                                                                                                                                                                                         |
| ------------------- | ----------------------- | ------- | ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NODE_ENV`          | `development`           | all     | set by the image | `development`, `test` or `production`. The Docker image sets `production`. Set it yourself when you run the build without Docker: in `development` the example `AUTH_SECRET` is accepted and `http://` webhook URLs are allowed.                                                                                                                     |
| `APP_ROLE`          | `all`                   | all     | yes (command)    | What the process runs: `all` (web server and worker), `web`, `worker`, or `migrate` (apply migrations, then exit). In Docker the container command sets it (`all`, `web`, `worker` or `migrate`).                                                                                                                                                    |
| `APP_URL`           | `http://localhost:3000` | all     | yes (required)   | The address people use for the staff app, for example `https://crm.example.org`, without a path. It must match the address in the browser exactly. Used for links in emails, the allowed origin of browser requests, secure cookies (when it starts with `https://`), passkeys (bound to its host name), the OpenAPI server address and Message-IDs. |
| `APP_NAME`          | `Meldgrove CRM`         | all     | yes              | Up to 100 characters. Shown in authenticator apps (two-factor), passkey prompts, the API document title, calendar files and the webhook `User-Agent`; the sender name of system mail when `MAIL_FROM` has none; and the organization name until the first-run setup sets one.                                                                        |
| `PORT`              | `3000`                  | web     | set by the image | The port the web server listens on.                                                                                                                                                                                                                                                                                                                  |
| `HOST`              | `0.0.0.0`               | web     | set by the image | The address the web server binds to. Use `127.0.0.1` to accept only local connections when you run without Docker.                                                                                                                                                                                                                                   |
| `DEFAULT_LOCALE`    | `en`                    | all     | yes              | `en` or `de`. The default of the organization's default language (Administration → Settings), and the language of public pages and emails when nothing else decides.                                                                                                                                                                                 |
| `DEFAULT_TIME_ZONE` | `UTC`                   | all     | yes              | A time zone name such as `Europe/Amsterdam`. The default of the organization's default time zone (Administration → Settings).                                                                                                                                                                                                                        |

`DEFAULT_LOCALE` and `DEFAULT_TIME_ZONE` only provide defaults. Once an
administrator saves the settings page, the stored settings win.

## Database

| Variable             | Default | Read by     | In compose.yaml | What it does                                                                                                                                                                                                                                                                 |
| -------------------- | ------- | ----------- | --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`       | none    | all         | yes (required)  | `postgres://user:password@host:5432/database`. Encode special characters in the password (`@` as `%40`, `/` as `%2F`, …). Add `?sslmode=require` to connect over TLS. The user must own the database (see [Deployment](deployment.md#requirements)).                         |
| `DATABASE_POOL_SIZE` | `10`    | all         | no              | Connections each process may open (1–200). The total of all processes must stay below the server's `max_connections`. With `APP_ROLE=all` the web server and the worker share one pool; keep it larger than `WORKER_CONCURRENCY`.                                            |
| `RUN_MIGRATIONS`     | `false` | web, worker | no              | Apply database migrations before the process starts. Useful when you run a single container and no separate migration step. Several processes may do it at once: a database lock makes them wait for each other. Not needed with `compose.yaml`, which runs `migrate` first. |

## Security

| Variable                   | Default          | Read by | In compose.yaml | What it does                                                                                                                                                                                                                                                                                                             |
| -------------------------- | ---------------- | ------- | --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `SETUP_TOKEN`              | unset            | web     | yes             | At least 16 characters. When set, the first-run setup asks for this value, so nobody who finds a new installation first can claim it. Not needed after setup.                                                                                                                                                            |
| `AUTH_SECRET`              | none             | all     | yes (required)  | At least 32 characters. Signs sessions, cookies and links, and encrypts two-factor secrets. See [above](#generating-auth_secret-and-encryption_key).                                                                                                                                                                     |
| `ENCRYPTION_KEY`           | none             | all     | yes (required)  | 32 bytes, base64-encoded. Encrypts SMTP and IMAP passwords and webhook signing secrets (AES-256-GCM).                                                                                                                                                                                                                    |
| `TRUST_PROXY`              | `false`          | web     | yes, `true`     | How many reverse proxies in front of the CRM add to `X-Forwarded-For`: `true` (one), a number, or `false`. The CRM takes the client address from that many entries from the right of the header, the part your proxies wrote. Without it, all visitors appear with the proxy's address and share one rate-limit counter. |
| `AUDIT_LOG_RETENTION_DAYS` | unset (keep all) | worker  | yes             | Delete audit log entries older than this many days (1–36500), every night at 03:41 UTC. See [Administration](administration.md#audit-log-retention).                                                                                                                                                                     |

`compose.yaml` sets `TRUST_PROXY=true` by default because it publishes the
port on `127.0.0.1` only, so only a reverse proxy on the same machine can
reach it. If you publish the port on a public address, set
`TRUST_PROXY=false`.

## Email

| Variable    | Default                                        | Read by | In compose.yaml | What it does                                                                                                                                                                                                                                                                                                               |
| ----------- | ---------------------------------------------- | ------- | --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SMTP_URL`  | unset                                          | all     | yes             | Fallback SMTP server, used when no email account applies to a message: invitations and password links before an account exists, and any other mail when no default account is set. `smtps://user:password@smtp.example.org:465` (TLS) or `smtp://user:password@smtp.example.org:587` (STARTTLS when the server offers it). |
| `MAIL_FROM` | `no-reply@<host of APP_URL>`, named `APP_NAME` | all     | yes             | Sender of mail sent through `SMTP_URL`: `Meldgrove CRM <crm@example.org>` or a bare address.                                                                                                                                                                                                                               |

Without an email account and without `SMTP_URL`, the CRM cannot send
anything, not even invitations. Email accounts (SMTP for sending, IMAP for
logging) are set up in the app; see [Email](email.md#email-accounts).

## Single sign-on

Optional sign-in with an OpenID Connect identity provider. Set the first
three variables together, or none of them. Setup steps:
[Deployment](deployment.md#single-sign-on).

| Variable                 | Default                | Read by | In compose.yaml | What it does                                                                                                                                                         |
| ------------------------ | ---------------------- | ------- | --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `OIDC_ISSUER`            | unset                  | web     | yes             | The issuer URL of the provider. The CRM reads `<OIDC_ISSUER>/.well-known/openid-configuration`.                                                                      |
| `OIDC_CLIENT_ID`         | unset                  | web     | yes             | The client id the provider issued for the CRM.                                                                                                                       |
| `OIDC_CLIENT_SECRET`     | unset                  | web     | yes             | The client secret.                                                                                                                                                   |
| `OIDC_PROVIDER_NAME`     | `Single sign-on`       | web     | yes             | The name on the sign-in button ("Continue with …") and in invitation emails.                                                                                         |
| `OIDC_SCOPES`            | `openid email profile` | web     | no              | Scopes to request, separated by spaces.                                                                                                                              |
| `OIDC_AUTO_CREATE_USERS` | `false`                | web     | yes             | Create a **viewer** account when an unknown person signs in through the provider. Otherwise only invited people can sign in.                                         |
| `DISABLE_PASSWORD_LOGIN` | `false`                | web     | yes             | Hide the password form; people sign in only through the provider. Turn it on only after single sign-on works for every administrator, or nobody can sign in anymore. |

## Public site

Event pages, forms and the pages behind links in emails. See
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

| Variable      | Default               | Read by | In compose.yaml | What it does                                                                                                                                                                                                                                                                                                         |
| ------------- | --------------------- | ------- | --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `UPDATER_URL` | `http://updater:8080` | web     | yes             | The API of the update service, the `updater` of `compose.yaml`, for administrators' update button and the **Updates** settings. Under Docker Compose, empty or unset gives the default; where the CRM reads its environment directly, empty switches them off. Never make that API public: it has no authentication. |

See [Automatic updates](deployment.md#automatic-updates).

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

| Variable                                               | What it does                                                                                                                                                                                                                                                             |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `CRM_VERSION`                                          | Required. The tag of `ghcr.io/meldgrove/crm` to run: a release such as `0.1.0`, a tag that moves such as `0.1`, `latest` or `preview`, or `local` for an image you built. On a Debian server set up for automatic updates, the server writes the installed version here. |
| `UPDATE_DEPLOY_HOOK_URL`                               | The deploy link (Coolify) the `updater` service calls when the tag in `CRM_VERSION` points to a new image. Empty: only a server set up with `updater host-setup` (Debian) installs updates.                                                                              |
| `UPDATE_DEPLOY_HOOK_TOKEN`                             | Bearer token for the deploy link, if it needs one.                                                                                                                                                                                                                       |
| `UPDATE_COOLDOWN`                                      | How long a release must be out before the updater installs it: `3d`, `12h`, `30m`, or a number of seconds. Default `3d`; `0` installs within the hour.                                                                                                                   |
| `UPDATE_WINDOW`                                        | Install only between two times of day, such as `02:00-05:00`, in the time zone `TZ` (default UTC). Empty: at any time.                                                                                                                                                   |
| `PULL_POLICY`                                          | `always` makes Docker Compose pull the images on every start, for automatic updates on a platform that does not pull by itself. Default `missing`: pull only an image that is not there.                                                                                 |
| `UPDATE_REGISTRY_USERNAME`, `UPDATE_REGISTRY_PASSWORD` | Only while the image is private: a GitHub user and a token with `read:packages`, for the updater to read the tag.                                                                                                                                                        |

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
