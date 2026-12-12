# Organizations

Organizations are the groups you work with: associations, foundations,
companies, public bodies, schools. They hold their own details, link to the
contacts who belong to them, and can sit inside a larger organization (a
federation and its regional chapters, a head office and its branches).

Organizations are [records](../records.md): they have an owner and a team,
can be shared, keep a timeline and a history, and have lists with filters,
saved views and CSV exports.

## Creating an organization

Open **Organizations → New organization**. Only the name is required. While
you type the name, website or email address, the form shows **possible
duplicates**: organizations you can see with a similar name (spelling,
accents, punctuation and legal forms such as "e.V.", "gGmbH" or "Inc" are
ignored) or with the same website or email domain. Open one to check it — it
opens in a new tab, so your input stays — before you create a second record
for the same organization. Addresses at common free email providers don't
count as a shared domain.

A website without `http://` or `https://` is saved with `https://` in front,
so it always works as a link.

To add a branch or chapter, open the parent organization and choose **Add
child organization**: the form starts with the parent filled in.

## The organization page

The header shows the logo (or the initials of the name), the type, industry
and city, the parent organization, and a button that opens the website.

- **Overview**: the details (edit a value by clicking it), the linked
  contacts, the **structure** (parent and child organizations), custom
  properties, and who created and last changed the organization.
- **Timeline**: notes, calls, emails and other activities. **Include linked
  contacts** adds the activities of the organization's contacts that you can
  see, each labeled with the contact's name.
- **History**: every change, for administrators.

## Linked contacts

A contact can belong to several organizations. Each link has an optional
**role** (for example "Chair" or "Volunteer"), optional start and end dates,
and says whether this is the contact's **primary organization**. A contact
has at most one primary organization; it appears with the contact's name in
lists and on the contact's page.

On the organization page, **Add contact** links a contact you can see; the
pencil changes the role, dates or primary flag, and the bin removes the
link (the contact and the organization stay). You need edit access to the
organization; read access to the contact is enough. Making this the
contact's primary organization replaces the previous one. When you remove a
contact's primary link, the contact's oldest other link becomes primary.

The page lists up to 50 contacts. With more, **Show all … in the contact
list** opens the contact list filtered to this organization, where you can
search, sort, export or act on them in bulk. The same links can be edited
from the contact's page.

You only see contacts you have access to. A link to a contact you can't see
stays hidden and can't be changed by you.

## Parent and child organizations

**Parent organization** says which organization this one belongs to. Change
it in the **Structure** card or in the edit form. An organization can't be
its own parent, and it can't be placed below one of its own child
organizations (or their children): the app refuses such a change instead of
creating a loop.

In lists, the **Parent organization** column and filter work like any other
field: "is any of" finds the direct children of an organization, "is empty"
finds top-level organizations.

## Combining duplicates

See [Combine two organizations](data-quality.md#combine-two-organizations) for the review, permissions and what happens to links.

## Deleting and restoring

Deleting an organization (people who manage it can) hides it everywhere, but
keeps what is connected to it, so that restoring it brings everything back:

- **Contact links stay.** Contacts no longer show the deleted organization;
  if it was their primary organization, they show none until it is restored
  or another link is made primary.
- **Child organizations stay where they are.** They keep the deleted
  organization as their parent and show it marked **Deleted**. In lists and
  filters, a deleted parent counts as no parent. Choose a new parent, or
  clear it, if the deletion is final.

Administrators can open a deleted organization, see its contacts and
children, and **Restore** it.

## Lists and exports

The organization list shows name, type, website, city, tags and owner by
default; **Columns** adds any other field, including custom properties.
Every field can be filtered and most can be sorted. **Export** downloads the
current view as CSV (up to 10,000 rows). Bulk actions add or remove tags,
set the owner or team, share, or delete the selected organizations.

## For integrations

All of this is available in the [REST API](../api.md) under
`/api/v1/organizations` with the `organizations:read` and
`organizations:write` scopes:

| Endpoint                                                | Purpose                                              |
| ------------------------------------------------------- | ---------------------------------------------------- |
| `GET /organizations`                                    | List with search, filters, sort and columns          |
| `POST /organizations`                                   | Create                                               |
| `GET`, `PATCH`, `DELETE /organizations/{id}`            | Read, change (send `version`), delete                |
| `POST /organizations/{id}/restore`                      | Restore a deleted organization                       |
| `POST /organizations/bulk`                              | Tags, owner, team or delete for selected ones        |
| `POST /organizations/export`                            | CSV export of a list view                            |
| `GET /organizations/similar`                            | Possible duplicates for `name`, `website`, `email`   |
| `GET /organizations/{id}/children`                      | Child organizations                                  |
| `GET /organizations/{id}/contacts`                      | Linked contacts with role, primary flag and dates    |
| `POST /organizations/{id}/contacts`                     | Link a contact (`contactId`, `role`, `isPrimary`, …) |
| `PATCH`, `DELETE /organizations/{id}/contacts/{linkId}` | Change or remove a link                              |

The contact link endpoints also need the `contacts:read` scope. A `parentId`
that would create a loop answers `409` with an error on `parentId`; an
outdated `version` answers `409` too. Webhooks send `organization.created`,
`organization.updated` (also on restore) and `organization.deleted`; a link
change sends `contact.updated`, because a contact lists its organizations.
