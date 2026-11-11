# Import and export

Administrators bring contacts, organizations and deals in from CSV files and
download all data of the CRM as one JSON file. Both live in
**Administration → Import & export**.

## Importing a CSV file

An import has four steps:

1. **Upload**: choose what to create (contacts, organizations or deals) and the
   CSV file.
2. **Map columns**: choose a field for each column of the file.
3. **Review**: every row is checked with the current rules. Nothing is saved
   yet.
4. **Import**: the valid rows are created.

Each record is created exactly as if someone had entered it in the app: the
same validation, custom fields, tags, audit log entries, timeline entries and
webhook events. Records show **Import** as how they were created, together
with the administrator who ran the import.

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

The mapping offers every field you can set when creating a record, and every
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

The review starts only when every required field (and for contacts a first
or last name) has a column.

### Review

The review checks every row with the rules that apply right now and shows
each row as:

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

### Duplicates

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

**Import valid rows** creates the rows that the review accepted, in batches of 100. Each row is saved on its own: a row that fails does not undo the others.
Rules are checked again while importing, so a row can still turn out to be a
duplicate or an error (for example when someone created the same contact in
the meantime). The summary shows how many rows were created, skipped as
duplicates and not imported; download the error CSV for the rest.

If the connection drops or the server reports an error, the import stops and
tells you from which row on nothing was saved. **Retry** continues with the
remaining rows as long as the dialog stays open. Closing the dialog ends the
import; rows already imported stay.

### Import history

Below the import button, **Import history** lists the latest 50 imports with
the file name, record type, status, who ran it, and how many rows were
created, skipped as duplicates and not imported. **Stopped** means the import
was closed before all rows were imported. Each finished import is also
recorded in the audit log, and every created record has its own **Created**
entry.

## Exports

### CSV export of a list

Each list (contacts, organizations, deals, meetings, events) has **Export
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
- meetings with participants and organizations
- events with sessions, registration questions and registrations
- forms with their submissions
- segments with their members
- activities (timeline entries) and email templates

The file starts with `format`, `version`, `exportedAt` and `exportedBy`;
`data` holds one array per section, and `counts` at the end tells how many
items each section has. Deleted records are included with their `deletedAt`
date. Secrets are never exported: passwords, sessions, API keys, the
credentials of email accounts and webhooks, and the links that registrants
use to confirm or manage a registration. Sharing of individual records is not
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
| `POST /api/v1/imports/{type}/commit`    | Creates the valid rows that are not duplicates                       |
| `POST /api/v1/imports/runs`             | Starts an entry in the import history                                |
| `POST /api/v1/imports/runs/{id}/finish` | Finishes it (`completed` or `failed`)                                |
| `GET /api/v1/imports/runs`              | The import history                                                   |
| `POST /api/v1/exports/full`             | The full JSON export                                                 |

Review and commit take `mapping` (CSV column name → field id) and `rows`
(`{ "row": 1, "values": { "<column>": "<cell>" } }`). To find duplicates
within a file across several review requests, send the `keys` of valid rows
from earlier responses in `seen` (key → row number). Commit takes the
`runId` of the history entry, whose counts it updates.
