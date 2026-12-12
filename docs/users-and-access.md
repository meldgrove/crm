# Users and access

This guide is for administrators. It explains who can do what in the CRM,
how people get an account, how they sign in, and how to review what
happened.

## Roles

Every person has one role. The role sets the most they can do; teams,
ownership and sharing decide which records they can do it on.

| Role          | What they can do                                                                                                                     |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Viewer        | Read the records they have access to. They change nothing.                                                                           |
| Member        | Create records and edit their own records and their teams' records.                                                                  |
| Manager       | Like a member, and manage every record of their teams (sharing, deleting); send and schedule mailings and event emails to a segment. |
| Administrator | Everything: users, teams, settings, the audit log, the status page, and every record.                                                |

The CRM always keeps at least one active administrator: it refuses changes
that would leave the organization without one. Administrators also cannot remove their own administrator
role or deactivate themselves; ask another administrator.

API keys have a role and scopes of their own (Administration → API keys). They can
never use the administration endpoints described here (users, teams,
settings, audit log, status), whatever their role.

## Teams

Teams group people who work on the same records. A record can belong to one
team; every member of that team can work on it.

- **Members** can edit the team's records.
- **Leads** can also manage them (share, delete, change owner and team).
  Managers manage the records of all their teams.

Manage teams in **Administration → Teams**: create a team, give it a color and a
description, then add people and choose who leads it. You can also choose
someone's teams when you invite or edit them in **Administration → Users**.

**Archive** a team when it is no longer used. Archived teams keep their
records, members and history, but grant no access, and you can't add
members until you unarchive them. Records keep showing the team.

You can **delete** a team only while no record, sharing grant or field
permission refers to it. Otherwise the CRM asks you to archive it instead.
Deleting removes the memberships; each removal is recorded in the audit log.

## Inviting people

There is no public sign-up. People get an account in one of two ways:

1. **Invitation** (Administration → Users → Invite person): enter the name, email
   address and role, and optionally teams. The CRM emails a link that is
   valid for **7 days**. The person opens it, may correct their name,
   chooses a password (at least 10 characters) and is signed in right away.
   Their email address counts as verified.
2. **Single sign-on** (if configured, see below).

After inviting, the dialog also shows the link, so you can pass it on
another way if the email doesn't arrive. Treat it like a password: whoever
has it can activate the account.

The user list shows invited people with the status **Invited** until they
first sign in. If the link has expired or got lost, open the person and
choose **Send new invitation**: this creates a new link and the old ones stop
working. People who already have a password can't be invited again; they use
**Forgot your password?** on the sign-in page.

Each link works once. It also stops working when you deactivate the person.

## Single sign-on

