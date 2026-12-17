# Forms

Forms collect answers on a public page: sign-ups, feedback, requests,
volunteer offers. Every answer is stored as a **submission**. A form can also
turn submissions into contacts: a new email address creates a contact, a known
one links the submission to the contact that already has it.

Forms have an owner and a team and can be shared like
[records](../records.md). Their public pages follow the rules in
[Public pages](../public-pages.md): they work without cookies or trackers, in
English and German, with rate limits, a hidden spam trap and an optional
security check.

## Creating a form

Open **Forms → New form** and enter:

- **Title**, and optionally a **Description** shown below it on the page.
- **Language**: the language of the page's buttons and messages when neither
  the link (`?lang=de`) nor the visitor's browser picks one. Your own texts
  (title, questions) appear exactly as you write them.
- **What happens with answers**: **Store answers only**, or **Also create or
  link contacts**. The second choice starts the form with questions for email,
  first and last name, already connected to the contact's fields.

New forms are drafts: their page answers "Page not found" until you publish.
You own the forms you create.

## Questions

The **Build** tab lists the questions on the left and shows a live
**preview** of the page on the right (on small screens, below).

| Type            | The visitor…                        | Stored as             |
| --------------- | ----------------------------------- | --------------------- |
| Short text      | types one line (up to 500 chars)    | text                  |
| Long text       | types several lines (up to 10,000)  | text                  |
| Email           | types a valid email address         | text                  |
| Phone           | types a phone number                | text                  |
| Number          | types a number                      | number                |
| Date            | picks a date                        | `YYYY-MM-DD`          |
| Single choice   | picks one option (radio buttons)    | the option's value    |
| Multiple choice | ticks any number of options         | list of option values |
| Dropdown        | picks one option from a list        | the option's value    |
| Checkbox        | ticks one box (e.g. "Send me news") | yes or no             |

A number is read the way the page language writes it: `1.500,50` on a German
page, `1,500.50` on an English one. When it is unclear, the page asks again.

- **Add question** opens the editor: the question, an optional help text,
  **Required**, and for choice questions the **options** (Enter in the last
  option adds the next one; reorder and remove with the buttons next to it).
- **Reorder** questions by dragging the handle, with the arrow buttons, or
  with the keyboard: focus the handle, press Space or Enter, move with the
  arrow keys, press Space or Enter again to drop (Escape cancels).
- Edits are a draft until you choose **Save changes**; **Discard** goes back
  to the saved questions. Unsaved edits survive switching tabs.

### Changing a form people already answered

Every question has a permanent id, and every option a permanent value; the
answers refer to them. That keeps earlier answers readable when you edit:

- Rewording a question or an option changes the label everywhere, also in
  earlier answers.
- **Removing** a question that people answered keeps it as a _removed
  question_: its answers stay in the submission details and in exports
  (marked "removed"). Questions nobody answered are simply gone.
- Removing an option works the same way: earlier answers keep its label.
- A question with answers keeps its **type**. To ask differently, add a new
  question and remove the old one.

Changes to a published form apply to its page as soon as you save.

## Publishing, closing and reopening

| Status        | The public page                         | How to get there               |
| ------------- | --------------------------------------- | ------------------------------ |
| **Draft**     | "Page not found"                        | every new form, every copy     |
| **Published** | shows the form and accepts submissions  | **Publish** (needs a question) |
| **Closed**    | says the form isn't accepting responses | **Close form**                 |

**Reopen** publishes a closed form again. A submission sent while the form
is being closed is refused with the same "not accepting responses" message.

**Duplicate** (in the **⋯** menu or the form list) creates a draft copy with
the same questions and settings, owned by you. **Delete form** removes the
form and its page; this needs manage access. Submissions of a deleted form
stay in the database but can no longer be opened.

## Settings

- **Address**: the last part of the public link
  (`…/public/forms/<address>`): lowercase letters, digits and hyphens, unique
  among forms that are not deleted. Changing it breaks links you shared.
- **Thank-you message**: shown after sending. Empty: a short default text in
  the visitor's language. Line breaks are kept.
