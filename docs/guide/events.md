# Events

Events are things people come to: workshops, open days, assemblies, online
talks. An event has a public page where people register, a program of
sessions, its own registration questions, a list of registrations with a
waitlist, a door check-in, scheduled emails and a report.

Events are [records](../records.md): they have an owner and a team, can be
shared, show up in lists with filters, saved views and CSV exports, carry
tags and custom fields, and keep a timeline and a history. Their public pages
follow [Public pages](../public-pages.md): no cookies or trackers, English and
German, rate limits, a hidden spam trap and a security check.

## Creating an event

Open **Events → New event**. Only the title and the start are required.

- **Address of the public page** (the slug, e.g. `summer-fair-2027`):
  lowercase letters, digits and hyphens. Leave it empty and it is made from
  the title; when another event already uses it, a number is added
  (`summer-fair-2`). Two active events never share an address; a deleted
  event frees its address (restoring it picks a free variant if needed).
- **Time zone, Starts, Ends**: you enter times as the clock on the wall shows
  them where the event takes place, in the event's time zone, whatever your
  own time zone is. The zone and its offset are shown below every time field.
  On the day the clocks change, a time that doesn't exist (e.g. 02:30 when
  clocks jump to 03:00) is refused. Changing the time zone keeps the times as
  typed, now in the new zone.
- **Place**: location and address, or **Online event** with the online link.
  The link is sent only to registrants (in the confirmation email and the
  calendar file); the public page just says it is online.
- **Registration**: the **capacity** (empty: no limit), **Registration open**,
  a **registration deadline**, **Waitlist when full**, **Confirm
  registrations by email** (see below), **List on the public events page**,
  and the **language** of the public page and of emails to registrants.
- **Description** (rich text) and a **summary** for lists and link previews,
  an optional **cover image** (an `https://` address).

New events are **drafts**: their page answers "Page not found". Use
**Status → Publish** to put it online. Publishing needs a title, a start and a
valid address. The other status changes:

| Status    | Public page             | Registration |
| --------- | ----------------------- | ------------ |
| Draft     | not found               | none         |
| Published | shown                   | as set       |
| Cancelled | shown, marked cancelled | closed       |
| Completed | shown as over           | closed       |

**Cancel event** also stops pending invitations and reminders (follow-up
emails stay, so you can explain the cancellation). Registrants are not
emailed automatically: schedule a follow-up to the statuses you want.

**Duplicate** (in the ⋯ menu) copies an event with its sessions and
questions as a new draft that you own. Registrations, emails and sharing are
not copied. The copy is checked like a new event: its team must not be
archived and its custom fields must meet their current rules (required
fields, limits); values of archived fields and options are kept. When a
check fails, change the event first. Through the API you can move the copy
to a new start (`POST /events/{id}/clone` with `startAt`); sessions and the
deadline move with it. An API key's copy keeps the event's owner, who must
still be active.

## Sessions

