# Contact attendance

For events run in CRM use [Events](guide/events.md). This guide covers external sources, including the legacy Event connector.

A contact timeline can show a read-only **Attended** entry with its approved
title, date and source links. Event and Zoom Meetings work independently.
Only confirmed participation is imported. A registration, invitation or
waiting-room visit alone does not count.

## Connect a source

Run the database migrations and keep the CRM worker running. Under
**Administration → Attendance**, superadmins can connect one Zoom account.
Existing standalone Event connections remain available for maintenance.
Keep dedicated credentials in a password manager. CRM encrypts them with
`ENCRYPTION_KEY`. Replacing a credential keeps the installation and its
history. Disconnect first to switch installations.

### Existing Meldgrove Event connections

CRM events need no connector. The settings page shows the legacy connection
only while it exists. Disconnecting it removes its imported evidence and
approvals. To keep them, leave the connection in place.

The connector uses the saved HTTPS origin and a dedicated attendance token.
CRM checks all resolved addresses, refuses private networks and follows
no redirects. A worker sends the token
as a bearer credential to `GET /api/v1/attendance?after=0` on Event, then
repeats with the last committed cursor every five minutes.

The v1 response contains `changes` in commit order, up to 100 per page.
Each has a decimal string `cursor`, integer `revision`, UUIDs `eventId`,
`occurrenceId` and `participantRef`, an ISO `occurredAt`, a boolean
`confirmed` and an optional `email` for matching. CRM ignores other fields.
The occurrence points back to the Event staff page. A newer withdrawal
removes this source's evidence. Older revisions cannot revive it.

Pages and cursors commit together. CRM continues from the last successful
page after an outage. Event evidence and pending matches stay hidden during
catch-up, after an error or if a successful check is over 15 minutes old.
Check the worker and the token if the page stops updating.

### Zoom Meetings

1. Set up a [server-to-server OAuth app](https://developers.zoom.us/docs/internal-apps/create/)
   on the Zoom account. Use Pro or higher and allow
   `meeting:read:list_past_participants:admin`. For recovery of missed
   occurrences also allow `meeting:read:list_past_instances:admin`.
   [Zoom's Meetings API](https://developers.zoom.us/docs/api/meetings/)
   describes account settings for one-person reports and report availability.
2. Enter the account ID, client ID, client secret and webhook secret token.
   List only the numeric meeting IDs whose occurrences may enter CRM.
   Saving an empty list selects none. Removing an ID erases that meeting's
   imported occurrences, links and unresolved matches.
3. Subscribe to the [meeting-ended event](https://developers.zoom.us/docs/api/meetings/events/)
   in Zoom with `meeting:read:meeting:admin`. Use the HTTPS notification
   URL shown by CRM,
   `/api/v1/attendance/zoom`. Complete
   [Zoom's endpoint validation](https://developers.zoom.us/docs/api/webhooks/).
   Keep server clocks synchronized. CRM verifies the signature over the
   original body, accepts at most five minutes of clock difference and
   checks the Zoom account and meeting ID before recording an occurrence.
4. For a missed notification, choose **Find missed occurrences** beside the
   selected meeting ID. For an incomplete or corrected report, choose
   **Refresh report** on that instance. Check credentials, scopes and plan
   if reports stay incomplete. Zoom can delay reports or omit email addresses.

CRM requests every page of the past participants report by meeting UUID.
Each recurring instance has its own UUID. A zero-duration join, missing
page or unavailable report keeps the occurrence incomplete and hidden.
The worker checks once a minute and retries with increasing delays for up
to ten attempts. A complete report replaces previous evidence for that
instance. Waiting-room-only rows are excluded. The Zoom source link opens
its authenticated reporting area. Use the meeting ID and occurrence date
there to consult the original report.

## Approve visibility and review matches

1. Find the occurrence by its ID or date. Check the original source.
   Enter a display title safe for the selected audience. Choose
   **Administrators** or a single active team. Save. **Hidden** immediately
   withdraws permission and clears the title. Even administrators need
   membership to see team-only attendance on a contact. When groups from
   sign-in decide the teams, those teams count.
2. For a Zoom instance that corresponds to an Event occurrence, select
   **Same occurrence in Event**. Each instance can be paired once. Each
   source needs its own approval. Readers see only the sources permitted
   to them. If both are permitted, Event supplies the title and date.
   Withdrawing one source leaves the other subject to its own audience.
3. Choose **Review matches**. Check the source reference independently,
   especially for guests without an email address. A name or an email match
   alone never links a person. Choose an existing contact, explicitly
   create a contact or dismiss the match. The administrator must have write
   access. CRM rechecks duplicate primary and additional addresses. Resolve
   duplicates in Contacts first. New contacts follow normal validation,
   ownership and contact-created notifications. Attendance details stay out
   of those notifications.
4. For a mistaken assignment, choose **Correct a mistaken link**, select
   the contact and return it to review. This retracts that source's link.
   Review the source again. The original email hint is discarded after a
   decision.

Only an established Zoom user UUID within the same installation, with the
same email still on the linked active contact, can carry a reviewed link
into another occurrence. Anonymous join IDs stay local to the occurrence.
When multiple joins are linked to one contact they produce one activity.
If an identity hint changes, CRM sends it back for review.

## Privacy and deletion

- CRM stores occurrence IDs, source links, dates, approvals, participant
  references, revisions and decisions. It does not retain source titles,
  display names, joining URLs, recordings, transcripts or form answers.
  Only unresolved rows have an encrypted email hint. Stale unresolved rows
  are dismissed by hourly cleanup after 30 days.
- Linked rows keep the contact ID and an email digest for corrections.
  Dismissed and withdrawn references prevent replay. Occurrences and their
  evidence expire after 730 days. Disconnecting a source deletes its local
  history, including dismissal markers. Reconnecting can import historical
  matches again. Contacts are kept. Deleting a contact hides its activity.
- The private review queue requires an administrator's session. Only a
  signed-in person who can read the contact and belongs to the approved
  audience can see attendance on `GET /api/v1/activities`. The source
  enforces access when opening a link. Organization timelines, exports,
  activity webhooks, API keys, dashboard feeds and AI tools receive no
  imported attendance. No raw attendance payload is stored in the job queue.

## Operator command and API

`cli settings show attendance` returns the same source status, occurrence IDs,
versions and approvals as `GET /api/v1/attendance/settings`. Apply a single
action as JSON on standard input with `cli settings apply attendance` or
send it to `PUT /api/v1/attendance/settings`. Omit saved secrets to retain
them. The CRM OpenAPI document describes all actions, including approval,
disconnect, discovery and retry. Normal administrators see occurrences
without source settings. They can approve occurrences and review matches.
Only superadmins and the operator can configure, discover or retry sources.

```json
{
  "action": "zoom",
  "accountId": "example-account",
  "clientId": "example-client",
  "clientSecret": "<client secret>",
  "webhookSecret": "<webhook secret token>",
  "meetingIds": ["12345678901"]
}
```
