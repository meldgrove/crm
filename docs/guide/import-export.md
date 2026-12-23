# Import and export

Administrators can import CSV files and download CRM data as one JSON file
in **Administration → Import & export**. HubSpot imports require a superadmin.

## Importing from HubSpot

This one-time import reads all active companies and contacts from one
HubSpot account. It leaves HubSpot unchanged. Companies become organizations.
The CRM worker imports them first so it can link each contact to its companies.

1. Create a [private app in HubSpot](https://developers.hubspot.com/docs/apps/legacy-apps/private-apps/overview)
   with these read permissions only.
   - `crm.objects.companies.read` and `crm.objects.contacts.read`
   - `crm.schemas.companies.read` and `crm.schemas.contacts.read`
   - `crm.objects.owners.read`
2. Under **Import from HubSpot**, select **Set up import**, paste the
   private app token and choose **Load properties**. Check the account ID.
3. Optionally select up to 100 additional non-sensitive properties per type.
   The CRM creates a text field for each selection and copies the stored
   value, including option codes. Later imports reuse the same fields.
4. Choose **Import companies and contacts**. You can leave the page and
   return to see progress and the latest report. One import can run at a time.

The CRM encrypts the token and removes it when the run finishes, fails or
stops. While the CRM can't confirm the access of the administrator who started
the import (their sign-in expired, or IAM gives no answer), the import pauses.
It continues within minutes once the access is confirmed; after 24 hours it
fails and the token is removed. If the person may no longer import, it fails at
once. **Stop import** keeps the records and fields already saved. If the
worker is offline, start it or stop the import. Revoke the private app token
in HubSpot when you are done.

### What comes over

- Both types include names, phone, email, website and postal address. With
  no name, the CRM uses the email address or company domain, then the HubSpot ID.
- Contacts also include salutation, mobile, job title, LinkedIn URL, birthday
  (YYYY-MM-DD) and additional emails. New contacts show HubSpot as the source.
  The CRM checks global and per-subscription email opt-out properties
  (`hs_email_optout` and available `hs_email_optout_<number>` properties).
  It has one suppression list. **Any current opt-out blocks all mailings to
  the primary address**, even for a skipped row. Hard bounces also block
  delivery. A missing or false flag never removes a block or grants consent.
  Review permissions before sending. The import preserves available property
  history but cannot recreate separate subscription lists or prove consent.
  If the subscription properties alone exceed the request size limit, the
  CRM stops before importing so that no opt-out is silently dropped.
- Companies also include industry, type, employee count, description and logo URL.
  A domain fills in for a missing website.
- The CRM matches owners by email to active users. If there is no unique
  match, the importing administrator owns the new record. The usual owner
  notifications, audit entries and webhooks apply.

### Matches and review

The CRM recognizes previously imported records by HubSpot account, type
and record ID. On first import it matches contacts by a unique email address
(including additional addresses) and companies by a unique website domain.
It fills empty fields, adds missing company links, and keeps existing values,
owners and primary links. For a contact with no links the HubSpot primary
company comes first.

Check **Review in HubSpot and CRM** for name-only or ambiguous matches,
deleted targets, invalid records and missing company links. The report
links to the source record and any proposed matches. A contact can be saved
even when one of its companies needs review. Fix the data, for example by
adding a missing website to the correct CRM organization, then run the
import again. The same process works after an interruption.

When another source ID from the same HubSpot account already links to the
matching CRM record, the CRM skips the duplicate for review. It also skips
uncertain matches. The totals count these rows under possible duplicates.
If you merge the two records in the CRM, both source records update the kept
one from then on.

After the run ends, choose **Download reconciliation report** on the
latest import. The JSON file lists each processed source ID, its outcome,
CRM ID or match candidates where available, review issues, suppressions
and any opt-out changes returned by HubSpot. Stopped or failed runs cover
only committed pages. Keep the report private. Superadmins can retrieve
individual pages for a known run with
`GET /api/v1/hubspot/imports/{id}/report?page=1`. Follow `more` until
false. Runs started before this feature have no report.

## Importing a CSV file

An import has four steps:

1. **Upload**: choose the record type (contacts, organizations or deals) and the
   CSV file.
2. **Map columns**: choose a field for each column of the file.
3. **Review**: every row is checked with the current rules. Nothing is saved
   yet.
4. **Import**: save the valid rows. By default, this only creates records.

Each record is created exactly as if someone had entered it in the app: the
same validation, custom fields, tags, audit log entries, timeline entries and
webhook events. Records show **Import** as how they were created, together
with the administrator who ran the import.

### Importing the same data again

For a spreadsheet you update regularly or a migration from HubSpot, choose
**Create and update records by source ID** from the **first** import. Give
the spreadsheet or account a source name. Reuse that exact name across
files and on every rerun. A different name starts a separate set of records.

Map **Record ID** to the permanent ID from the export. For a spreadsheet,
assign a unique ID to each record once. Keep the IDs as text so leading
zeros survive. Never use row numbers that change when you sort the sheet.
IDs are case-sensitive, up to 200 characters, and unique per source and
record type. The CRM trims surrounding spaces.

Import one file at a time in this order, using the same source.

1. **Organizations** — Map the name and record ID. If you have a hierarchy,
   import parents first in a separate file and use **Parent organization ID**
   for children.
2. **Contacts** — Map **Organization ID** to a previously imported organization's
   record ID. Adding another organization later keeps the existing primary link.
3. **Deals** — Map **Organization ID** and **Contact IDs** to the corresponding
   source IDs. Separate up to 50 contact IDs with semicolons. A deal has one
   organization. Change it on the deal page before importing a different one.

For example, after importing organization `O1` and contacts `C1` and `C2`,
import this deal.

```csv
Record ID,Title,Amount,Organization ID,Contact IDs
D1,Spring grant,500,O1,C1;C2
```

In review, a new ID creates a record. A known ID shows either **Update**
with the old and new values or **Unchanged**. To change only the grant
amount, import `Record ID,Amount` with the row `D1,600`. Blank cells and
unmapped columns keep their values. New links are added and existing ones
stay. A filled list such as tags replaces that list.

A missing or repeated ID, a missing linked record, a deleted target, or an
email address or organization name held by a different record stops that
row. The CRM never matches deals by title. Records created without source
IDs have no mapping, so check for existing deals before your first import.
Review again if someone changed a record after you reviewed it.

After you merge two contacts or organizations, the source IDs of both lead
to the kept one. If a file has rows for both, only the first can be imported.
Remove the row that should no longer count. A filled cell still replaces
the value in the CRM. If it makes the merged contact's email address the
primary one, the former primary address stays as an additional address,
unless the file fills in the additional addresses.
Restoring the merged record does not bring its source IDs back.

### Preparing the file

- Save the file as **CSV UTF-8** (in most spreadsheet programs: _File → Save as
  → CSV UTF-8_). Other encodings are refused, so names with umlauts and accents
  stay intact.
- The first row holds the column names. Every column needs a name, and no two
  columns may have the same name.
- Commas, semicolons, tabs and vertical bars are recognized as separators.
- Blank lines are skipped. Row numbers in the review count data rows only:
  row 1 is the first row after the column names.
- Use one file per record type.

Limits: at most **10 MiB**, **10,000 rows** and **200 columns** per file.
Split larger files and import them one after another.

Example of a contacts file:

```csv
First name,Last name,Email,Other emails,Birthday,Organization,Owner,Tags,Member since,Newsletter
Ada,Example,ada@example.org,"[""ada.e@example.org""]",1985-12-10,Green Garden Club,jane@example.org,"[""Donor"",""Volunteer""]",2024-05-01,true
Sam,Sample,sam@example.org,,,,,,2025-01-15,false
```

### Cell formats

Cells are read exactly as described below. A cell in another format is not
guessed at: its row is shown as an error with the expected format, so you can
correct the file. Empty cells leave the field empty.

| Field kind                        | Format                                             | Example                     |
| --------------------------------- | -------------------------------------------------- | --------------------------- |
| Text, phone                       | as written (spaces around it are removed)          | `+49 30 1234567`            |
| Email                             | an email address                                   | `ada@example.org`           |
| URL                               | a web address with `http://` or `https://`         | `https://example.org`       |
| Number, currency                  | a dot as decimal separator, no thousands separator | `1234.50`                   |
| Date                              | `YYYY-MM-DD`                                       | `2026-03-31`                |
| Date and time                     | ISO 8601 with a time zone offset (or `Z` for UTC)  | `2026-03-31T18:00:00+02:00` |
| Yes/no                            | `true` or `false` (any case)                       | `true`                      |
| Select                            | an option's label, or its permanent value          | `North`                     |
| Multi-select                      | a JSON array of labels or values                   | `["Water","Soil"]`          |
| Tags                              | a JSON array; new tags are created                 | `["Donor","VIP"]`           |
| Additional email addresses        | a JSON array of addresses                          | `["ada.e@example.org"]`     |
| Owner                             | the email address of an active user                | `jane@example.org`          |
| Team                              | the name of a team that is not archived            | `Fundraising`               |
| Organization, parent organization | the name of an existing organization               | `Green Garden Club`         |
| Pipeline (deals)                  | the name of a pipeline                             | `Grants`                    |
| Stage (deals)                     | the name of a stage of that pipeline               | `Applied`                   |

Notes:

- Local formats such as `31.03.2026` or `1.234,50` are refused with a message
  naming the expected format.
- A select label works only when no other option of the field has the same
  label; otherwise use the option's value (shown in **Administration → Properties**).
  Archived options can't be chosen.
- Names of teams, organizations, pipelines and stages are matched without
  regard to upper and lower case or repeated spaces. A name that fits more
  than one record is an error: rename one of them or leave the cell empty.
- In JSON arrays, write each item in double quotes. In a CSV file the whole
  cell is quoted and inner quotes are doubled, as in the example above;
  spreadsheet programs do this for you.
- Cells starting with `'=`, `'+`, `'-` or `'@` lose the leading apostrophe.
  This undoes the protection the app's own CSV exports add to cells that a
  spreadsheet would otherwise run as a formula.

### Fields by record type

For a one-time import, the mapping offers fields you can set when creating a record and every
active custom field (archived custom fields are left out).

- **Contacts** need a first or a last name. **Organization** links the contact
  to an existing organization as its primary organization.
- **Organizations** need a name. **Parent organization** must already exist
  before the import.
- **Deals** need a title. An empty **Pipeline** means the first active
  pipeline (in the order of **Administration → Pipelines**); an empty **Stage** means
  the pipeline's first stage. Probability defaults to the stage's, currency
  to the organization's default currency. Contacts of a deal are linked on
  the deal page afterwards.

Records without an **Owner** column (or with an empty cell) belong to the
administrator who runs the import. Owners other than you receive a
notification for every record assigned to them.

### Mapping columns

Columns are matched to fields by name: the field's label (`Last name`), its
id (`lastName`, or `custom.member_since` for custom fields) or a common
alternative such as `E-Mail`, `Vorname` or `PLZ`. Upper and lower case,
spaces and punctuation don't matter. Check the suggestions: change a field or
choose **Don't import** for columns you want to skip. Each field takes at most
one column. Below each choice you see the format the field expects.

For a one-time import, review starts only when every required field (and for contacts a first
or last name) has a column.

### Review

For a one-time import, review checks the current rules and shows each row as:

- **Valid**: the row will be created.
- **Duplicate**: the row matches an existing record or an earlier row of the
  file and will be skipped. Open the existing record from the review.
- **Error**: the row can't be created; the details name each field with its
  problem.

Use **Show → Errors only** to focus on the problems; results are shown 100
rows at a time. **Download error CSV** saves the rows with errors: the row
number, the original cells and a column with the messages. Correct them in
that file, remove the first and last columns, and import it again. Cells,
column names and messages that a spreadsheet would run as a formula (starting
with `=`, `+`, `-`, `@`, a tab or a line break) get a leading apostrophe.

The file is reviewed in batches of up to 500 rows; a progress bar shows how
far it got. Nothing is saved during the review.

### Duplicates in one-time imports

- **Contacts**: a row is a duplicate when one of its email addresses (the
  primary or an additional one) belongs to an active contact, or to an earlier
  valid row of the same file. Email addresses are compared without regard to
  case. Deleted contacts don't count.
- **Organizations**: a row is a duplicate when an active organization or an
  earlier valid row of the file has the same name (not case-sensitive,
  repeated spaces ignored).
- **Deals** have **no duplicate detection**. Importing the same rows twice
  creates the deals twice: check the deals list before you import a file
  again.

Duplicates are skipped, never merged. To combine contacts afterwards, use
**Contacts → Duplicates**.

### Importing the valid rows

**Import valid rows** saves the rows that the review accepted in batches of 100. Each row is saved on its own: a row that fails does not undo the others.
Rules are checked again while importing, so a row can still turn out to be a
duplicate or an error (for example when someone created the same contact in
the meantime). The summary shows how many rows were created, skipped as
duplicates and not imported; download the error CSV for the rest.

If the connection drops, **Retry** resends the last unconfirmed batch and
continues while the dialog stays open. The CRM returns saved results for rows
it already processed, even if the response was lost, so a retry saves no row
twice. Closing the dialog ends the import. Rows already imported stay.

On the final screen, choose **Download report** before closing the dialog.
The JSON file lists outcomes by spreadsheet row, including saved CRM IDs,
duplicate matches and fields with errors. Import history keeps totals,
including duplicates skipped during review.

### Import history

Below the import button, **Import history** lists the latest 50 imports with
the file name, source, record type, status, who ran it, and how many rows were
created, updated, unchanged, skipped as duplicates or rejected. **Stopped** means the import
was closed before all rows were imported. Each finished import is also
recorded in the audit log, and every created record has its own **Created**
entry.

## Exports

### CSV export of a list

Each list (contacts, organizations, deals) has **Export
CSV**. It exports the current view (search, filters, sort and columns) or the
selected rows, at most 10,000 rows. Members and above can export the records
they can see.

### Full export

**Download full export (JSON)** saves all data of the CRM as one JSON file:

- users (name, email, role, status; no passwords or sign-in data), teams and
  team memberships
- custom field definitions, property groups and tags
- pipelines and stages
- contacts, organizations and their links
- deals with their contacts and stage history
- forms with their submissions
- segments with their members
- activities (timeline entries) and email templates

Version 2 omits legacy event data. Recover that data from the private [event transfer file](../event-transfer.md) or a backup. The file starts with `format`, `version`, `exportedAt` and `exportedBy`;
`data` holds one array per section, and `counts` at the end tells how many
items each section has. Deleted records are included with their `deletedAt`
date. Secrets are never exported: passwords, sessions, API keys, the
credentials of email accounts and webhooks. Sharing of individual records is not
part of the export.

Only administrators can download it, and each download is recorded in the
audit log (category security). The export is read from one consistent
snapshot, so records changed while it downloads appear as they were when it
started.

**The file contains personal data.** Store it only where your organization
allows, share it with nobody who shouldn't see every record, and delete it
when you no longer need it.

## For integrations

The import and export are REST endpoints like the rest of the app (see
[the API guide](../api.md)); they need a signed-in administrator, not an API
key.

| Endpoint                                | What it does                                                         |
| --------------------------------------- | -------------------------------------------------------------------- |
| `GET /api/v1/imports/{type}/fields`     | Mappable fields of `contact`, `organization` or `deal`, with formats |
| `POST /api/v1/imports/{type}/review`    | Checks up to 500 rows (3 MB) without saving                          |
| `POST /api/v1/imports/{type}/commit`    | Saves the accepted rows                                              |
| `POST /api/v1/imports/runs`             | Starts an entry in the import history                                |
| `POST /api/v1/imports/runs/{id}/finish` | Finishes it (`completed` or `failed`)                                |
| `GET /api/v1/imports/runs`              | The import history                                                   |
| `POST /api/v1/exports/full`             | The full JSON export                                                 |

Review and commit take `mapping` (CSV column name → field id) and `rows`
(`{ "row": 1, "values": { "<column>": "<cell>" } }`). To find duplicates
within a file across several review requests, send the `keys` of valid rows
from earlier responses in `seen` (key → row number). Commit takes the
`runId` of the history entry, whose counts it updates.

For repeat imports, get the field list with `?repeat=true`. Send the same
nonempty `source` (up to 100 characters) on review, run start and commit.
Map `externalId` and, as needed, `parentExternalId`, `organizationExternalId`
or `contactExternalIds`. Check the whole file for repeated IDs before batching.
Review returns `valid` for creates, `update` with `changes` (field → old and
new values), `unchanged` or `error`. Send every accepted row with its
`reviewToken`, original row number, mapping and values to commit with the
`runId`. Retry with the identical request. Reusing a committed row number
for different data returns 409. Correct failed rows in a new run.
