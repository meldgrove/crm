# User guide

A short tour of the CRM for staff: signing in, finding your way around,
working with lists and records, the timeline and sharing. The guides linked
at the end cover each area in depth.

What you can do depends on your **role**.

| Role          | Can                                                                                |
| ------------- | ---------------------------------------------------------------------------------- |
| Viewer        | Read the records they have access to. Change nothing.                              |
| Member        | Create records, and edit their own records and their teams' records.               |
| Manager       | Like a member, and manage every record of their teams; send and schedule mailings. |
| Administrator | Manage people, teams, general settings and all records.                            |
| Superadmin    | All administrator rights plus integrations, updates, audit log and record history. |

Only the server operator can [designate superadmins](staff-identity.md#designate-superadmins).
An upgrade never promotes existing administrators.

## Signing in

Choose **Continue with …** and sign in at the identity provider. If access
is denied, ask an administrator to check the account link and permissions.
An invitation or a matching email address alone does not grant access.

During migration, existing accounts may still use a password or passkey.
**Forgot your password?** sends a link valid for one hour.

If you set up two-factor authentication, the CRM asks for the 6-digit code
from your authenticator app after the password. You can tick **Trust this
device for 30 days**, or use a backup code when you don't have your phone.
Your organization may require two-factor authentication; then the CRM asks
you to set it up before you continue.

## Your account

The menu with your name at the bottom of the sidebar has **Appearance**
(light, dark or your device's setting), **Settings**, **Keyboard shortcuts**
and **Sign out**. Settings opens your account settings, which have three
tabs:

- **Profile**: your name. An administrator changes your email address.
- **Preferences**: language (English or German), date and number formats
  and time zone, saved with **Save preferences**. They change what you see
  and how the app reads the numbers you type: with `1.234,56`, an amount of
  `1.500` is one thousand five hundred. The app says how it read a number
  that is written differently, and refuses an unclear one. Exports, emails
  and the API keep standard formats. Below them:
  **Appearance**, the same choice as in the menu, which applies at once;
  **Keyboard shortcuts**, where you can turn off the shortcuts with single
  letters; and **About**.
- **Security** shows active sessions and Hub connections. **Sign out
  everywhere** ends every session, this one included. During password
  migration you can also manage passwords, two-factor and passkeys here.

Your appearance is saved with your account, so it follows you to other
browsers.

Details: [Users and access](users-and-access.md#two-factor-authentication).

## Finding your way around

The sidebar has search at the top, then two groups.

- **Workspace**: Overview, Contacts, Organizations, Deals and Forms.
- **Outreach**: Segments, Mailings and Emails.

Administrators can open **Administration** from the user menu or the
shield in the header.
It has its own sidebar. **Back to CRM** returns to the previous page.

**Ctrl+B** (**⌘B** on a Mac) hides or shows the sidebar. On a phone, the
button at the top left opens it. The top of each page shows where you are,
for example **Contacts › Ada Example**; the links lead back.

If you leave a page with unsaved text, for example a note, an email or a
record you are editing, the CRM asks first. If your session ends meanwhile,
your text stays on the page: choose **Sign in (new tab)**, then come back
and continue.

If someone else saves the same thing while you edit it, for example a
record, a segment, a template or a setting, your text stays too, and the CRM
tells you. Copy what you want to keep, then choose **Reload** to continue
with the newer version.

**Overview** shows quick actions (new contact, deal), your
open deals, the pipeline, recent activity and
the records you own. In a new, empty CRM it suggests first steps.

The **bell** at the top right shows notifications: records assigned to you,
follow-up reminders, new form responses, and mailings that were sent or failed.

### Follow-ups

After a call or meeting, open a contact, organization or deal and choose
**Set next action** above the tabs. Enter what to do and a due date. Anyone
with edit access can set or change the action. Everyone who can read the
record can see it. Choose a record owner first.

Each record has one next action. **Overview → My follow-ups** shows the
ones you own, earliest first. Select one to open its record. Choose
**Edit or reschedule** to change it or **Done** to clear it. A change of
owner moves the follow-up to the new owner. Removing the owner keeps the
action on the record and pauses reminders until someone owns it again.

Turn on the optional bell reminder when saving an action. The worker checks
every ten minutes from 9 AM on the due date in the current owner's CRM time
zone. If the worker was offline or the action was added later that day, it
can still remind the owner that day. Reading a reminder leaves the action
open. Overdue actions stay on Overview. There are no reminder emails.

[Connect Hub](hub.md) to see, complete and reschedule your own follow-ups there.

### Keyboard shortcuts

Press **G**, then a letter, to open a page: **O** Overview, **C** Contacts,
**D** Deals, **M** Mailings. **Ctrl+/** lists every shortcut.
Shortcuts with single letters do nothing while you type in a field, and you
can turn them off in your settings (Preferences).

### Search

Press **Ctrl+K** (**⌘K** on a Mac) or **/**, or choose **Search** at the top
of the sidebar, to search everything at once: contacts, organizations,
deals and segments you can see, plus the pages of the app.
Records show from 2 characters on; use the arrow keys and Enter to open a
result.

Search ignores case and accents and understands German spellings: "muller"
finds Müller and Mueller. Every word you type must appear; contact names
match in either order. Exact names come first, then email addresses, then
names that start with what you typed.

## Lists

Every kind of record has a list page with the same tools:

- **Search this list** narrows the list as you type.
- **Filters** builds conditions such as "City is Springfield" or "Updated in
  the last 30 days". Conditions sit in groups; choose **And** or **Or** for
  the conditions in a group and between groups. Choose **Apply** to use
  them. "Is not" conditions include records where the field is empty; add
  "is not empty" to leave those out.
- **Sort** by clicking a column header.
- **Columns**: show, hide, reorder and resize columns, including custom
  properties. **Reset columns** goes back to the default.
- **Views** save the current search, filters, sort and columns under a
  name. Members can **share** a view with everyone who can see the list, and
  anyone can make a view **their default**. The address of the page holds the
  view and filters, so you can bookmark it or send it to a colleague.
- **Select** rows to act on several records: add or remove tags, change the
  owner or team, share, or delete. Records you may not change are skipped,
  and the CRM tells you how many.
- **Export CSV** downloads the current view (all pages) or the selected
  rows, up to 10,000 rows. Viewers can't export.
- Click a row's preview button to see a record's key facts without leaving
  the list; **Open full record** opens its page.

Dates in filters are calendar days in the organization's time zone.
Everything about filters and fields: [Records](records.md).

## Records

Contacts, organizations and deals are **records**. Each
has a page with:

- a **header** with the name, the most important facts and the actions
  (the **…** menu holds less common ones such as **Delete**);
- the **details**: click a value to edit it in place. Fields you may not
  change can't be edited. Custom **properties** appear in their groups;
- related records, for example a contact's organizations, deals,
  [segments](guide/segments-and-mailings.md#segments) and form submissions;
- the **timeline** (see below), and for superadmins the **History** of
  every change.

The bottom of the details says who created the record and who changed it
last: a person, an API key, an import or a public form.

If someone else saves the record while you edit it, the CRM warns you
and keeps your draft on screen. Copy any text you want to keep. Choose
**Reload** to discard your draft and load the latest version, then
make your changes again.

**Deleting** a record hides it from lists and search; administrators can
open it, read-only, and restore it. Deleting needs manage access (see
below).

### Contacts

A contact needs a first or a last name. Each email address belongs to one
contact only: the CRM refuses an address another contact already has. A
contact can belong to several
organizations, one of them **primary**.

**Contacts → Duplicates** lists contacts that share an email address or have
similar names. **Review and merge** chooses which contact to keep and which
values it takes from the other; links, deals,
emails and the timeline move to the contact you keep.

## The timeline

The **Timeline** of a record collects what happened with it: notes, calls,
emails, meetings, stage changes of deals, form
submissions, mailings and system changes.

On a contact, choose **Log meeting** to [preview and confirm a single entry](guide/meeting-activities.md).

- **Add note** and **Log call** add an entry with a title, a text and the
  time it happened.
- You can edit and delete your own notes and calls; people who manage the
  record can edit and delete everyone's. Other entries can't be changed.
- **Filter by type** shows only some kinds of entries. On an organization,
  **Include linked contacts** adds the timelines of its contacts.
- You see an entry only if you can see the record it links to (an email's
  contact or a form).

## Owners, teams and sharing

Every record has an optional **owner** (a person) and an optional **team**.
Your access to a record is the highest of these:

| Why                                                        | Access    |
| ---------------------------------------------------------- | --------- |
| You are an administrator                                   | manage    |
| You own the record                                         | manage    |
| You are in the record's team                               | edit      |
| You lead the record's team, or have the manager role in it | manage    |
| The record is shared with you, your team, or everyone      | as shared |

**Can view** lets you see the record, **Can edit** change it, **Can manage**
also change its owner, team and sharing, delete it and merge it. Viewers
never get more than view access. Records you have no access to don't show up
anywhere: not in lists, search, exports or related lists.

To share a record, open it and choose **Share** (or select several records
in a list). Add people, teams, **Everyone in the organization**, or (for
administrators) an API key, and choose the level. Only people who manage the
record can change who has access.

When you set someone else as the owner, they get a notification.

## Guides by area

- [Organizations](guide/organizations.md): linked contacts, parent and child
  organizations, duplicates.
- [Deals and pipelines](guide/deals.md): the board, stages, moving deals,
  weighted totals.
- [Meeting activities and the private appointment archive](guide/meeting-activities.md).
- [Events, invitations and registration](guide/events.md)
- [External attendance imports](attendance.md)
- [Forms](guide/forms.md): questions, publishing, embedding, contacts from
  submissions.
- [Segments and mailings](guide/segments-and-mailings.md): static and
  dynamic segments, writing and sending mailings, reports.
- [Email](email.md): one-to-one email, templates, merge fields, logging your
  own mail.
- [Import and export](guide/import-export.md): CSV import and the full
  export (administrators).
- [Records](records.md): fields, filters, saved views, custom fields and
  CSV exports in detail.
