# Segments and mailings

**Segments** works independently of Mailings. Managers and administrators can also [invite a segment to an event](events.md).

A **segment** is a named group of contacts. A **mailing** is one email sent to
many contacts at once: the people in a segment,
contacts matching conditions, or contacts you pick. The CRM sends each
recipient a personal copy, keeps a report of what happened to every message
and logs each message on the contact's timeline.

Segments and mailings have an owner and a team and can be shared like
[records](../records.md). Whatever you do with them, you only ever reach the
contacts **you** can read.

## Segments

Open **Segments → New segment** and choose a type:

| Type        | Who is in it                                                                                                            |
| ----------- | ----------------------------------------------------------------------------------------------------------------------- |
| **Static**  | The contacts you add. They stay until someone removes them (or the contact is deleted).                                 |
| **Dynamic** | The contacts that match **conditions**, for example "City is Springfield and Tags has any of donor". It updates itself. |

Conditions use the same filter builder as the contact list: groups of
conditions joined with **And** or **Or**. While you edit, the segment shows how
many contacts you can read match, and the first few names. A condition without
a value is marked; the segment can be saved once it is complete or removed. A
dynamic segment without any condition holds all contacts.

On a contact's **Overview**, **Segments** lists the groups you can see that
include this person. Choose **Add to segment** to search for a static group
or create one. Use the remove button beside a static group to take the
contact out of it. You need write access to the segment and read access to
the contact. Dynamic memberships follow the saved conditions. If a condition
stops working, the overview flags that the list may be incomplete.

On a segment's page:

- **New mailing** opens the editor with this segment selected. You can
  change the audience before sending. Searching the member list on the
  segment page has no effect on the audience.
- **Contacts** lists the members you can read, with search. In a static
  segment, **Add contact** adds one; the button next to a contact removes it.
  To add many at once, select them in the **contact list** and choose **Add to
  segment** (an existing static segment you can change, or a new one).
- **Conditions** (dynamic segments) can be changed by people with write
  access; **Save conditions** applies them.
- **Copy as static segment** saves who is in the segment right now as a new
  static segment, for example to send a follow-up to exactly the same people.
- **Used by** lists the mailings that use the segment.
- The number of contacts counts the ones **you can read**, like the contact
  list on the page, so colleagues can see different numbers. For administrators
  it is updated whenever the segment changes and every hour (dynamic segments
  change when contact data changes); for everyone else it is counted on the
  spot.

A segment can't be deleted while a scheduled mailing
uses it.

