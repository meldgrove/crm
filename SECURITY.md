# Security policy

The CRM holds personal data about the people an organization works with. We
take reports about its security seriously and are grateful for them.

## Reporting a vulnerability

**Please don't report security problems in public issues, pull requests or
discussions.**

Report them privately through the repository's **Security** tab: choose
**Report a vulnerability** to open a private advisory that only the
maintainers can see. Please include:

- what the problem is and what an attacker could do with it;
- the version or commit you tested;
- the steps to reproduce it, ideally with a minimal example;
- whether the problem needs a particular configuration (for example single
  sign-on, `TRUST_PROXY` or a separate `PUBLIC_URL`).

Use only test installations and invented data. Don't access, change or
delete data that isn't yours, and don't run tests that degrade a service for
others.

The maintainers will confirm that they received the report, keep you
informed while they work on a fix, and credit you in the advisory unless you
prefer otherwise. Please give us a reasonable time to release a fix before
you disclose the problem.

## Supported versions

Security fixes are made on the main branch and go into the next release.
Only the latest release receives them; upgrade to it to get a fix (see
[Upgrades](docs/deployment.md#upgrades)).

## Hardening your installation

The CRM is built to be safe by default, but how you run it matters. Check
these points before you go live and after every change to your setup.

**Secrets**

- Generate `AUTH_SECRET` and `ENCRYPTION_KEY` with 32 random bytes each, as
  described in
  [Configuration](docs/configuration.md#generating-auth_secret-and-encryption_key).
  Never use the values from `.env.example`, and never reuse a value for both.
- Keep both values in a password manager or secret store, and with your
  backups (stored apart from the database dumps). Don't change them once the
  CRM is in use: changing `AUTH_SECRET` signs everyone out, breaks two-factor
  authentication and invalidates links in emails already sent.
- Restrict who can read `.env` on the server (`chmod 600 .env`).
- Whoever can run the operator command (`cli …`) in a container of the CRM can
  change its settings and issue API keys, as an administrator. Pass secrets to
  it only on stdin (see
  [Settings from the command line](docs/deployment.md#settings-from-the-command-line)).

**HTTPS and addresses**

- Serve the CRM only over HTTPS, through a reverse proxy that terminates TLS,
  and set `APP_URL` (and `PUBLIC_URL`, if you use it) to the exact `https://`
  address. Session cookies are marked secure only when `APP_URL` starts with
  `https://`.
- Don't expose port 3000 directly. `compose.yaml` publishes it on
  `127.0.0.1` only.
- If your proxy or CDN caches responses, honor the application's
  `Cache-Control` headers and configure it to bypass caching for `/api/*`,
  `/mcp`, and token-bearing links. Keep full URLs out of proxy access logs
  because paths and query strings can contain invitation or reset tokens.
- Authentication POST requests have a 1 MiB body limit. If your proxy also
  limits request sizes, account for the 12 MiB REST limit and the 4 MiB MCP
  limit when configuring uploads and integrations.
- Set `SETUP_TOKEN`, or create the first administrator right after the
  first start: until an account exists, anyone who reaches the address can
  create it.

**Client addresses**

- Set `TRUST_PROXY` only when every request comes through your reverse
  proxies, and set it to their number (`true` means one). The CRM then reads
  the client address from the entries those proxies added to
  `X-Forwarded-For`. If clients can reach the CRM directly, they can choose
  the address that rate limits and the audit log see.

**People and sign-in**

- Turn on **Require two-factor authentication** in **Administration →
  Settings**. People who sign in only through single sign-on get their second
  factor from the identity provider.
- Give people the lowest role that fits, and deactivate accounts as soon as
  someone leaves. Deactivation ends their sessions at once.
- With single sign-on, leave `OIDC_AUTO_CREATE_USERS` off unless the
  identity provider limits who can reach the CRM.

**API keys, webhooks and AI agents**

- Give each integration and each AI agent its own API key, with the lowest
  role and only the scopes it needs, and share only the records it needs
  with it. Keep the default expiry, and revoke keys that are no longer used.
- Receivers of webhooks must verify the signature and the timestamp of every
  delivery before they trust it (see
  [Verifying deliveries](docs/webhooks.md#verifying-deliveries)).
- Leave `WEBHOOK_ALLOW_PRIVATE_NETWORKS` and `WEBHOOK_ALLOW_HTTP` off unless
  you need them: they let webhooks reach systems inside your network.
- Treat content from outside (emails, form answers) as data an agent may
  misread; review what agents with write access do.

**Data**

- Back up the database daily, encrypt the backups, store them away from the
  server, and test a restore (see
  [Backups and restore](docs/deployment.md#backups-and-restore)).
- Keep the database reachable only from the CRM and your administrators.
  Use a database user that owns only the CRM's database.
- Full exports and CSV exports contain personal data. Store them only where
  your organization allows, and delete them when they are no longer needed.
- Decide how long to keep the audit log (`AUDIT_LOG_RETENTION_DAYS`) with
  whoever is responsible for data protection in your organization.

**Updates**

- Install new releases promptly; they may contain security fixes.
- Set `UPDATER_TOKEN`, so that the update service takes only the CRM's
  requests ([Deployment](docs/deployment.md#protect-the-update-service)).
- Rebuild the image regularly (`docker compose build --pull`) so it picks up
  fixes of the Node.js base image, and keep PostgreSQL, Docker and the
  server's operating system updated.
- If you run from source, keep dependencies at the versions in
  `package-lock.json` (`npm ci`), and check them with `npm audit`.
