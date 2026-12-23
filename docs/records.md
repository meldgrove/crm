# Records: lists, filters, fields, sharing and search

Contacts, organizations and deals are **records**: they have
an owner and a team, can be shared, keep a history, and appear in lists with
filters, saved views and CSV exports. This page describes how that works in
the app and in the [REST API](api.md). Paths are relative to `/api/v1`.

## Who sees what

Every record has an optional **owner** (a person) and an optional **team**.
A person's access to a record is the highest of:

| Reason                                                                     | Access              |
| -------------------------------------------------------------------------- | ------------------- |
| Administrator                                                              | manage (everything) |
| Owner of the record                                                        | manage              |
| Member of the record's team                                                | write               |
| Lead of the record's team, or a manager in that team                       | manage              |
| A share (grant) to the person, one of their teams, an API key, or everyone | the granted level   |

- **read**: see the record. **write**: change it. **manage**: also change its
  owner, team and sharing, delete and restore it, and merge it.
- The role caps the level: **viewers** only ever read, even when a record is
  shared with them for writing.
- Records you cannot read do not exist for you: lists, search, filters on
  related records and exports skip them, and opening one answers `404`.
- API keys belong to no team: they see records shared with them or with
  everyone, and the records they created (a key gets manage access to what it
  creates). They need the endpoint's scope too (`contacts:read`, …).
- Contacts linked to other records (deal contacts) are shown and matched only for keys that also hold
  `contacts:read`; see [Contacts inside other records](api.md#scopes).

## Lists

`GET /contacts` returns one page of a list:

| Parameter          | Meaning                                                                                       |
| ------------------ | --------------------------------------------------------------------------------------------- |
| `q`                | Search words; every word must appear (case and accents ignored).                              |
| `filter`           | A filter as JSON (see below).                                                                 |
| `sort`             | A sortable field key, e.g. `name`, `updatedAt`, `custom.region`. Default: the list's default. |
| `direction`        | `asc` or `desc`. Empty values always come last; ties are broken by id.                        |
| `columns`          | Comma-separated field keys to return. The name field is always included.                      |
| `ids`              | Comma-separated ids: only these records (e.g. "export selected").                             |
| `page`, `pageSize` | Page number (from 1) and size (1–200, default 50).                                            |
| `deleted`          | `true` lists deleted records instead (administrators only).                                   |

```json
{
  "items": [
    {
      "id": "6f1c1f4e-8d4b-4c58-9a59-2f0e4d1a7b10",
      "version": 3,
      "access": "write",
      "values": {
        "name": "Ada Example",
        "email": "ada@example.org",
        "ownerId": { "id": "…", "label": "Mia Member" },
        "organizationId": { "id": "…", "label": "Green Foundation" },
        "createdBy": { "kind": "user", "id": "…", "label": "Mia Member" },
        "tags": ["Donor"],
        "custom.region": "north"
      }
    }
  ],
  "total": 1,
  "page": 1,
  "pageSize": 50
}
```

`access` is your level on that row, so a client knows whether to offer editing.

### Fields

`GET /metadata/contact/fields` returns the **field catalog**: every core field
and every active custom field, with its `kind`, whether it can be filtered,
sorted or edited in a list cell, whether **you** may change it (`writable`),
its options, and the property groups. Core fields use their name (`email`,
`ownerId`), custom fields `custom.<key>`.

Values in lists by kind: text kinds, `select` and dates are strings (dates
`YYYY-MM-DD`, timestamps ISO 8601 in UTC), numbers are numbers, `multi_select`,
`tags` and `text_list` are arrays, `user`, `team` and `relation` are
`{ id, label }`, and `actor` (created by, last changed by) is
`{ kind, id, label }` where `kind` is `user`, `api_key`, `import`,
`public_form`, `public_registration`, `system` or `unknown`.

A contact's **Organization** column shows the primary organization (else the
oldest link); filters on it match every linked organization. Organizations
you cannot read are left out.

## Filters

A filter is groups of rules. Rules in a group are joined by the group's
connector, groups by the filter's connector. At most 20 groups and 100 rules.

```json
{
  "connector": "and",
  "groups": [
    {
      "connector": "or",
      "rules": [
        { "field": "tags", "operator": "in", "value": ["Donor", "Volunteer"] },
        { "field": "custom.region", "operator": "equals", "value": "north" }
      ]
    },
    { "connector": "and", "rules": [{ "field": "updatedAt", "operator": "in_last_days", "value": 30 }] }
  ]
}
```

Send it URL-encoded: `GET /contacts?filter=%7B%22connector%22…`.