**When conditions stop working.** If an administrator removes a custom field
or changes its type, a condition on it may no longer make sense ("Level is
greater than 5" on a field that is now text). The segment then shows _These
conditions no longer work_ with the reason, its contact list and mailings to it
are refused with that message. Administrators still see the last count, everyone
else sees 0. Fix the conditions to use it again.

## Writing a mailing

**Mailings → New mailing** opens three steps. People with the **member** role
or higher write mailings; sending and scheduling needs the **manager** role.

### 1. Content

- **Name**: for you and your team; recipients don't see it.
- **Template** (optional) copies a template's subject and message.
- **Sender**: the email account it goes out through; by default the default
  account of the mailing's team, otherwise the organization's. The default of a
  team you are not in works only when someone in that team chose it here;
  otherwise choose another account before sending.
- **Subject** and **Message**, with **merge fields** from the insert menu
  (see [Merge fields](../email.md#merge-fields)): `{{contact.firstName}}`,
  `{{organization.name}}`, `{{sender.name}}` and so on. A text written through
  the API can have tables, images or code, which the editor can't keep. It is
  shown as a preview and stays as it is; **Edit anyway** names what is removed
  before you go on. Templates and emails work the same way.
- **Tracking** (both off by default):
  - **Count opens** adds an invisible image. Many mail programs block images,
    so the number of opens is a lower bound.
  - **Count clicks** sends links through the CRM first (`/public/t/c/…`), then
    on to their address.

**Next** saves the draft. Until it is sent, a draft can be changed freely.

Several people can work on a shared draft, one after the other. An open page
takes over what others save as long as nothing is edited on it. If somebody
else saves while you edit, your text stays on the page and can't overwrite
the newer draft: **Reload** loads the newer draft and discards your changes.

### 2. Audience

Choose who receives it:

| Audience                         | Recipients                                                |
| -------------------------------- | --------------------------------------------------------- |
| **Segment**                      | everyone in the segment at the moment the mailing is sent |
| **Contacts matching conditions** | contacts matching the conditions at the moment it is sent |
| **Chosen contacts**              | the contacts you pick (up to 10,000)                      |

The panel next to it counts the recipients live. Contacts **you can't see** are
left out; how many is not shown. It warns about:

- addresses that **opted out** (unsubscribed, bounced or complained): they are
  skipped;
- contacts **without an email address**;
- contacts that **share an address**: the address gets one message.

You can't continue without at least one recipient. An audience that is not
complete, for example **Segment** without a chosen segment or a condition
without a value, is not saved; the app says so.

### 3. Review

- **Preview as** shows the message for a contact you choose, or with example
  values, exactly as it will be sent (including the unsubscribe footer).
- **Send test to me** sends one copy to your own address. Its subject starts
  with `[Test]`, merge fields use the previewed contact, there is no tracking
  and its unsubscribe link does nothing. The same sender rules apply as for
  **Send now**. If the chosen account is off or you can't use the team's
  default account, the CRM explains why and asks you to choose another.
- **Send now** or **Schedule** (managers): a scheduled mailing starts within a
  minute of its time. Who receives it is decided then, not when you schedule
  it. **Cancel schedule** turns it back into a draft. If somebody changed the
  mailing after this page showed it, nothing is sent: check the newer version
  and send it then.

A scheduled mailing starts with the rights of the person who scheduled it, so
the CRM checks these rights again when it is due:

- They may no longer send mailings (deactivated, or not a manager any more):
  the mailing **fails** at once.
- Their rights can't be confirmed: the mailing stays **Scheduled**, its page
  shows why, and the CRM tries again every five minutes. After 24 hours it
  fails. Nothing is sent before the rights are confirmed.

With single sign-on through an [external provider](../staff-identity.md#external-provider),
rights are confirmed only for the time set in `maxAgeSeconds` after a sign-in.
A mailing due later than that waits until the person who scheduled it signs in
to the CRM again. With Meldgrove IAM the CRM asks IAM itself; a new sign-in is
needed only when the person's groups or access changed.

A mailing that failed before it started can go back to draft with **Change and
send again** (managers).

Members see a note instead and can **share** the draft with a manager.

## What happens when a mailing is sent

1. The recipients are fixed: the audience's contacts the sender can read, with
   a primary email address, one message per address. Each recipient keeps the
   merge field values of that moment, so later edits to a contact don't change
   what was sent.
2. Addresses on the suppression list are recorded as **skipped** and never
   receive it.
3. The messages go out in the background, in batches, within the sending
   account's limit of messages per minute (see
   [Sending limits](../email.md#sending-limits)). A large mailing to a slow
   account simply takes longer. Every batch keeps the account or system
   email selected when the mailing started, even if the default changes.
4. Every message carries a personal unsubscribe link: in the body (your own
   `{{unsubscribe.url}}` link, or a short footer the CRM adds when the message
   has none) and in the `List-Unsubscribe` headers that mail programs use for
   their unsubscribe button.
5. Each sent message appears in the email log and as a **Mailing** entry on
   the contact's timeline.
6. When nothing is left to send, the mailing is **Sent** (or **Failed** when
   messages were attempted and none could be sent), the `mailing.sent`
   [webhook](../webhooks.md) fires, and the owner and the person who sent it
   get a notification.

### The report

A mailing's page shows its progress (it refreshes by itself while sending),
the counters and every recipient with their status:

| Status              | Meaning                                                                                                                                    |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Waiting / Sending   | not sent yet / being handed to the mail server                                                                                             |
| Sent                | the mail server accepted it                                                                                                                |
| Bounced             | reported back as undeliverable (by [delivery events](../email.md#delivery-events))                                                         |
| Failed              | refused by the mail server, or still refused after retries                                                                                 |
| Skipped (opted out) | the address is on the suppression list                                                                                                     |
| Unclear             | sending was interrupted, or the mail server did not confirm the message; it may have gone out, so it is **never sent again** automatically |
| Cancelled           | the mailing was cancelled before this recipient's turn                                                                                     |

With tracking on, the report also counts **unique opens and clicks**: the
first open and the first click of each recipient (a click counts as an open,
too).

- **Retry failed** (managers) sends to the failed recipients again, for
  example after an account's password was fixed. Unclear recipients are not
  retried.
- **Cancel mailing** (managers) stops a mailing while it is sending:
  recipients who didn't get it yet become **Cancelled**; messages already sent
  stay sent. A cancelled mailing can't be resumed.
- Deleting a mailing removes it and its report (not while it is scheduled or
  sending); the sent messages stay in the email log. The links in these
  messages keep working; opens and clicks are no longer counted.

### Failures and retries

- A **permanent** refusal by the mail server (a `5xx` answer such as "no such
  mailbox") fails that recipient at once.
- A **temporary** problem (a `4xx` answer, a connection error, a rejected
  login) is retried later with growing pauses (1, 2, 4, 8 and 16 minutes); the
  other recipients go first. After about half an hour without any message
  getting through, the remaining recipients of that batch fail and can be
  retried with **Retry failed**.
- When the mailing's **email account is switched off**, the mailing stops: the
  recipients left fail with that reason, and no other account takes over.
  Switch the account on and choose **Retry failed**. An account can't be
  deleted while a scheduled or sending mailing uses it. If the CRM recorded
  that someone chose the account, deleting it prevents future retries.
- If nobody chose an account, **Retry failed** keeps an active account. If the
  mailing used system email or its automatic account is off or gone, the CRM
  checks the current default. If that would change the sender, wait until the
  mailing finishes and retry then.
- Older mailings may lack a record of how the account was chosen. A retry
  keeps the linked account, which must be active. If there is no linked
  account, the CRM checks the current default.
- Nobody gets the same mailing twice: a recipient is marked before its message
  is handed over and after it was accepted. If the CRM stops in between, or the
  mail server got the message but its answer is missing (none within 10
  minutes, or the connection closed), the recipient becomes **Unclear** instead
  of being sent again. The other recipients of the batch then wait as after a
  temporary problem. After a crash of the CRM they go out about half an hour
  later.

## For integrators

Every screen uses the REST API (`/api/v1`, see [the API reference](../api.md)).
API keys need `segments:read` / `segments:write` or `mailings:read` /
`mailings:write`, plus `contacts:read` for anything that lists contacts. Sending and scheduling need a key with the
manager role. Test copies are for signed-in people only.

To reuse a group in another app, search with `GET /segments?q=…` and keep
the selected segment's ID. Read `GET /segments/{id}/members` with `page`
and `pageSize` (up to 200) for the current contacts. The API key needs
both `segments:read` and `contacts:read` and access to the records.
Membership alone does not mean someone can receive email. The list
includes people without an address and people who opted out. For a CRM
mailing, pass the segment ID as the audience so the CRM checks addresses
and opt-outs at send time.

| Endpoint                                                 | Purpose                                                  |
| -------------------------------------------------------- | -------------------------------------------------------- |
| `GET /segments`, `POST /segments`                        | list (search `q`, `type`, `minAccess`) and create        |
| `GET /contacts/{id}/segments`                            | memberships and whether the list is incomplete           |
| `GET`, `PATCH`, `DELETE /segments/{id}`                  | one segment (`filterProblem` explains broken conditions) |
| `GET /segments/{id}/members`                             | contacts you can read, paged, with `q`                   |
| `POST`, `DELETE /segments/{id}/members` `{ contactIds }` | add / remove contacts of a static segment                |
| `POST /segments/preview` `{ filters }`                   | count and sample of a filter                             |
| `POST /segments/{id}/snapshot` `{ name? }`               | copy into a new static segment                           |
| `GET /segments/{id}/usage`                               | mailings using it                                        |
| `GET /mailings`, `POST /mailings`                        | list (`status`, `q`) and create a draft                  |
| `GET`, `PATCH`, `DELETE /mailings/{id}`                  | one mailing; content changes only as a draft             |
| `POST /mailings/{id}/audience-preview` `{ audience? }`   | recipient counts and sample                              |
| `POST /mailings/preview`                                 | render a subject and body for a contact                  |
| `POST /mailings/{id}/test` `{ contactId? }`              | test copy to yourself                                    |
| `POST /mailings/{id}/send` `{ scheduledAt? }`            | send now or schedule                                     |
| `POST /mailings/{id}/cancel`                             | unschedule, or stop sending                              |
| `POST /mailings/{id}/back-to-draft`                      | reopen a mailing that failed before it started           |
| `POST /mailings/{id}/retry-failed`                       | queue failed recipients again                            |
| `GET /mailings/{id}/recipients`                          | recipients (`status`, `q`), paged                        |

An audience is one of:

```json
{ "kind": "segment", "segmentId": "…" }
{ "kind": "filter", "filters": { "connector": "and", "groups": [ … ] } }
{ "kind": "contacts", "contactIds": ["…", "…"] }
```

Developers: other modules start a mailing with `startMailing(db, ctx, input)`
(`apps/server/src/modules/mailings/start.ts`) inside their own transaction,
with optional `recipientMergeData` for extra merge fields per recipient.