With an OpenID Connect identity provider configured (`OIDC_ISSUER`,
`OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`), the sign-in page shows **Continue
with …**. The provider needs the redirect URI
`<APP_URL>/api/auth/callback/oidc`; the setup steps are in
[Deployment](deployment.md#single-sign-on).

- Invited people can simply sign in with the provider instead of setting a
  password, as long as the provider confirms the same email address. Their
  CRM account is linked on the first sign-in.
- With `OIDC_AUTO_CREATE_USERS=true`, unknown people who sign in through the
  provider get a **Viewer** account. Otherwise only invited people can sign in.
- With `DISABLE_PASSWORD_LOGIN=true`, the password form is hidden and
  invitations only explain how to sign in with the provider.

Deactivating someone in the CRM blocks them here even if the provider still
lets them in.

## Two-factor authentication

People who sign in with a password can add a second step: a 6-digit code
from an authenticator app.

- Each person sets it up in **Account settings → Security → Two-factor
  authentication**: confirm the password, scan the QR code, keep the backup
  codes, and enter a code from the app.
- **Backup codes** sign in once each when the phone is lost. People can
  create new ones (the old ones stop working) and turn two-factor off again
  with their password.
- At sign-in, after the password, the CRM asks for the code. People can trust
  a browser for 30 days.

To require it for everyone, turn on **Require two-factor authentication** in
**Administration → Settings**. From then on, people who sign in with a password and
have not set it up can enroll or sign out. They see a prompt in the web app,
and the REST API blocks access to CRM records and settings until they enroll. People who only use single sign-on are not asked: their
identity provider is responsible for the second factor.

If someone loses their phone and their backup codes, open them in **Administration →
Users** and choose **Turn off two-factor**. This removes their authenticator,
signs them out everywhere and is recorded in the audit log. They can then sign
in with their password and set up two-factor again (if the organization
requires it, they are prompted right away). You can't do this for your own
account; use your account settings or ask another administrator.

## Passkeys

Passkeys sign people in with a fingerprint, face or device PIN instead of a
password. Each person adds, renames and removes their passkeys in **Account
settings → Security → Passkeys**, and signs in with **Sign in with a
passkey**. A passkey works only on the address the CRM runs on (`APP_URL`).

## Sessions

A session is one signed-in browser or device. Sessions last up to 7 days
and are renewed while people use the CRM.

- People see their own sessions in **Account settings → Security →
  Sessions**, can sign out one of them, or **Sign out everywhere** (including
  the current browser).
- Administrators can sign a person out everywhere: **Administration → Users**, open
  the person, **Sign out everywhere**. The person can sign in again.
- **Deactivating** a person (switch off **Active** and save) signs them out
  everywhere at once, closes their open invitations, revokes their Hub connections
  and blocks every sign-in method. Their records, history and API keys stay.
  Reactivating them restores neither sessions nor Hub connections.
- Changing the password can sign out the other browsers (checked by
  default). Resetting a forgotten password signs out everywhere.

## Personal Hub connections

When [Hub contact lookup](hub.md) is enabled, each person can connect Hub
for up to 30 days. Sign-out alone leaves this access in place. To disconnect,
open **Account settings → Security → Hub connections** and choose **Revoke
access** for the relevant connection. Each approval creates its own connection.
Changes to teams, roles, ownership and sharing apply on the next search.

## Audit log

**Administration → Audit log** lists changes to records and security events, newest
first. Filter by category, action, object type or ID, who acted, the person
an event is about, and dates (in your time zone), then choose **Apply**.
Expand an entry to see the changes, the IP address and the browser.

Security events include:

| Event                                                | When                                                                                  |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------- |
| Hub connection approved, Hub access revoked          | A person approved or revoked a Hub connection in CRM.                                 |
| Signed in                                            | A completed sign-in, with the method (password, two-factor, passkey, single sign-on). |
| Sign-in failed                                       | A wrong password for an existing account. Unknown addresses are not recorded.         |
| Sign-in blocked                                      | A deactivated person tried to sign in.                                                |
| Invited, Invitation sent again, Invitation accepted  | The invitation lifecycle.                                                             |
| Role changed, Deactivated, Reactivated               | Changes in Administration → Users.                                                    |
| Added to team, Removed from team, Team role changed  | Membership changes, from either the user or the team page.                            |
| Signed out everywhere, Session ended                 | Session revocations by an administrator or the person.                                |
| Password changed, Password reset                     | Password changes.                                                                     |
| Two-factor turned on/off, Backup codes renewed       | Two-factor changes by the person.                                                     |
| Two-factor turned off by an administrator            | The recovery action in Administration → Users.                                        |
| Passkey added, Passkey removed                       | Passkey changes.                                                                      |
| Team created, changed, archived, unarchived, deleted | Team administration.                                                                  |
| Settings changed                                     | Organization settings (security-relevant ones are marked Security).                   |
| System email changed, copied from the environment    | The mail server when no email account applies.                                        |

Changes with the [operator command](deployment.md#settings-from-the-command-line)
on the server name the command as the actor, of the kind `operator`.

The **action** filter matches exactly, or a whole family when it ends with a
dot (`user.`, `team.`, `sign_in.`).

### Record history

Administrators also see a **History** tab on contacts, organizations, deals,
events and meetings. It shows each change with readable field names, option
labels and the names of linked people, teams and records ("Unavailable
record" when that record was deleted). Long texts are shortened. Internal
columns are never shown. Values of custom fields that were removed since are
hidden. **Load older entries** shows the next 30 changes.

The history comes from the audit log: when retention removes old entries
(see [Administration](administration.md#audit-log-retention)), older changes
disappear from it too. It contains earlier values of personal data, which is
why only administrators can read it.
