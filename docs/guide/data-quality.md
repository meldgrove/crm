# Data quality and contact privacy

## Find records to review

Open **Data quality** from Contacts or Organizations. The first two shortcuts
open the normal, editable lists. A contact needs both its primary and
additional email fields empty to appear here. A missing website or address
is a prompt to check the record. It can be fine to leave it blank.

The contact shortcut opens the existing duplicate review (up to 200 pairs).
The organization list shows up to 100 pairs with matching names after
punctuation and legal forms are removed, or a common website or email domain.
Common personal email providers are ignored. The counts and pairs include only
active records you can read. A match does not change anything.

### Combine two organizations

Choose **Review and merge**, or compare with another organization on the
organization page. The latter also suggests similar spellings. Check for
separate branches before combining records.

1. Choose which record to keep. Its URL stays the same. Switch records to
   reverse the choice.
2. Choose between differing values, including custom fields. Empty fields
   start with the other record's value. Tags are combined. A sole parent is
   kept. Review the counts of links and timeline entries that will move.
3. Choose **Merge organizations**. Contacts keep their primary affiliation
   and overlapping links become one. Deals, children, activities and any open
   follow-up move. If both have follow-ups, resolve one before merging.
   The other organization is soft-deleted. **Restoring it does not undo the
   merge.** The original audit events stay with their respective records.

You need manage access on both, read access to linked contacts and write
access to affected deals and children. Field permissions apply. Both
organizations must have the same owner, team and sharing. Resolve conflicting
parents, roles or dates first. A merge between an ancestor and descendant
is blocked. A missing or inaccessible linked record can also block a merge.
For [repeat imports](import-export.md), the deleted organization's source ID
stays reserved. It does not redirect to the kept organization.

## Review a person's data

A signed-in administrator can open **Contact privacy** on a contact, including
a deleted contact. Verify the person's identity and check for other records
first. Each review covers one contact ID. An address alone is unreliable
because a deleted contact's address may have been reused.

**Export** downloads the checked items as JSON. Review notes, calls,
meetings, custom fields, affiliations, mailing activity and form answers
individually for information about others. Anyone can submit a form using
someone else's email. Select unverified matches only after checking them.
Email entries include dates, direction and delivery status. Shared messages,
email bodies, other recipients, imported attendance, follow-ups, internal history and
credentials stay out of the report. Protect downloaded files separately.

**Erase** shows the impact before confirmation. Normal Delete remains
reversible until permanent cleanup. Both options here are irreversible.

- **Delete permanently** removes the contact and its links, timeline,
  current follow-up and reminder, individual emails (including those sent
  after soft deletion), mailing recipient records and submissions that created
  the contact. Select additional verified submissions explicitly. Other
  submissions stay with the form. Linked attendance evidence is dismissed.
- **Anonymize** does the same and adds activity counts by year and type to
  the totals under Settings. These totals have no contact IDs or text.
- Shared emails (multiple linked contacts, multiple recipients or Cc) remain
  intact for others, including the original addresses and text. Deals,
  organizations and segments stay. Opt-out hashes remain effective.
  Pending mail blocks erasure. Finish or cancel the mailing and review again.
- The CRM clears stored change values for this contact and its activities
  and removes their direct webhook copies. It audits previews, exports and
  erasure. Audit events and IDs remain under the separate audit policy.
- Repeat import source IDs stay reserved so the same row cannot silently
  recreate the contact. Use opaque IDs and check the source file separately.

Check other copies separately, including merged or duplicate contacts, free
text on other records, shared correspondence, old appointment archives,
backups, downloaded reports and systems that received webhooks. The CRM
cannot recall deliveries or prevent new contact creation from later intake.

## Automatic cleanup

In **Administration → Settings → Automatic cleanup**, enter whole days
(1–36500). Blank or zero keeps the category indefinitely under this rule.
All three rules start off. Saving a positive period requires confirmation
in the app. Existing records are included on the next nightly run (03:17 UTC).

- `deletedContactDays` runs permanent deletion from the contact's deletion
  date, including merged source contacts. This includes the dependent data
  above regardless of age. It skips pending mail and leaves unverified
  submissions with the form.
- `submissionDays` removes form answers from their submission date, including
  unverified and unlinked answers, timeline copies and queued webhook copies.
  Fields previously copied onto contacts stay.
- `loggedEmailDays` expires individual mailbox messages from their message
  date and removes their timeline copies. Shared messages and mail sent from
  the CRM are outside this rule.

Choose [audit retention](../administration.md#audit-log-retention) and backup
expiry separately. Expiring audit entries also shortens record history.

## REST API

Paths are relative to `/api/v1`. See OpenAPI for the full request shapes.

- `GET /organizations/duplicates` lists pairs. Send `sourceId` and `targetId`
  to `POST /organizations/merge/preview`. Send them with the returned
  `revision` and a list of field keys in `takeFromSource` to
  `POST /organizations/merge`. Normal update and deletion webhooks apply.
- `POST /contacts/{id}/privacy/preview` returns the review items, impact and
  revision. POST that revision with selected item keys in `include` to
  `/contacts/{id}/privacy/export`, or with `action` (`delete` or `anonymize`),
  `confirm: true` and optional `verifiedSubmissions` IDs to
  `/contacts/{id}/privacy/erase`. `GET /privacy/totals` lists anonymous totals.
  These endpoints require an administrator session. A stale revision returns 409. Review again before proceeding.
