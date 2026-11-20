# User guide

A short tour of the CRM for staff: signing in, finding your way around,
working with lists and records, the timeline and sharing. The guides linked
at the end cover each area in depth.

What you can do depends on your **role**, which an administrator chooses:

| Role          | Can                                                                                |
| ------------- | ---------------------------------------------------------------------------------- |
| Viewer        | Read the records they have access to. Change nothing.                              |
| Member        | Create records, and edit their own records and their teams' records.               |
| Manager       | Like a member, and manage every record of their teams; send and schedule mailings. |
| Administrator | Everything, including people, teams, settings and the audit log.                   |

## Signing in

You get an account through an invitation email from an administrator. Open
the link within 7 days, check your name and choose a password of at least 10
characters. If your organization uses single sign-on, choose **Continue
with …** instead.

On the sign-in page you can use:

- your email address and password;
- **Sign in with a passkey**, once you have added one;
- **Continue with …** (single sign-on), when your organization set it up.

**Forgot your password?** sends a link that is valid for one hour.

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
  and time zone, saved with **Save preferences**. They only change what you
  see; exports, emails and the API keep standard formats. Below them:
  **Appearance**, the same choice as in the menu, which applies at once;
  **Keyboard shortcuts**, where you can turn off the shortcuts with single
  letters; and **About**.
- **Security**: change your password, set up two-factor authentication,
  add passkeys, and see where you are signed in (**Sign out everywhere** ends
  every session, this one included).

Your appearance is saved with your account, so it follows you to other
browsers.

Details: [Users and access](users-and-access.md#two-factor-authentication).

## Finding your way around

The sidebar has the search at the top, then three groups:

- **Workspace**: Overview, Contacts, Organizations, Deals, Meetings, Events
  and Forms.
- **Outreach**: Segments, Mailings and Emails.
- **Administration**: only for administrators.

**Ctrl+B** (**⌘B** on a Mac) hides or shows the sidebar. On a phone, the
button at the top left opens it. The top of each page shows where you are,
for example **Contacts › Ada Example**; the links lead back.

**Overview** shows quick actions (new contact, deal, meeting, event), your
open deals, the pipeline, upcoming meetings and events, recent activity and
the records you own. In a new, empty CRM it suggests first steps.

The **bell** at the top right shows notifications: records assigned to you,
new form responses, and mailings that were sent or failed.

### Keyboard shortcuts

Press **G**, then a letter, to open a page: **O** Overview, **C** Contacts,
**D** Deals, **E** Events, **M** Mailings. **Ctrl+/** lists every shortcut.
Shortcuts with single letters do nothing while you type in a field, and you
can turn them off in your settings (Preferences).

### Search

Press **Ctrl+K** (**⌘K** on a Mac) or **/**, or choose **Search** at the top
of the sidebar, to search everything at once: contacts, organizations,
deals, events, meetings and segments you can see, plus the pages of the app.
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

Contacts, organizations, deals, meetings and events are **records**. Each
has a page with:

- a **header** with the name, the most important facts and the actions
  (the **…** menu holds less common ones such as **Delete**);
- the **details**: click a value to edit it in place. Fields you may not
  change can't be edited. Custom **properties** appear in their groups;
- related records, for example a contact's organizations, deals, meetings,
  event registrations and form submissions;
- the **timeline** (see below), and for administrators the **History** of
  every change.

The bottom of the details says who created the record and who changed it
last: a person, an API key, an import, a public form or registration.

If someone else saved the record while you were editing, your change is not
saved: the CRM loads the latest version and asks you to make your change
again.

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
values it takes from the other; links, deals, meetings, registrations,
emails and the timeline move to the contact you keep.

## The timeline

The **Timeline** of a record collects what happened with it: notes, calls,
emails, meetings, stage changes of deals, event registrations, form
submissions, mailings and system changes.

- **Add note** and **Log call** add an entry with a title, a text and the
  time it happened.
- You can edit and delete your own notes and calls; people who manage the
  record can edit and delete everyone's. Other entries can't be changed.
- **Filter by type** shows only some kinds of entries. On an organization,
  **Include linked contacts** adds the timelines of its contacts.
- You see an entry only if you can see the record it links to (an email's
  contact, a form, a meeting).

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
- [Meetings](guide/meetings.md): participants, calendar files, invitations.
- [Events](guide/events.md): public registration, waitlist, check-in,
  scheduled emails, reports.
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
