# Users and access

This guide is for administrators. It explains who can do what in the CRM,
how people get an account, how they sign in, and how to review what
happened.

## Roles

Every person has one role. The role sets the most they can do; teams,
ownership and sharing decide which records they can do it on.

| Role          | What they can do                                                                                       |
| ------------- | ------------------------------------------------------------------------------------------------------ |
| Viewer        | Read the records they have access to. They change nothing.                                             |
| Member        | Create records and edit their own records and their teams' records.                                    |
| Manager       | Like a member, and manage every record of their teams (sharing, deleting); send and schedule mailings. |
| Administrator | Manage people, teams, general settings and all records.                                                |
| Superadmin    | All administrator rights plus integrations, updates, audit log and record history.                     |

Only the server operator can [designate superadmins](staff-identity.md#designate-superadmins).
An upgrade never promotes existing administrators.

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

Use **Administration → Users → Invite person** to create an account
with a role and optional teams. For a new colleague using an external
OpenID Connect provider, check the issuer and client shown in the dialog.
Copy the person's exact subject (`sub`) for this client from the provider.
Verify it against the person you intend to invite, confirm and send. This
links the account without ending other sessions or Hub connections.
In group mode the signed directory groups determine access at sign-in.

If you cannot verify the subject, leave it blank. Give the CRM account ID
to the server operator for [reviewed mapping](staff-identity.md#review-and-apply).
Use that process for existing accounts and superadmin designations too. An email match or invitation alone grants no access. Meldgrove IAM
keeps its own [enrollment process](staff-identity.md).

During a legacy password migration, the invitation link allows a person
to choose a password. It expires after seven days. Treat it as a secret.
**Send new invitation** replaces the old link. The link stops working once the
person has a password, also one they chose with **Forgot your password?**.

## Single sign-on

Choose **Continue with …**. Only a person with a reviewed account link
can sign in. Deactivating someone in the CRM blocks access immediately.

In group mode the signed directory claim determines roles and teams.
Administration pages mark superadmins separately. Other displayed roles
are local assignments, which only apply in local mode or during password migration. An unavailable directory never
enables local permissions. See [Staff sign-in and migration](staff-identity.md).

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
  a browser for 30 days. Signing out everywhere, deactivating the person, turning
  their two-factor off and resetting a forgotten password end this on every
  browser.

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

When a session ends while someone has unsaved text on the page, the page
stays and asks them to sign in again in a new tab. If somebody else signs in
there, or the person chooses **Leave without saving**, the page is cleared.
Unsaved text is never stored in the browser.

## Personal Hub connections

With [Hub connections](hub.md) enabled, each person can approve contact lookup
and optionally their own follow-ups for up to 30 days. Sign-out alone leaves this access in place. To disconnect,
open **Account settings → Security → Hub connections** and choose **Revoke
access** for the relevant connection. Each approval creates its own connection.
Changes to teams, roles, ownership and sharing apply on the next request.

## Audit log

Only superadmins can open this log.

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

Superadmins also see a **History** tab on contacts, organizations and deals. It shows each change with readable field names, option
labels and the names of linked people, teams and records ("Unavailable
record" when that record was deleted). Long texts are shortened. Internal
columns are never shown. Values of custom fields that were removed since are
hidden. **Load older entries** shows the next 30 changes.

The history comes from the audit log: when retention removes old entries
(see [Administration](administration.md#audit-log-retention)), older changes
disappear from it too. It contains earlier values of personal data, which is
why only superadmins can read it.
