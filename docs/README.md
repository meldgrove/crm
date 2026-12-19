# Documentation

## Using

For staff who work with the CRM every day.

- [User guide](user-guide.md): signing in, navigation, search, lists and
  saved views, records, the timeline and sharing.
- [Data quality and contact privacy](guide/data-quality.md) covers missing fields, organization merges, personal exports, erasure and automatic cleanup.
- [Records](records.md): who sees what, list filters, saved views, custom
  fields, tags, sharing, search and CSV exports in detail.
- [Organizations](guide/organizations.md): linked contacts, parent and child
  organizations, possible duplicates.
- [Deals and pipelines](guide/deals.md): the board and list, moving deals
  between stages, stage history.
- [Meeting activities and the private appointment archive](guide/meeting-activities.md).
- [Events, invitations and registration](guide/events.md)
- [External attendance imports](attendance.md)
- [Forms](guide/forms.md): questions, publishing, embedding on a website and
  contacts from submissions.
- [Segments and mailings](guide/segments-and-mailings.md): groups of
  contacts and email to many recipients, with reports.
- [Email](email.md): one-to-one email, templates, merge fields, logging mail,
  unsubscribes and suppression.

## Administering

For administrators of the CRM.

- [Administration guide](admin-guide.md): first-run setup and where each
  administration task lives.
- [Users and access](users-and-access.md): roles, teams, invitations, single
  sign-on, two-factor authentication, passkeys, sessions and the audit log.
- [Administration](administration.md): organization settings, the status
  page, updates and audit log retention.
- [Public pages](public-pages.md): languages, branding, spam protection and
  privacy of form pages.
- [Keep existing events in CRM](event-transfer.md) before upgrading an existing CRM.
- [Import and export](guide/import-export.md): importing CSV files and the
  full JSON export.

## Integrating

For developers who connect other systems or AI agents.

- [REST API](api.md): API keys, roles and scopes, errors, pagination, safe
  retries and rate limits.
- [Switch apps](app-switching.md) explains how superadmins connect the sidebar switcher.
- [Hub connections](hub.md) covers setup, personal grants, contact lookup, follow-ups and revocation.
- [Webhooks](webhooks.md): topics, payloads, signature verification,
  retries and network rules.
- [MCP server](mcp.md): connecting AI agents with an API key, the tools and
  safety.

## Running

For the people who install, operate and develop the CRM.

- [Deployment](deployment.md): requirements, the setup on a Linux server
  (Debian, Ubuntu), reverse proxy and HTTPS, processes and scaling, health
  checks, single sign-on, backups, upgrades, automatic updates, logs and
  troubleshooting.
- [Coolify](coolify.md): running the CRM on Coolify instead.
- [Configuration](configuration.md): every environment variable, generating
  secrets, and what needs a restart.
- [Architecture](architecture.md): how the parts fit together, for
  contributors.
- [Contributing](../CONTRIBUTING.md): development setup, checks and pull
  requests.
- [Security policy](../SECURITY.md): reporting vulnerabilities and
  hardening an installation.
