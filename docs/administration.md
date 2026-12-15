# Administration

This guide is for administrators: the organization's settings, the status
page, updates and how long the audit log keeps entries. For people, teams,
sign-in and the audit log itself, see [Users and access](users-and-access.md).

## Organization settings

**Administration → Settings** holds the organization-wide settings. Change any of
them and choose **Save settings**; **Discard changes** goes back to the saved
values. Every save is recorded in the audit log (**Settings changed**) with
the old and new values.

| Setting                            | What it does                                                                                                                                                     |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Organization name                  | Shown in the app, on public pages and in emails.                                                                                                                 |
| Default time zone                  | For new people (until they choose their own) and for public pages and emails. Search the list by city or region.                                                 |
| Default currency                   | Three-letter code (EUR, USD, …) for new deals and amounts.                                                                                                       |
| Default language                   | English or German; for new people and for public pages and emails.                                                                                               |
| Brand color                        | Buttons and accents of public pages and emails, as `#rrggbb`. The preview shows a button in that color.                                                          |
| Logo URL                           | An `https://` image shown in the header of public pages. Leave empty for none.                                                                                   |
| Privacy policy URL                 | Linked from public forms.                                                                                                                                        |
| Email signature                    | HTML added to emails sent from the CRM. The preview shows how it looks; scripts, forms, event handlers and `javascript:` links are removed when you save.        |
| Create contacts from logged emails | Unknown recipients of logged emails become contacts to review.                                                                                                   |
| Require two-factor authentication  | People who sign in with a password must set up an authenticator app before they continue. See [Users and access](users-and-access.md#two-factor-authentication). |

People change their own language, date and number formats, time zone and
appearance in **Account settings → Preferences**. Their choices apply only to
what they see; public pages, emails, exports and the API keep the standard
formats.

The same settings are available to administrators through the REST API:
`GET /api/v1/settings` returns every setting with its default, and
`PUT /api/v1/settings` changes only the keys you send. Unknown keys and
invalid values are rejected (422) without changing anything. API keys can't
use these endpoints. On the server, `cli settings apply organization` takes
the same body
([Deployment](deployment.md#settings-from-the-command-line)).

## Status page

**Administration → Status** shows the health of the installation. It refreshes every
15 seconds while the page is visible. **Pause auto-refresh** holds the
current view; **Refresh now** checks right away, also while paused. When a
refresh fails, the page keeps the last data under a warning that says how
old it is.

- **Database:** whether it answers, the round-trip time of a simple query,
  and how many migrations are applied.
- **Background jobs:** jobs waiting, running and failed (out of attempts),
  and how long the oldest due job has been waiting. A growing wait means the
  worker is not running or can't keep up: check that a process runs with
  `APP_ROLE=all` or `APP_ROLE=worker`.
- **Jobs by task:** the same counts per task.
- **Schedules:** recurring tasks with their schedule (UTC) and when each last
  ran. "Not run yet" right after installation is normal.
- **Recent errors:** the last errors of background jobs with the number of
  attempts. **Retrying** jobs run again with increasing delays; **Gave up**
  jobs need attention (for example a mail server that rejects messages).
- **Messages:** transactional emails waiting, failed or not confirmed by the
  mail server (invitations, password
  links, confirmations), incoming emails that failed, and webhook deliveries
  waiting or failed.
- **Configuration:** the version of a release image ("Not set" for an image
  built from source, see [`APP_VERSION`](configuration.md#error-reports)),
  the application and public addresses, the process role, whether single
  sign-on, password sign-in, and the [system email](email.md#system-email)'s
  server and sender are set, whether a trusted proxy is configured, and the audit log retention.
  Secrets are never shown, only whether a setting is present.

The same data is available as `GET /api/v1/status` for monitoring by an
administrator session. For unattended health checks use `/-/livez` and
`/-/readyz`, which need no sign-in (see
[Deployment](deployment.md#health-checks)).

## Updates

Superadmins see an update button in the header, next to the
notifications. It shows the state of updates:

| Button                    | Means                                                                                                                                                                                                                                                                  |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Circular arrows (grey)    | The tooltip says which: up to date (with the version; a click checks for updates now), automatic updates are off on this server, or no update service (see [Deployment](deployment.md#automatic-updates)).                                                             |
| Download arrow with a dot | An update is available. A click shows its changes, the release notes, when it installs by itself, and **Install now** (not while automatic updates are off on this server).                                                                                            |
| Dot in amber              | A release that needs upgrade steps on the server, which never installs by itself. Take the steps from its release notes first; **Install anyway…** then installs it. Where the image tag set on the platform decides, take the steps and change the tag there instead. |
| Spinning circle           | An update installs. The CRM restarts, and the page reloads when it is back. After 15 minutes the popup says to check the server; **Stop waiting** stops following it.                                                                                                  |
| Red warning               | An installation failed: the popup says why, and the version before keeps running. **Try again** installs it again. Once a newer version is offered, the button shows that one, with the failure as a line.                                                             |

**Install now** asks first: the CRM is unavailable for a moment while it
restarts, and database changes run automatically.

**Administration → Settings → Updates** shows the installed version, when
updates install by themselves and the last check (**Check now** checks
again), and chooses the channel:

- **Stable** (recommended): releases. Updates that need no action install
  automatically after a few days (three by default).
- **Preview**: every change on `main` as soon as its checks pass, before it
  is released. New features first, and now and then a new bug. Previews
  have no release notes.

Choose one and **Save channel**; a newer preview then shows up in the
update button at once. Switching back to Stable keeps the version that runs
until a release is newer. Where the server's platform decides the channel,
the setting is locked and says why. Installations and channel changes
appear in the audit log (**Update requested**, **Update channel changed**).

While the update service takes requests without a token, the settings say
so (updater 0.2.4 and later). Whoever runs the server sets `UPDATER_TOKEN`:
see [Protect the update service](deployment.md#protect-the-update-service).

## Automatic cleanup

[Contact and message retention](guide/data-quality.md#automatic-cleanup) is off by default. Configure it under Settings. It runs separately from audit log retention.

## Audit log retention

By default the audit log keeps every entry. To delete old entries, set
`AUDIT_LOG_RETENTION_DAYS` to a number of days (1 or more) and restart (see
[Configuration](configuration.md#security)). A
background task runs every night (03:41 UTC) and deletes entries older than
that, in batches. Leave the variable empty to keep everything.

Retention affects everything that reads the audit log: the **Audit log**
page, security events such as sign-ins, and the **History** of records.
Agree on a period with whoever is responsible for your data before turning
it on; 180 days or more is a common choice for sign-in history. Deleted
entries can't be restored.

The status page shows the retention in effect.