The **Sessions** tab holds the program: title, start and end (in the
event's time zone), room, speakers and a short description. Use the arrow
buttons to change the order. The public page lists the sessions in this
order.

## Registration form

Every public registration form asks for first name, last name, email address
and consent to store the details. The **Registration form** tab adds your
own questions: short or long text, one choice, several choices, a checkbox, a
number or a phone number, each optionally required.

Every question has a **key** (e.g. `dietary_needs`) under which answers are
stored. It is made from the question when you don't enter one and can never
change, so renaming a question or editing its options keeps earlier answers.
Removing a question keeps the answers already given; they appear in exports
of registrations that have them only while a question with that key exists.

## Registrations

### Statuses and places

| Status                | Meaning                                               | Holds a place |
| --------------------- | ----------------------------------------------------- | ------------- |
| Awaiting confirmation | not confirmed yet (public registration or invitation) | no            |
| Registered            | expected                                              | yes           |
| Waitlisted            | waits for a place                                     | no            |
| Checked in            | came                                                  | yes           |
| No-show               | registered but did not come                           | yes           |
| Cancelled             | not coming                                            | no            |

- **Capacity**: when every place is taken, new registrations go to the
  **waitlist**, or are refused when the event has no waitlist.
- **Waitlist**: when a place frees up (a cancellation, a deleted
  registration, a higher capacity), the registration that has waited longest
  moves up to **Registered** and gets an email with the calendar file. Nobody
  moves up for a cancelled, completed or past event.
- "Places taken" counts every registration that holds a place, also of
  contacts you can't see: it is what the capacity check uses.

### The Registrations tab

Search by name or email, filter by status (or **Invited**), and page through
50 rows at a time. The list shows only contacts you can see; the counts in
the status filter count the same registrations. A shield icon marks an
**unverified email match**: someone registered on the public page with an
address that belongs to an existing contact, without proving it is theirs.

- **Add registration** registers a contact you can see, by default as
  **Registered** (or on the waitlist when the event is full). Tick **Email
  the contact a confirmation** to send them the usual confirmation.
- The **⋯** menu of a row checks people in, undoes a check-in, answers an
  invitation for them, sets any status and deletes the registration.
  Setting **Registered** needs a free place; raise the capacity first if the
  event is full.
- **Export CSV** downloads the list as it is filtered, with one column per
  question, up to 10,000 rows. Exports are recorded in the audit log;
  viewers can't export.

Every registration, confirmation, cancellation and check-in appears on the
contact's timeline, linked to the event. Contact pages show an **Event
registrations** section.

## Inviting a segment

**Registrations → Invite a segment** invites everyone in a segment:

1. Choose the segment. Managers can also write the invitation email (a draft
   with a link to accept or decline is filled in) and choose when to send it.
2. In the background, every contact of the segment that you can see and that
   has an email address gets an **open invitation**: status **Awaiting
   confirmation**, shown as **Invited**, with no answer yet. Contacts who
   already have a registration keep it; an unconfirmed public registration
   becomes an invitation too. The tab shows the progress.
3. Once everyone is registered, the invitation email is prepared as a
   mailing at the time you chose.

How invitations are stored: an invitation is a registration with an
**invitation date** (`invitedAt`) and, when the invitation created it, the
source `invitation`. While it is open, its status is `pending` and its RSVP
empty, so it holds no place. The contact answers on the page behind
`{{registration.manageUrl}}`:

| Answer | Result                                                                  |
| ------ | ----------------------------------------------------------------------- |
| Yes    | RSVP `accepted`; **Registered** if a place is free, else **Waitlisted** |
| No     | RSVP `declined`; **Cancelled**                                          |
| Maybe  | RSVP `maybe`; stays open                                                |

Staff can answer for them from the ⋯ menu.

## Public registration

The public page (`/public/events/<address>`, shown on the Overview tab with a
copy button) shows the date in the event's time zone, the place, the
program, an **Add to calendar** link (an `.ics` file), the places left and
the registration form, or why registration isn't possible: closed, deadline
passed, fully booked without a waitlist, cancelled or over. The page is in the
event's language unless the link (`?lang=de`) or the visitor's browser asks
for the other one. Published, listed, upcoming events also appear on
`/public/events`, unless an administrator turned the public events page off
in **Administration → Settings**.

### Confirmation by email (double opt-in)

With **Confirm registrations by email** (the default):

1. The visitor registers. A new address becomes a **contact** owned by the
   event's owner and team (in the audit log, with the `contact.created`
   webhook). An address that belongs to an existing contact is
   linked to that contact, which is **not changed** in any way, and the
   registration is marked as an unverified email match.
2. The registration is **Awaiting confirmation**: it holds no place, gets no
   event emails and fires no registration webhook. The visitor gets an email with a
   **Confirm registration** link, valid for 7 days.
