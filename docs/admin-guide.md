# Administration guide

This guide is for administrators of the CRM: what to set up after the first
start and where each task lives. It links to the detailed pages instead of
repeating them. Open **Administration** from the user menu or the shield in
the header. The first page is **Users**. The sidebar lists the pages
available to the signed-in administrator. Use **Back to CRM** or
**Close the administration** to return to the previous page.

Running the server itself (Docker, HTTPS, backups, upgrades) is covered in
[Deployment](deployment.md) and [Configuration](configuration.md).

## Modules

Superadmins manage Events, Mailings, Automation and Deals in [module settings](guide/events.md#module-settings). Segments remain available independently.

## First-run setup

The server operator [maps the first administrator](staff-identity.md)
before sign-in. Choose **Continue with …** and sign in at the provider.

Designate a superadmin before configuring integrations, updates or Hub switching.
Open **Administration → Users → Set up your CRM**. The checklist updates as
you configure the organization name, sender, teams, staff access and first
import. Send a test email before inviting colleagues. The checklist only
checks whether a sender is configured.

Work through the following steps for each installation.

1. **Settings**: organization name, default time zone, currency and
   language, brand color, logo and privacy policy (see below).
2. **Email accounts**: at least one default account, so the CRM can send
   invitations, confirmations and mailings.
3. **Teams** for the groups that share records.
4. **Users**: invite your colleagues.
5. **Pipelines** for your deals, and **Properties** for the fields your
   organization needs.
6. **Import & export**: bring in existing contacts and organizations.
7. Optional: require two-factor authentication, set up API keys, webhooks
   or the MCP server for integrations.

## People, roles and teams

**Administration → Users** lists everyone with their role, teams and status.

- **Invite person** creates the account and emails instructions. With an
  external sign-in provider, you can [link a new colleague](users-and-access.md#inviting-people)
  during the invitation. Legacy password invitations expire after seven days.
- Open a person to change their role and teams, send a new invitation, sign
  them out everywhere, turn off their two-factor authentication when they
  lost their phone, or deactivate them when they leave. Deactivating ends
  their sessions at once; their records and history stay.
- The CRM always keeps at least one active administrator, and you can't
  remove your own administrator role.

Choose the lowest role that fits:

| Role          | For                                                                                |
| ------------- | ---------------------------------------------------------------------------------- |
| Viewer        | People who only look things up. They change nothing.                               |
| Member        | Most staff: they create records and work on their own and their teams' ones.       |
| Manager       | Team leads: they manage all records of their teams and send mailings.              |
| Administrator | Manage people, teams, general settings and all records.                            |
| Superadmin    | All administrator rights plus integrations, updates, audit log and record history. |

Only the server operator can [designate superadmins](staff-identity.md#designate-superadmins).
An upgrade never promotes existing administrators.

**Administration → Teams** groups people who work on the same records.
Members of a team edit its records; **leads** manage them (sharing, owner,
deleting). Archive teams you no longer use.

Details, including single sign-on, two-factor authentication, passkeys and
sessions: [Users and access](users-and-access.md).

## Properties

**Administration → Properties** holds the custom fields of contacts,
organizations and deals.

- **New property** adds a field: text, long text, number, currency, date,
  date and time, select, multi-select, checkbox, email, phone or URL. Mark it
  **Required**, **Searchable** (part of search) or shown in lists.
- The **key** of a field and the **values** of its options are permanent;
  labels can change at any time. Fields and options in use are **archived**,
  not deleted, so data, saved views and segments keep working.
- **New group** arranges fields under headings on record pages.
- **Who may change** a field limits changes to some roles or teams, for
  example only the finance team for a "Gift aid" field. **Built-in fields**
  can be restricted the same way.

The rules for changing types, removing options and the effect on views and
segments: [Records](records.md#custom-fields).

Tags need no setup: people create them while they work. To rename, recolor
or delete a tag on every record at once, use the API as a signed-in
administrator (`PATCH /api/v1/tags/{id}`, `DELETE /api/v1/tags/{id}`); see
[Records](records.md#tags).

## Pipelines

**Administration → Pipelines** sets up the stages deals move through: names,
colors, open, won or lost stages, and default win probabilities. Pipelines
with deals can be deactivated but not deleted. See
[Deals and pipelines](guide/deals.md#pipelines-and-stages).

## Email accounts

For superadmins, **Administration → Email accounts** holds the addresses the CRM sends from:

- the SMTP server of each account, with **Send test email**;
- which account is the **default** for the organization or for a team;
- the account's send limit in **Messages per minute**;
- optionally an IMAP mailbox, or an inbound webhook, to **log mail** people
  exchange with contacts in their own mail program;
- the **Suppressions** tab: addresses mailings skip (unsubscribed, bounced,
  complained, or added by hand).

The **System email** below the accounts is the mail server for messages no
account applies to: invitations and password links before the first account
exists, and any other mail while there is no default account. Everything
about sending, logging, sender authentication and unsubscribes:
[Email](email.md).

Email accounts, the system email, settings, webhooks and API keys can also be
set on the server, without a browser: see the
[operator command](deployment.md#settings-from-the-command-line).

## Settings, branding and public pages

**Administration → Settings** holds the organization-wide settings:

- organization name, default time zone, currency and language;
- **brand color**, **logo URL** and **privacy policy URL** for the public
  pages (forms, unsubscribe); the brand color also
  colors the buttons of system emails;
- the **email signature** added to emails sent from the CRM;
- whether logged emails **create contacts** for unknown addresses;
- **Require two-factor authentication** for everyone who signs in with a
  password.

The full list: [Administration](administration.md#organization-settings).
How public pages look, which languages they use and how they keep spam
out: [Public pages](public-pages.md).

## API keys, webhooks and AI agents

- **Administration → API keys** creates keys for integrations and AI agents.
  Each key has a role, scopes and an expiry date, and sees only records
  shared with it. The full key is shown once. See [REST API](api.md).
- **Administration → API** shows a short API reference with examples for
  your server.
- **Administration → Webhooks** sends signed notifications of changes to
  other systems, with a delivery log, retries and redelivery. See
  [Webhooks](webhooks.md).
- AI agents connect to the MCP server with an API key. See [MCP](mcp.md).

Give every integration its own key with only the scopes it needs, and
revoke keys you no longer use.

## Import and export

In **Administration → Import & export**, you can [copy contacts and companies
from HubSpot](guide/import-export.md#importing-from-hubspot), import contacts,
organizations and deals from CSV files, review import results and download
a [full JSON export](guide/import-export.md#full-export).

The full export contains every record's personal data. Store it only where
your organization allows.

## Audit log and history

**Administration → Audit log** lists changes to records and security events
(sign-ins, failed sign-ins, role changes, sharing, API keys, exports,
settings), with filters by category, action, person and date. Record pages
show superadmins a **History** tab built from the same entries. See
[Users and access](users-and-access.md#audit-log).

By default entries are kept forever. The server's
`AUDIT_LOG_RETENTION_DAYS` deletes older ones every night; see
[Administration](administration.md#audit-log-retention).

## Status page

**Administration → Status** shows whether the database and the background
worker are healthy: waiting and failed jobs, schedules, recent errors,
failed emails and webhook deliveries, and the server configuration (without
secrets). Check it when emails don't go out or mailings don't start. See
[Administration](administration.md#status-page).

## Updates

Superadmins see an update button in the header, next to the
notifications. A dot on it means an update is available: click it for the
changes and the release notes, and **Install now** to install it right away.
Otherwise updates install by themselves, if the server is set up for it. See
[Administration](administration.md#updates).