| Kind                                        | Operators                                                                                                     | Value                                                                               |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `text`, `textarea`, `email`, `phone`, `url` | `contains`, `not_contains`, `starts_with`, `equals`, `not_equals`, `in`, `not_in`, `is_empty`, `is_not_empty` | text; a list for `in`/`not_in`                                                      |
| `number`, `currency`                        | `equals`, `not_equals`, `gt`, `gte`, `lt`, `lte`, `between`, `is_empty`, `is_not_empty`                       | a number; `[from, to]` for `between`                                                |
| `date`, `datetime`                          | as numbers, plus `in_last_days`, `in_next_days`                                                               | `YYYY-MM-DD` or a timestamp with offset; days                                       |
| `select`                                    | `equals`, `not_equals`, `in`, `not_in`, `is_empty`, `is_not_empty`                                            | option values (not labels)                                                          |
| `multi_select`, `tags`                      | `in` (has any), `not_in` (has none), `is_empty`, `is_not_empty`                                               | a list of option values or tag names                                                |
| `text_list` (additional emails)             | `contains`, `not_contains`, `equals`, `not_equals`, `is_empty`, `is_not_empty`                                | text                                                                                |
| `boolean`                                   | `is_true`, `is_false`, `is_empty`, `is_not_empty`                                                             | none                                                                                |
| `user`, `team`                              | `equals`, `not_equals`, `in`, `not_in`, `is_empty`, `is_not_empty`                                            | ids                                                                                 |
| `relation`                                  | as `user`, plus `contains`, `not_contains` on the related record's name                                       | ids, or text                                                                        |
| `actor`                                     | `equals`, `not_equals`, `in`, `not_in`                                                                        | `{ "kind": "user", "id": "…" }`, `{ "kind": "import" }`, or a list of ids and kinds |

How rules behave:

- Text comparisons ignore case. `contains` and `starts_with` also ignore
  accents and German spellings: `muller` finds Müller and Mueller. `%` and
  `_` match themselves.
- **Negative operators include empty values**: "job title does not equal
  Chair" also lists contacts without a job title. Use `is_not_empty` in the
  same group to exclude them.
- `is_false` matches records where the box was saved unticked, not records
  that never had a value (`is_empty`).
- **Calendar days are days in the organization's time zone**
  (Administration → Settings → Default time zone), for everyone and for every saved view and segment: a timestamp
  `equals` `2026-03-11` matches from 00:00 to 24:00 of that day there. A
  timestamp with an offset (`2026-03-11T09:00:00+01:00`) is an exact instant.
  `in_last_days: 7` means today and the 7 days before; `in_next_days: 7` today
  and the 7 days after; `between` includes both ends.
- Filters on archived custom fields keep working, so saved views and
  segments do not break when a field is archived.

An invalid filter answers `422` with a message that names the problem, e.g.
`Email can't be filtered with "gt"` or `Birthday needs a date (YYYY-MM-DD)`.

## Saved views

A saved view stores a list's filter, columns (with widths), sort and
list-specific settings under a name.

- `GET /views?entityType=contact`: your views and every shared view of the
  list, with `isDefault` (your default) and `canEdit`.
- `POST /views`, `PATCH /views/{id}`, `DELETE /views/{id}`. Only the owner of a
  view or an administrator can change or delete it. Viewers can save views
  for themselves but not share them. Filters, columns and sort are checked
  against the fields when saved.
- `PUT /views/{id}/default` makes a view (yours or a shared one) your default
  for its list; `DELETE /views/default/{entityType}` removes your default.
  When a view is deleted or no longer shared, it stops being anyone else's
  default.

## Custom fields

Administrators add fields to contacts, organizations and deals in
**Administration → Properties** (`/metadata/{entityType}/custom-fields`).
Types: text, long text, number, currency, date, date and time, select,
multi-select, checkbox, email, phone and URL. An email address has at most 320
characters, a URL 2000.

Rules that keep data and integrations intact:

- The **key** is permanent and unique per record type, archived fields
  included. Values, filters, views and integrations use it.
- **Option values** are permanent too; change the label to rename an option.
  An option that any record holds (deleted records included) cannot be
  removed, only **archived**: records keep it, new selections cannot choose
  it. A required select keeps at least one active option.
- The **type** changes only when no record holds a value, or between types
  that store the same text (text ↔ long text; email, phone or URL → text or
  long text) when every value fits the new length limit. A saved view or
  segment whose filter the new type cannot run (e.g. "contains" on a number)
  also blocks the change until its filter is edited.
- `GET /metadata/custom-fields/{id}/usage` shows what a change affects:
  records holding a value, saved views, segments and forms using the field.
- **Archive** hides a field from forms, lists and the catalog; values stay
  and come back on **unarchive**.
- **Searchable** (text, email, phone and URL fields) adds the field's values
  to search; changing it updates every record at once.
- Required fields are enforced when records are created, and on changes to
  that field.

**Property groups** (`/metadata/{entityType}/groups`) arrange fields under
headings; deleting a group keeps its fields.

**Field permissions** (`/metadata/{entityType}/field-permissions`) let only
some roles or teams change a field, for example only the finance team may
change a "Gift aid" field. Fields without permissions can be changed by everyone who may
change the record; administrators can always change every field. A change to
a restricted field answers `403` naming the field; the catalog marks such
fields `writable: false`. Every change of field permissions is recorded in
the security log.

