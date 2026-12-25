# Events

Open **Events → New event**. Staff with the member role or higher can
create drafts. Owners manage their own events. Administrators can manage
all events.

1. Choose **Invited people only** or **Anyone with the public link**.
   Add a session with a start, end and number of seats. Times use the
   browser's time zone. A meeting link is only for confirmed guests.
2. Add any registration questions before publishing. Set automatic
   reminders in hours before the start of each session. The default is
   24 hours for booked guests and no reminder for unanswered invitations.
   Zero turns a reminder off. CRM skips times already in the past.
3. Save the draft, review the details and choose **Publish**. Share the
   public registration link or choose **Invite people** for a session.
   Preview addresses or a CSV before sending. Managers and administrators
   can also select a [segment](segments-and-mailings.md). CRM checks
   access and membership again when queuing invitations. Use at most 500
   addresses per batch.
4. Watch the session counts, check guests in and export the roster as
   CSV. The guest list refreshes every minute. Use **Refresh** after a
   change. A cancellation can move the next waiting guest into a free
   seat. **Finish event** closes registration and check-in. **Cancel
   event** sends cancellations. Sessions that are over keep their guest
   list, and guests checked in to a session that has started stay checked in.

## Guests and contacts

An invitation links or creates a contact. For public registration, the
guest must open the private email link and confirm before CRM links or
creates the contact and allocates a place or waitlist position. Verifying
the address does not subscribe the guest to a mailing list. A signup
never overwrites an existing contact's name.

Organisers see the full roster, including registration answers. Access
to the event gives no additional access to a contact's profile or
history. The contact overview shows participation only for events the
staff member can also open. External [attendance imports](../attendance.md)
remain separate.

## Email

Set up the [system sender](../email.md) and run the worker. Event mail
uses that sender even when Mailings is off. Invitations and reminders to
reply respect the CRM suppression list, including unsubscribes recorded
after an invitation was queued. An unsubscribe also applies to Mailings.
Verification, booking and waitlist messages, session changes, booked
reminders and cancellations are separate. Event mail is in English and
uses UTC. Booking notices include a calendar entry.

The worker checks for due messages each minute. When the mail server cannot
take a message at the moment, the worker tries again with growing waits
for about a day. When a guest's booking message was given up, the guest
list shows it as failed, and **Send private link** sends it again. A
delivery marked **Delivery uncertain** may already have reached the mail
server. Check the mail server before contacting the guest again.

## Module settings

Superadmins can switch **Events**, **Mailings**, **Automation** and
**Deals** on or off under **Administration → Settings → Modules**.
All four start enabled. Switching off a module keeps its records.
Segments remain available independently. Existing unsubscribe links
continue to work.

Finish or cancel upcoming events and let outstanding notices go out
before disabling Events. Cancel scheduled mailings and let active sends
finish before disabling Mailings. Automation controls the two event
reminders only. Turning it off skips waiting reminders. Turning it on
does not replay them. Confirmations, updates and cancellations continue.

Operators can apply one change at a time with the same checks and audit
log. For example, to disable Deals, pass the following to the CLI.

```sh
echo '{"name":"deals","enabled":false}' | cli settings apply modules
```
