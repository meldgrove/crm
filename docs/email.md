# Email

The CRM sends email through any SMTP server and logs mail it receives from any
mail server, over IMAP or a webhook. This page covers:

- [Email accounts](#email-accounts): SMTP for sending, IMAP for reading logged mail
- [Sending email](#sending-email): one-to-one email, templates, signature, sending limits
- [Merge fields](#merge-fields)
- [Logging mail](#logging-mail): BCC, forwarding, IMAP polling, the inbound webhook
- [Sender authentication](#sender-authentication)
- [Delivery events](#delivery-events)
- [Unsubscribe and suppression](#unsubscribe-and-suppression)
- [For developers](#for-developers)
- [Troubleshooting](#troubleshooting)

## Email accounts

Superadmins manage accounts in **Administration → Email accounts**. An account is a
sender address with its SMTP server and, optionally, a logging mailbox.

| Field                         | Meaning                                                                                                                                       |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Name                          | Shown to people choosing a sender.                                                                                                            |
| Used by                       | The whole organization, or one team.                                                                                                          |
| Sender name, sender address   | The `From` of messages sent through the account.                                                                                              |
| Reply-to address              | Optional. Without it, replies to one-to-one email go to the person who wrote it.                                                              |
| Default account               | Used when nobody picks an account. There is one default per team and one for the organization; setting a new default clears the previous one. |
| Messages per minute           | The account's send limit (see [Sending limits](#sending-limits)).                                                                             |
| Trusted authentication server | Optional; see [Sender authentication](#sender-authentication).                                                                                |

Passwords are stored encrypted with `ENCRYPTION_KEY` and are never returned by
the API; it only says whether one is stored. When editing, leave a password
empty to keep it, or remove it explicitly. A new SMTP or IMAP host needs its
password again, so that a saved password never goes to another server.

**Which account sends a message:** the account chosen in the compose dialog;
otherwise the default account of one of the sender's teams; otherwise the
organization's default. When no account applies (for example before the
first account exists), mail goes through the [system email](#system-email).

A message whose account is switched off never goes out through another one. A
single email is tried again for about half an hour and then fails; a mailing
stops (see [Failures and retries](guide/segments-and-mailings.md#failures-and-retries)).
An account that a scheduled or sending mailing uses can't be deleted. Single
emails queued for a deleted account go out through the default account.
A mailing test copy keeps its sender and fails if that account is deleted.

### SMTP

| Security | Usual port | Notes                                                      |
| -------- | ---------- | ---------------------------------------------------------- |
| TLS      | 465        | Encrypted from the first byte ("SMTPS").                   |
| STARTTLS | 587        | Plain connection upgraded to TLS; the upgrade is required. |
| None     | 25 or 1025 | Only for development (for example a local test server).    |

User name and password are optional for servers that accept unauthenticated
mail from the CRM's address.

**Send test email** sends a message through the account to the administrator
who clicks it, and shows the server's answer, without the login, if it refuses
the message.

### System email

The **System email** card under **Administration → Email accounts** holds the
mail server of every message no account applies to: invitations and password
links before the first account exists, and one-to-one email and mailings while there is no default account.

| Field    | Meaning                                                                                                                                                                                                                                                                                                          |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SMTP URL | `smtps://user:password@smtp.example.org:465` (TLS) or `smtp://user:password@smtp.example.org:587` (STARTTLS when the server offers it; add `?requireTLS=true` to insist). Encode special characters in the user name and password: `@` as `%40`, `/` as `%2F`. Stored encrypted; the page shows only the server. |
| Sender   | `Example Nonprofit <crm@example.org>` or a bare address. Without one: `no-reply@<host of APP_URL>`, named `APP_NAME`.                                                                                                                                                                                            |

After `?`, the URL may have these options: `requireTLS`, `ignoreTLS`, `name`,
`authMethod`, `pool`, `maxConnections`, `maxMessages`, `connectionTimeout`,
`greetingTimeout`, `socketTimeout`, `tls.rejectUnauthorized` and
`tls.servername` (see [Nodemailer](https://nodemailer.com/smtp)).

**Send test email** sends a message through the saved server to the
administrator who clicks it. On the server:
`cli settings apply system-email` and `cli settings test system-email`
([Deployment](deployment.md#settings-from-the-command-line)).

If the saved URL can't be read because `ENCRYPTION_KEY` changed, messages wait
until it is entered again; they don't fail.

### IMAP

Turn on **Read logged mail over IMAP** to have the CRM read a logging mailbox
every minute.

| Security | Usual port                    |
| -------- | ----------------------------- |
| TLS      | 993                           |
| STARTTLS | 143 (the upgrade is required) |
| None     | 143, development only         |

**Mailbox** is the folder to read, `INBOX` by default. **Test IMAP** connects,
opens the folder and reports how many messages it holds.

Use a mailbox that exists only for logging: the CRM flags every message it
stored as read (`\Seen`).

## Sending email

### One-to-one email

People with the member role or higher write email from the **Emails** page or
from a contact (**Send email**). They need read access to every contact they
write to; addresses without a contact work too. An address that belongs to
a contact the writer can read is linked to it and fills in its merge fields;
an API key links addresses only with `contacts:read`. The dialog offers a
template, the sender account (when there is a choice), a rich-text editor
with merge fields, and a preview.

- The organization's email signature (**Administration → Settings**) is added at the end.
- Merge fields about the recipient (`contact.*`, `organization.*`,
  `unsubscribe.*`) need exactly one recipient; with several recipients the
  message is refused until those fields are removed.
- The `From` name is the writer's name with the account's address; replies go
  to the account's reply-to address, or else to the writer.
- Messages are queued and sent by the worker with retries. Once sent, the
  message appears in the email log and as an `email` entry on each recipient
  contact's timeline. A message that still fails after its last attempt, or
  that the mail server refuses for good (a `5xx` answer such as "no such
  mailbox"), is logged with the status _failed_. When the mail server got the whole message
  but did not confirm it (no answer within 10 minutes, or the connection
  closed), the message may have arrived: it is logged as _unknown_ and not sent
  again. Ask the recipient before sending it once more. **Administration →
  Status** counts these messages, also invitations and password links.
- A worker can stop during a send, even before the mail server receives it.
  The CRM never retries an interrupted send automatically. Every five minutes,
  the worker marks sends older than 30 minutes as _unknown_; a mailing then
  continues with its other recipients. Check
  **Administration → Status** for counts and the worker log for the message
  kind and queue ID. An interrupted send may have no timeline entry. Check
  delivery before sending another copy.
- Addresses that unsubscribed or bounced still receive one-to-one mail; the
  dialog warns about them. Only mailings skip suppressed addresses.
- **Reply** on a received message keeps the conversation: the answer carries
  `In-Reply-To` and appears in the same thread.

### Templates

**Emails → Templates** holds reusable subjects and bodies, filed under
categories. Templates follow the sharing rule: the owner and their team (when
the template belongs to one) and anyone it is shared with can use it; the
owner and people with manage access change or delete it. Every member can
create templates. Bodies are sanitized; unknown merge fields are refused when
saving.

The preview renders the template for a contact you can read, or with example
values.

### Sending limits

Each account has a limit in messages per minute (`sendRatePerMinute`, default
120). The limit is counted in PostgreSQL, so every web and worker process
shares it. When the limit is reached, the message's job is rescheduled for the
next minute instead of failing; nothing is lost and no attempt is used up.
Set the limit to what your mail provider allows.

## Merge fields

Placeholders in subjects and bodies are filled in for each recipient. They
have the form `{{namespace.field}}`: a lowercase namespace and a camelCase
field. Spaces inside the braces are allowed (`{{ contact.firstName }}`).

| Field                     | Value                                           |
| ------------------------- | ----------------------------------------------- |
| `{{contact.firstName}}`   | First name                                      |
| `{{contact.lastName}}`    | Last name                                       |
| `{{contact.name}}`        | First and last name                             |
| `{{contact.email}}`       | Primary email address                           |
| `{{contact.salutation}}`  | Salutation                                      |
| `{{organization.name}}`   | The contact's primary organization              |
| `{{sender.name}}`         | The person sending (or the organization's name) |
| `{{sender.email}}`        | The address of the person sending               |
| `{{sender.organization}}` | The name of the organization that runs the CRM  |
| `{{unsubscribe.url}}`     | The recipient's unsubscribe link                |

- A field without a value (a contact without a salutation) becomes empty.
  The organization name is also empty if the sender cannot read the organization.
- An unknown placeholder (`{{first_name}}`) is reported by the preview and
  refused when saving a template or sending.
- Values are plain text. In HTML bodies they are HTML-escaped, so a name can
  never become markup; in subjects and the text version they appear as they
  are (line breaks in subjects become spaces).
- A link can point to a merge field: write `{{unsubscribe.url}}` as the link
  address in the editor.

## Logging mail

Logging puts mail that people exchange with contacts in their regular mail
program on the contacts' timelines. Each account can have one logging mailbox
(IMAP) and an inbound webhook.

### How people log mail

- **Sent mail:** add the logging address as BCC. The CRM logs it as an email
  from the user to the contacts in To and Cc.
- **Received mail:** have the mail server _redirect_ (not forward as an
  attachment) messages to the logging address, for example with a server-side
  rule. A redirect keeps the original sender, headers and signature, so the CRM
  logs it as an email from the contact to the user. A message forwarded as an
  attachment or with "Fwd:" is logged as the user's own message.

### What gets logged

The worker parses each message (MIME), checks it, and records the outcome on
the inbound message (status `processed`, `ignored` with a reason, or `failed`).

1. **Duplicates** are skipped: a message whose Message-ID was received or logged
   before (`duplicate`).
2. **Sender authentication** must pass (`sender_not_authenticated`), see below.
3. **Whose mail it is:**
   - From is an active user → the user wrote to the external people in To and Cc.
   - Otherwise an active user is in To or Cc → an external person (From) wrote
     to that user (`no_user` when nobody is).
   - Mail among staff only is never logged (`internal_only`): users, the
     logging mailbox itself, and addresses at the organization's own domains
     (the domains of user addresses; the domains of free public mail
     services don't count as own domains).
4. **Contacts:** external addresses are matched against active contacts by
   primary and additional addresses. With the setting **Create contacts from
   logged emails** on (**Administration → Settings**), unknown addresses become new contacts
   owned by the user, marked as created automatically, with source `email`;
   they are in the audit log and send `contact.created`. No contact is
   created for the organization's own domains or for addresses such as
   `noreply@…`, bounce addresses and generated addresses. Only the first 100
   external addresses of a message are matched or created.
   A message that ends up linked to no contact is not logged (`no_contact`).
5. **Threading:** a message joins the thread of the message it answers
   (In-Reply-To and References); a `Re:` subject without those headers joins a
   thread of the last 90 days with the same subject and one of the same
   contacts.
6. The email is stored with sanitized HTML (scripts, forms, style sheets and
   unsafe styles removed; at most 300 000 characters) and its text (at most
   100 000 characters). An HTML body over 2 MB or with more than 50 000 tags
   is left out, because reading it could block the server. The email is linked
   to the contacts (`from`, `to`, `cc`), and each contact gets an `email`
   timeline entry. Attachments are not stored.

The raw message is deleted once its outcome is final (kept for failures, for
investigation). Inbound records are removed after 30 days (failed ones after
90).

When showing a logged message, images from other servers are hidden until
someone clicks **Show images**, so opening a message reveals nothing to its
sender. Messages are shown in a sandboxed frame without scripts.

### IMAP polling

Every minute, each active account with IMAP turned on is polled by one worker
at a time (a job queue per account plus a database lock). A poll reads the
messages with a UID above the last one stored, stores each raw message
together with the new last UID, then flags it as read. The first poll, and a
poll after the server changed the mailbox's UIDVALIDITY, reads the unread
messages. A dropped connection loses nothing: the next poll continues after
the last stored message. At most 200 messages are read per poll; messages
larger than 10 MB are skipped (`too_large`). Connection problems are shown on
the account card.

Changing the IMAP host, user or folder starts a fresh read of unread messages.
A poll of the old mailbox cannot advance the new mailbox's position. For mail
without a usable Message-ID, IMAP treats identical raw messages on the same
account as duplicates while the inbound record exists. Webhooks still accept
repeated deliveries without a Message-ID.

### Inbound webhook

Instead of IMAP, a mail server can post each received message to the CRM.
Generate the account's webhook secret with **Generate webhook secret** (it is
shown once; generating a new one stops the old one).

```
POST /api/v1/inbound-email/{accountId}
Authorization: Bearer <webhook secret>
Content-Type: message/rfc822

<the raw message, as received, at most 10 MB>
```

| Response                              | Meaning                                                      |
| ------------------------------------- | ------------------------------------------------------------ |
| `202 {"id": "…", "duplicate": false}` | Stored; processed in the background.                         |
| `202 {"id": null, "duplicate": true}` | This account received the Message-ID before. Nothing stored. |
| `401`                                 | Unknown or inactive account, or wrong secret.                |
| `413`                                 | Larger than 10 MB.                                           |
| `429`                                 | Too many requests from this address (600 per minute).        |

A mail server can call this from a delivery hook (a pipe transport or a
script run for each message). Post the message unchanged, with all its
headers: sender authentication depends on them.

## Sender authentication

Anyone can write any address into `From`. To keep forged messages out of the
log, a message is logged only when the From address's domain vouches for it,
the way DMARC checks it. Alignment is relaxed: `mail.example.org` and
`example.org` count as the same domain.

One of these must hold:

1. **DKIM:** the message carries a valid DKIM signature by the From domain
   (or a domain with the same organizational domain) and has exactly one From
   address. The CRM verifies it itself from DNS, following RFC 6376, 8301 and
   8463 strictly: RSA-SHA1 signatures, test keys and signatures over only part
   of the body (`l=`) don't count. Messages with more than 10 signatures are
   not checked. If a key lookup fails temporarily, processing is retried
   later.
2. **Trusted Authentication-Results:** when the account names a **trusted
   authentication server** (its `authserv-id`, for example `mx.example.org`),
   the topmost `Authentication-Results` header with that id is read. It
   passes with `dmarc=pass` for the From domain, or with `dkim=pass` or
   `spf=pass` for an aligned domain. Only set this when that server checks
   DKIM, SPF and DMARC for incoming mail and adds its header to every message.
   Its header sits above any the sender could have added, so forged headers
   are ignored.

Neither counts for a message that repeats a header it may have only once (From,
Subject, Date, To, Cc, Message-ID, In-Reply-To, References, Content-Type): a
signature still holds when someone puts a second one on top.

In practice: make sure your organization's outgoing mail is DKIM-signed for
the domain in your users' addresses. Mail from contacts is logged when their
domain signs its mail, which most providers do.

A DKIM-signed message stays valid when someone resends it unchanged, so a
recipient of a genuine message could submit it again; it is logged as the
genuine message it is, and only once. What a signature leaves out can be
changed, though: some providers don't sign To and Cc, so the recipients of a
resent message are only as reliable as the sender's signature.

## Delivery events

A mail server or relay can report what happened to sent messages. Use the
account's webhook secret.

```
POST /api/v1/email-events/{accountId}
Authorization: Bearer <webhook secret>
Content-Type: application/json

{
  "events": [
    { "type": "delivered", "email": "ada@example.org", "messageId": "<id@crm.example.org>" },
    { "type": "bounce", "bounceType": "hard", "email": "old@example.org", "messageId": "<id2@crm.example.org>",
      "occurredAt": "2026-11-01T10:00:00Z" },
    { "type": "complaint", "email": "grace@example.org" },
    { "type": "open", "email": "ada@example.org", "messageId": "<id@crm.example.org>" },
    { "type": "click", "email": "ada@example.org", "messageId": "<id@crm.example.org>" }
  ]
}
```

| Field        | Required | Meaning                                                              |
| ------------ | -------- | -------------------------------------------------------------------- |
| `type`       | yes      | `delivered`, `bounce`, `complaint`, `open` or `click`                |
| `email`      | yes      | The recipient address                                                |
| `messageId`  | no       | The `Message-ID` of the sent message, with or without angle brackets |
| `occurredAt` | no       | ISO 8601 time; default: now                                          |
| `bounceType` | no       | Bounces only: `hard` (default) or `soft`                             |

At most 500 events per request. The answer is `{"applied": n, "ignored": m}`:
an event is applied when it suppressed an address or matched a message.

Effects:

- A **hard bounce** suppresses the address (reason `bounced`), a
  **complaint** suppresses it (reason `complained`). Soft bounces never
  suppress.
- With `messageId`, the sent message of this account is updated: `delivered`,
  `bounced` or `complained`; opens and clicks are recorded as times. A status
  never goes back (a bounced message stays bounced when a late `delivered`
  arrives).
- When the message belongs to a mailing, its recipient is marked bounced,
  opened or clicked, and the mailing's counters move once per recipient.

The CRM's own Message-IDs look like `<uuid@crm.example.org>` and are set
before the first attempt, so retries keep them.

## Unsubscribe and suppression

### Suppression

The suppression list holds addresses that mailings must skip. Reasons, from
weakest to strongest: `manual` (added by an administrator), `unsubscribed`,
`bounced`, `complained`. A stronger reason replaces a weaker one, never the
reverse.

Entries use a fingerprint of the lowercase address, so an opt-out outlives
the contact. A contact's email status shows the strongest suppression across
its primary and additional addresses. A manual suppression appears as
`unsubscribed`. Removing one suppression leaves the others in effect. The
status returns to `active` when no address is suppressed. A new status is a
change of the contact, with a history entry and a `contact.updated` webhook.

Changes to the list that affect the contact's status appear on its timeline.
Editing addresses, merging contacts or restoring a deleted contact also
recalculates the status. Mailings check the actual destination address, so
an opt-out on an additional address alone does not block the primary address.
The worker checks each address again just before sending, including opt-outs
that arrived while it sent earlier messages in the batch.

Administrators see and edit the list under **Administration → Email accounts →
Suppressions**. An entry added from an unsubscribe link of a contact that no
longer exists shows only its fingerprint.

### Unsubscribe links

Every mailing message carries a personal unsubscribe link and the headers
`List-Unsubscribe` (the HTTPS link) and `List-Unsubscribe-Post:
List-Unsubscribe=One-Click`, so mail programs can offer one-click
unsubscribe (RFC 8058).

The link's token is signed and carries the contact id and a fingerprint of the
address, never the address itself. It does not expire.

- `GET /public/unsubscribe?token=…` shows a confirmation button. Opening the
  link changes nothing, so link scanners cannot unsubscribe anyone.
- `POST /public/unsubscribe` (the button, or a mail program's one-click
  request) suppresses the address with the reason `unsubscribed` and confirms.
- An invalid or damaged link shows a neutral message. No page reveals which
  address a link belongs to.

The pages are available in English and German (`lang=de`, or the browser's
language).

## For developers

Server functions other modules use (all take the transaction they run in):

| Function                                                                | Module                 | Purpose                                                                                                                              |
| ----------------------------------------------------------------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `queueMessage(db, message)`                                             | `email/outbox.ts`      | Queue a message in the caller's transaction; `logToTimeline` with `contactId` / `contactLinks` stores it in the email log once sent. |
| `renderEmail({ subject, bodyHtml }, data)`                              | `email/merge.ts`       | Fill in merge fields, sanitize, and build the text version.                                                                          |
| `mergeDataForContact(db, contactId)`, `senderMergeData(db, sender)`     | `email/merge.ts`       | Merge field values.                                                                                                                  |
| `validateMergeFields(texts, extraKeys?)`, `registerMergeFields(fields)` | `email/merge.ts`       | Unknown placeholders; add a namespace.                                                                                               |
| `unsubscribeLink({ email, contactId, locale })`                         | `email/unsubscribe.ts` | `{ url, headers }` for a recipient.                                                                                                  |
| `isSuppressed(db, email)`, `suppressionsFor(db, emails)`                | `email/suppression.ts` | Check before sending a mailing.                                                                                                      |
| `suppress(db, { email, reason, source })`, `unsuppress(db, …)`          | `email/suppression.ts` | Change the list (marks contacts).                                                                                                    |
| `handOff(db, sender, claim)`                                            | `email/handoff.ts`     | Send a queued message at most once, within the send rate; returns what to do next (sent, unknown, refused, failed, wait).            |
| `recordEmail(db, record)`                                               | `email/log.ts`         | Store a message with thread, contact links and timeline entries.                                                                     |
| `sanitizeRichText(html)`, `sanitizeEmailHtml(html)`, `htmlToText(html)` | `core/sanitize.ts`     | Sanitizing.                                                                                                                          |

## Troubleshooting

| Symptom                                       | Likely cause                                      | What to do                                                                                                                                  |
| --------------------------------------------- | ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Test email fails with a connection error      | Wrong host, port or security                      | Compare with your provider's settings; 465 needs TLS, 587 STARTTLS.                                                                         |
| Test email fails with an authentication error | Wrong user name or password                       | Enter the password again; some providers need an app password.                                                                              |
| Logged mail doesn't appear                    | Sender authentication failed                      | The inbound message's reason is `sender_not_authenticated`: turn on DKIM signing for your domain, or set the trusted authentication server. |
| Logged mail doesn't appear                    | The sender's address isn't a user's login address | Users must send from the address of their CRM account.                                                                                      |
| Mail between colleagues isn't logged          | Intended                                          | Mail among staff only is never logged.                                                                                                      |
| No contact was created for a new address      | Setting off, own domain, or a role address        | Check **Create contacts from logged emails**; noreply and bounce addresses never become contacts.                                           |
| IMAP problem shown on the account             | Connection or login failed                        | Use **Test IMAP**; check the folder name.                                                                                                   |
| Messages wait before going out                | The account's send limit is reached               | Raise **Messages per minute** if your provider allows it.                                                                                   |