3. Opening the link shows a **Confirm registration** button (opening a link
   alone never changes anything, so mail scanners can't confirm). Confirming
   takes a free place, or the waitlist if the event filled up meanwhile, and
   sends the confirmation with the calendar file and a link to manage the
   registration. If registration closed meanwhile, or the event is full
   without a waitlist, nothing is confirmed.

Without confirmation, public registrations take a place (or the waitlist)
right away, and the confirmation is sent at once.

### Privacy

- The page after registering always says the same: "We've sent you an
  email". It never says whether the address is known, already registered,
  waitlisted or cancelled. That information goes only to the mailbox.
- Registering again with an address that already has a registration changes
  nothing and sends that address an email with the link to its registration.
  Registering again before confirming sends the confirmation link again and
  keeps the first answers.
- Emails greet people by the name on file, never by a name typed into the
  form: someone else could have typed it.
- At most five such emails go to one address per hour, however often the
  form is sent.
- Registering does not give the registrant, or anyone else, access to a
  private contact in the CRM.

### Managing a registration

The link in the confirmation (and the `{{registration.manageUrl}}` merge
field) opens the registrant's page: the event, the status and the answers.
Registered and waitlisted people can **change their answers** (they keep
their place or waitlist position) and **cancel** (the place goes to the
waitlist). Checked-in, cancelled and no-show registrations can't be changed
there; people are asked to contact you. Treat the link like a password for
this one registration: anyone who has it can cancel.

## Check-in

**Check-in** (on the event page, or `/events/<id>/check-in`) is made for a
phone at the door:

- The top shows **checked in of expected**: expected are registered people
  plus those already checked in.
- Search by name or email. Expected people have a big **Check in** button;
  checked-in people show the time and **Undo check-in**. Waitlisted people
  and walk-ins who never confirmed show **Check in anyway**. Cancelled
  registrations have no button: reinstate them in the Registrations tab first.
- Checking in someone who never confirmed confirms them. Undoing a check-in
  makes the registration **Registered**.

## Emails

The **Emails** tab schedules invitations, reminders and follow-ups:

- **Recipients**: registrations with chosen statuses (never unconfirmed
  ones), or a segment. An email to a segment is a mailing to its contacts:
  only people who may send mailings (the **manager** role) choose a segment
  or change such an email.
- **Send at**: in the event's time zone.
- **Template**: optional; choosing one fills an empty subject and message.
- **Merge fields**: the usual contact and sender fields plus `{{event.title}}`,
  `{{event.date}}`, `{{event.startTime}}`, `{{event.endTime}}`,
  `{{event.timeZone}}`, `{{event.location}}`, `{{event.address}}`,
  `{{event.onlineUrl}}`, `{{event.url}}` (the public page),
  `{{registration.status}}` and `{{registration.manageUrl}}`. Dates and the
  status are written in the event's language and time zone. Unknown
  placeholders are refused when you save.

At its time, an email becomes a **mailing** (status **Prepared**, with a
**View mailing** link) that delivers like any other mailing: only contacts the
person who scheduled it can see, with an address that is not suppressed. It
runs with that person's access: when they were deactivated, lost access to
the event, its template or segment, or (for a segment) may no longer send
mailings, it **fails** with the reason. Editing a
failed email schedules it again (it then runs with your access). **Cancel
email** stops a scheduled one; a prepared mailing can't be called back here.
Deleting an event stops all its scheduled emails.

## Report

The **Report** tab counts registrations by status, places taken, the
**attendance rate** (checked in ÷ (registered + checked in + no-show)), the
answers to invitations and the registrations per day (by confirmation day, in
the event's time zone), as a chart and as a table. The numbers include only
contacts you can see; places taken counts everyone.

## Access

- Viewers see events they can read but change nothing.
- Changing registrations, sessions, questions and emails needs write access
  to the event; a registration also needs read access to its contact
  (otherwise it doesn't exist for you). Emails to a segment, including the
  email of a segment invitation, also need the permission to send mailings:
  the manager role, and for API keys `mailings:write` and `contacts:read`.
- API keys need `events:read` / `events:write`; inviting a segment also needs
  `segments:read`. Email schedules and invitations created with an API key
  run with that key's access.
- Registrations show contacts, so API keys see them (in lists, exports,
  numbers and `GET /registrations/{id}`) only with `contacts:read` as well.
  Adding a registration and `GET /registrations?contactId=` need it too.

## For integrations

Paths are relative to `/api/v1` (OpenAPI at `/api/v1/openapi.json`).

| Endpoint                                                                            | Purpose                                     |
| ----------------------------------------------------------------------------------- | ------------------------------------------- |
| `GET/POST /events`, `GET/PATCH/DELETE /events/{id}`                                 | the record (`PATCH` takes `version`; 409)   |
| `POST /events/{id}/restore`, `/events/{id}/clone`, `/events/bulk`, `/events/export` | restore, copy, bulk actions, CSV            |
| `POST /events/{id}/publish`, `/unpublish`, `/cancel`, `/complete`                   | status                                      |
| `GET/POST /events/{id}/sessions`, `PATCH/DELETE …/sessions/{id}`                    | program; `POST …/sessions/order` reorders   |
| `GET/POST /events/{id}/registration-fields`, `PATCH/DELETE …/{id}`                  | questions; `POST …/order` reorders          |
| `GET/POST /events/{id}/registrations`, `POST …/registrations/export`                | list (search, status, pages), add, CSV      |
| `GET/PATCH/DELETE /registrations/{id}`                                              | one registration                            |
| `POST /registrations/{id}/check-in`, `/undo-check-in`                               | door                                        |
| `GET /registrations?contactId=`                                                     | a contact's registrations                   |
| `POST /events/{id}/invite`, `GET /events/{id}/invitations`                          | invite a segment, progress                  |
| `GET/POST /events/{id}/emails`, `PATCH/DELETE /event-emails/{id}`                   | schedules; `POST /event-emails/{id}/cancel` |
| `GET /events/{id}/report`                                                           | numbers                                     |

A change of sessions or questions counts as an edit of the event: it raises
the event's `version`, so an edit of the event sent with an older one
answers `409`.

Webhooks: `event.created`, `event.updated` (also for changes of sessions and
questions), `event.deleted`, `event.registration_created` and
`event.registration_updated`. Unconfirmed registrations and open invitations
are not registrations yet for webhooks: `registration_created` fires when a
registration is created in another status, or when a pending one is
confirmed or accepted. A deleted registration fires `registration_updated`
with `"deleted": true`.
