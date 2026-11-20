# Meetings

A meeting is a date with people: a title, a start and end time, a place or a
link to a video call, the contacts taking part (**participants**), the
organizations involved and, optionally, the deal it belongs to. Meetings are
[records](../records.md): they have an owner and a team, can be shared, keep a
history, and appear in lists with filters, saved views and CSV exports.

## The meeting list

**Meetings** in the sidebar lists every meeting you can see, latest first.
The buttons above the list are quick filters:

| Filter       | Shows                                  |
| ------------ | -------------------------------------- |
| **All**      | Every meeting.                         |
| **Upcoming** | Meetings from today on, soonest first. |
| **Past**     | Meetings before today, latest first.   |
| **Mine**     | Meetings you own.                      |

A quick filter is an ordinary list filter: refine it with **Filter**, save it
as a view, or share the link. Filter by participant with the **Participants**
field, by organization with **Organizations** and by deal with **Deal**.

## Creating a meeting

Choose **New meeting** in the list, or **New meeting** in the Meetings section
of a contact, organization or deal (that record is filled in for you).

- **Title**, **Starts** and **Ends**. Times are entered in your own time zone
  (Account settings → Preferences). Changing the start moves the end along, keeping the
  length of the meeting. The end may not be before the start.
- **Location** and **Meeting link** (a link starting with `https://`, for
  example to a video call).
- **Description**: formatted text that is shared with participants in
  invitations and calendar files.
- **Participants** and **Organizations**: search by name. You can only add
  contacts and organizations you can see.
- **Deal**: the deal the meeting belongs to.
- **Owner** and **Team**: who the meeting belongs to. You are the owner of the
  meetings you create unless you choose someone else.

## The meeting page

- **Mark as completed** when the meeting has taken place; **Cancel meeting**
  (in the **…** menu) when it will not. **Plan again** undoes either.
- **Participants** and **Organizations** (on the right): add with the search
  box, remove with **×**. Participants without an email address are marked.
- **Notes**: internal notes in formatted text. They are never sent to
  participants. Save them with **Save notes**.
- **Add to calendar** downloads the meeting as an `.ics` file for any calendar
  program. Importing it again after a change updates the entry instead of
  adding a second one.
- **Send invitation** emails each participant with an email address an
  invitation with the meeting details, an optional personal message and the
  calendar file, so they can accept it in their calendar. Invitations go out
  through the email account of the meeting's team (or the organization's
  default account). Each sent invitation appears on the participant's
  timeline; the meeting's timeline notes that invitations were sent.
- **Timeline**: notes and calls about the meeting, and what happened to it.
  **History** (administrators) lists every change.

## Meetings on other records

Contacts, organizations and deals show a **Meetings** section with their
upcoming and past meetings, and each meeting appears on the timeline of every
participant, every linked organization and the deal. These entries follow the
meeting: a new title or time is updated, a removed participant loses the
entry, and deleting the meeting removes them all. An entry is shown only to
people who can see the meeting itself.

## Access

Meetings follow the same rules as other records (see [Records](../records.md)):
the owner and the managers of the meeting's team can change everything,
team members can edit it, and sharing gives others access. Viewers can only
read. On a meeting you can see, participants and organizations you cannot see
stay hidden from you, and changing the list of participants leaves them in
place.

## API

Meetings use the scopes `meetings:read` and `meetings:write`. API keys also
need `contacts:read` to see participants, to set them and to list a
contact's meetings. Paths are relative to `/api/v1`; the
[OpenAPI document](../api.md) has every detail.

| Method and path                                | Does                                                                                        |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `GET /meetings`                                | The list: search, filters, sort, columns and pages (see [Records](../records.md)).          |
| `POST /meetings`                               | Creates a meeting; `contactIds`, `organizationIds` and `dealId` link records.               |
| `GET /meetings/{id}`                           | A meeting with its participants, organizations and deal.                                    |
| `PATCH /meetings/{id}`                         | Changes fields; send `version`. Set `status` to `completed` or `cancelled`.                 |
| `DELETE /meetings/{id}`                        | Deletes the meeting (administrators can restore it with `POST /meetings/{id}/restore`).     |
| `PUT /meetings/{id}/participants`              | `{ "contactIds": [...] }`: the participants you can see become exactly these.               |
| `PUT /meetings/{id}/organizations`             | `{ "organizationIds": [...] }`: the same for organizations.                                 |
| `GET /meetings/related`                        | `?contactId=`, `?organizationId=` or `?dealId=`: upcoming and past meetings of that record. |
| `GET /meetings/{id}/ics`                       | The meeting as an iCalendar file.                                                           |
| `POST /meetings/{id}/invite`                   | Emails calendar invitations; `{ "message": "…", "contactIds": [...] }` (both optional).     |
| `POST /meetings/bulk`, `POST /meetings/export` | Owner, team and delete for selected meetings; CSV export. Meetings have no tags.            |

```json
{
  "title": "Grant kickoff",
  "startAt": "2030-05-04T09:30:00Z",
  "endAt": "2030-05-04T10:30:00Z",
  "location": "Town hall",
  "meetingUrl": "https://meet.example.org/kickoff",
  "description": "<p>Agenda: budget and timeline</p>",
  "contactIds": ["6f1c1f4e-8d4b-4c58-9a59-2f0e4d1a7b10"],
  "dealId": null
}
```

`description` and `notes` are HTML; the server keeps only the formatting the
editor offers. Changes send the webhooks `meeting.created`, `meeting.updated`
(also for participant and organization changes) and `meeting.deleted`.