- **Security check**: the visitor's browser solves a small puzzle before
  sending (see [Public pages](../public-pages.md#abuse-protection)). It is on
  for new forms. It needs JavaScript; turn it off if your visitors can't use
  JavaScript, and rely on the rate limit and spam trap.
- **Contacts**: what happens with answers, which contact field each answer
  fills, and **tags for new contacts**.
- **Owner and team**: the owner is notified of new submissions; new contacts
  get the form's owner and team. Changing them needs manage access.

## Contacts from submissions

With **Also create or link contacts**, choose under **Contact fields** which
question fills which field of a new contact. A required **Email** question
must fill the contact's email; everything else is optional, and each contact
field can be filled by one question only.

| Contact field                    | Questions that can fill it |
| -------------------------------- | -------------------------- |
| Email                            | Email                      |
| First name, last name, job title | Short text                 |
| Phone                            | Phone, short text          |
| Custom field: text               | Short text, email, phone   |
| Custom field: long text          | Short text, long text      |
| Custom field: email / phone      | Email / phone              |
| Custom field: number, currency   | Number                     |
| Custom field: date               | Date                       |
| Custom field: yes/no             | Checkbox                   |

Choice questions and other custom field types can't fill contact fields; their
answers stay in the submission. If a question you connected is removed, or a
custom field is archived, the connection is dropped. You can't connect a
question to a field that only others [may change](../records.md#custom-fields);
connections that are already there keep working, and a copy of the form leaves
them out. A custom field's own
rules (pattern, minimum, maximum) still apply: a value it refuses is left out
of the new contact, never out of the submission.

When someone sends the form:

- **New address**: a contact is created with the connected answers, the
  form's owner and team, its tags, and the source "form". The submission
  shows **New contact**.
- **Known address** (a contact's primary or additional email): the
  submission is linked to that contact, and **the contact is not changed** —
  not even empty fields. Anyone can type someone else's address, so the
  submission shows **Unverified match**. Copy answers you trust into the
  contact yourself.

Either way the contact's timeline gets a **form submission** entry with the
answers. Only people who can read the form see that entry. The visitor sees
the same thank-you page in both cases, so the page never reveals whether an
address is known.

A contact's page lists everything the contact sent under **Form
submissions** (forms you can read only).

## Submissions

The **Submissions** tab lists submissions, newest first, with the first
answers and the contact. Search the answers, or filter by **New contact**,
**Unverified match** or **No contact**. Select the date to open a submission:
every answer by question (removed questions last), the contact and the
language the page was shown in.

- **Delete submission** (needs manage access) removes the answers for good,
  together with the timeline entry on the contact and its webhook deliveries.
  The contact stays.
- **Export CSV** downloads the search or filter shown: one column per
  question (removed questions marked), the submission time, the language, the
  contact's name, a link to the contact and the outcome. Cells that start like
  a spreadsheet formula get a leading `'`. Exports are limited to 10,000 rows,
  are recorded in the audit log, and aren't available to viewers.

The form's owner gets a notification for new submissions (at most one a
minute per form).

## Sharing the form

### The public link

The **Share** tab shows the link with **Copy link** and **Open page**. Add
`?lang=en` or `?lang=de` to send it in a particular language.

### Embedding on a website

**Embed on a website** shows code like this:

```html
<iframe
  src="https://crm.example.org/public/forms/volunteer-sign-up?embed=1"
  title="Volunteer sign-up"
  width="100%"
  height="760"
  style="border:0;max-width:760px"
  loading="lazy"
></iframe>
```

- `?embed=1` shows the form without the header and footer of the public site.
  The thank-you page stays embedded; links (such as the privacy policy) open
  in a new tab.
- Adjust `height` to your form; the frame doesn't resize itself.
- Add `&lang=de` to fix the language.
- Only form pages (`/public/forms/…`) may be shown in a frame on other
  websites; every other page of the CRM refuses to be framed.

### Who can see and change the form

| Access | Allows                                                               |
| ------ | -------------------------------------------------------------------- |
| read   | see the form, its submissions and its share settings                 |
| write  | also edit, publish, close, reopen                                    |
| manage | also delete the form and submissions, change owner, team and sharing |

The owner has manage access, the form's team write access (team leads and
managers manage). **Manage access** in the Share tab gives people, teams,
API keys or everyone in the organization access. Viewers can read but never
change forms. Members and above can create forms.

## Automation

Each submission sends the `form.submission_created` [webhook](../webhooks.md)
event; a new contact also sends `contact.created`.

```json
{
  "id": "1d0f6f3a-…",
  "form": { "id": "5b8e…", "title": "Volunteer sign-up", "slug": "volunteer-sign-up" },
  "answers": { "b3f9a1c2d4": "ada@example.org", "c71e0a9f12": ["sat", "sun"] },
  "answersByLabel": { "Email": "ada@example.org", "Days": ["Saturday", "Sunday"] },
  "contactId": "8a2c…",
  "contactOutcome": "matched",
  "locale": "en",
  "createdAt": "2027-03-14T09:30:00.000Z"
}
```

`answers` uses question ids and option values (stable); `answersByLabel` uses
the labels at the time of sending (repeated labels get " (2)", " (3)").

## REST API

Paths are relative to `/api/v1` ([API](../api.md)). API keys need
`forms:read` or `forms:write` and access to the form (share it with the key).
Without `contacts:read`, submissions don't show which contact they belong to.

| Endpoint                              | Purpose                                                 |
| ------------------------------------- | ------------------------------------------------------- |
| `GET /forms`                          | Forms you can read (`q`, `status`, `page`, `pageSize`)  |
| `POST /forms`                         | Create a draft                                          |
| `GET /forms/{id}`                     | A form with questions, removed questions and settings   |
| `PATCH /forms/{id}`                   | Change a form                                           |
| `DELETE /forms/{id}`                  | Delete a form (manage access)                           |
| `POST /forms/{id}/publish`            | Publish a draft                                         |
| `POST /forms/{id}/close`              | Close a published form                                  |
| `POST /forms/{id}/reopen`             | Reopen a closed form                                    |
| `POST /forms/{id}/duplicate`          | Copy as a new draft                                     |
| `GET /forms/{id}/submissions`         | Submissions, newest first (`q`, `outcome`, `page`)      |
| `POST /forms/{id}/submissions/export` | CSV (`{ "q", "outcome" }`)                              |
| `GET /submissions/{id}`               | One submission with every question its answers refer to |
| `DELETE /submissions/{id}`            | Delete a submission (manage access on the form)         |
| `GET /submissions?contactId=`         | A contact's submissions (also needs `contacts:read`)    |

`PATCH` with `fields` replaces the questions: send every question that stays,
with its `id`; leave out `id` (and option `value`) for new ones. For example:

```json
{
  "fields": [
    { "id": "b3f9a1c2d4", "type": "email", "label": "Email", "required": true },
    {
      "type": "multiple_choice",
      "label": "Which days can you help?",
      "options": [{ "label": "Saturday" }, { "label": "Sunday" }]
    }
  ],
  "contactMode": "contact",
  "contactMapping": { "b3f9a1c2d4": "email" }
}
```

Mapping targets are `email`, `firstName`, `lastName`, `phone`, `jobTitle` and
`custom.<key>` for contact custom fields. Errors name the problem per path,
for example `fields.1.options` or `contactMapping.b3f9a1c2d4`.