## Tags

Records keep tag names; `GET /tags?q=` lists tags (up to 500, with the number
of active records using each). Tags new to the CRM are added when a record
uses them, with the spelling of an existing tag winning ("donor" becomes
"Donor"). Signed-in administrators create, rename, recolor and delete tags
with `POST /tags`, `PATCH /tags/{id}` and `DELETE /tags/{id}`; renaming or
deleting changes every contact, organization and deal that has it.
The app has no page for this; people add tags while they edit records.

## Sharing

`GET /sharing/{entityType}/{id}` shows a record's owner, team and grants;
`PUT` replaces the grants (manage access). A grant gives a person, a team, an
API key or everyone (`principalType: "organization"`) `read`, `write` or
`manage` access:

```json
{
  "grants": [
    { "principalType": "team", "principalId": "…", "level": "write" },
    { "principalType": "organization", "principalId": null, "level": "read" }
  ]
}
```

- `GET /sharing/principals?q=&types=user,team` finds active people and teams
  to share with; administrators can also list API keys (`types=api_key`), and
  only administrators can share with a key.
- `POST /sharing/{entityType}/bulk` adds grants to several records at once
  and skips those you do not manage; an existing grant keeps the higher level.
- Every sharing change is recorded in the security log. Sharing works the
  same for contacts, organizations, deals, segments, forms,
  email templates and mailings.

## Search

`GET /search?q=&types=&limit=` searches contacts, organizations, deals,
and segments you can read (`limit` per type, default 30).
Every word must appear; case, accents and German spellings are ignored, and
contact names match in either order ("Müller Anna"). Results are ranked:

1. exact name or title,
2. exact email address (contacts also by their additional addresses),
3. name or title starting with the search,
4. all words in the name or title,
5. other fields (city, job title, searchable custom fields, …).

Within a rank, closer names come first.

## CSV export

`POST /contacts/export` returns the list as CSV with the same `q`, `filter`,
`sort` and `columns` (in order) as the list, or only selected `ids`:

```json
{
  "filter": "{\"connector\":\"and\",\"groups\":[]}",
  "columns": ["email", "custom.region", "tags"],
  "sort": "name"
}
```

- Only records you can read; at most **10,000 rows**. A larger list answers
  `422`: narrow the search or filters. Exports are never cut off silently.
- Headers are field labels. Select options appear as labels, retired options
  with `(Archived)`; people, teams and related records by name; dates as
  `YYYY-MM-DD`, timestamps in ISO 8601 (UTC); lists separated by `; `.
  Cells starting with `=`, `+`, `-` or `@` get a leading `'` so spreadsheets
  do not run them.
- Viewers cannot export. Every export is recorded in the audit log.

## Contacts

- A contact needs a first or a last name.
- **Email addresses are unique** among active contacts, primary and
  additional addresses alike; they are stored in lowercase. Using an address
  another contact has answers `409` with the field.
- Edits send the `version` they started from; if someone else saved in
  between, the change answers `409` — reload and try again.
- Changing the owner or team needs manage access. Deleting is a soft delete:
  `POST /contacts/{id}/restore` brings the contact back (manage access), unless
  another contact now uses its address. Administrators can read deleted
  contacts and list them with `deleted=true`.
- `POST /contacts/{id}/organizations` links an organization (the first link
  becomes primary; one primary per contact); `PATCH` and `DELETE`
  `/contacts/{id}/organizations/{linkId}` change or remove a link.
- `POST /contacts/bulk` adds or removes tags (write access), sets owner or
  team, or deletes (manage access) selected contacts; it reports the ids it
  skipped.
- `GET /contacts/duplicates` lists pairs that share an email address or have
  similar names (in either word order), among contacts you can read.
- `POST /contacts/merge` merges `sourceId` into `targetId` (manage access on
  both). The target keeps its values except the fields listed in
  `takeFromSource` (e.g. `["firstName", "custom.region"]`); its empty fields
  are filled from the source. Archived custom fields stay on their original
  contacts. Attempting to change an archived field or clear a required
  field fails the merge with 422. Other changes to custom fields follow
  the same validation rules as ordinary edits.
  An inactive owner or an archived team of the
  source is not taken; listed in `takeFromSource`, it fails the merge with 422. Tags and email addresses are combined (the
  source's address becomes an additional one unless taken). Organization
  links, deals, segments, emails, timeline,
  form submissions, event registrations, mailing recipients, queued email and
  the source's import IDs move to the target; where the
  target already has the same link (e.g. membership in the same segment),
  the source's stays with the deleted source. The source is deleted, the
  target's timeline notes the merge, and the `contact.merged` webhook carries
  the target with `mergedContactId`. Only deal links checked by the merge
  can move. A moved link gives the deal a new version and a history entry.
  Active deals also get a `deal.updated` webhook.
- Webhooks: `contact.created`, `contact.updated`, `contact.deleted` and
  `contact.merged` carry the contact as the API returns it.
