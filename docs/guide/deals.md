# Deals and pipelines

A deal is an opportunity you are working towards: a donation, a grant, a
sponsorship, a membership or a contract. Every deal sits in one **stage** of
one **pipeline**, has an optional amount, a win probability and an expected
close date, and can name an organization and the contacts involved.

Deals are [records](../records.md): they have an owner and a team, can be
shared, keep a timeline and a history, and have lists with filters, saved
views and CSV exports.

## Pipelines and stages

A pipeline is an ordered list of stages, for example _Research →
Cultivation → Proposal → Won / Lost_. Each stage has

- a **name** and a **color** (shown on the board and in lists),
- a **kind**: **open** for work in progress, **won** or **lost** for the
  outcome. Moving a deal to a won or lost stage closes it,
- an optional **probability** (0–100 %): the win probability a deal takes
  when it enters the stage.

Administrators set pipelines up under **Administration → Pipelines**:

- **New pipeline** creates a pipeline with the stages _Qualified, Proposal,
  Won_ and _Lost_; rename, recolor or replace them afterwards.
- Change a stage's name, kind, probability or color in its row and choose
  the save button. Drag the handle to reorder stages — with the keyboard:
  focus the handle, press space, move with the arrow keys, press space
  again (escape cancels). **Add stage** adds one at the end.
- The arrows next to a pipeline change the order of pipelines, the pencil
  renames it, and **Active** switches it off: an inactive pipeline keeps its
  deals (you can still open, edit and move them within it) but takes no new
  ones.

Rules that keep deals consistent:

- A pipeline always keeps at least one open stage.
- A stage that still holds deals can't be deleted and can't change its kind;
  move its deals to another stage first. The page shows how many deals each
  stage holds. Deleted deals in a deleted stage move to the first open
  stage (without a close date), so they can still be restored.
- A pipeline with deals can't be deleted (deleted deals that can still be
  restored count too) — deactivate it instead.
- Stage history keeps the name of a deleted stage.

Everyone signed in can see all pipelines and their stages; only
administrators change them.

## The deals page

**Deals** opens the board of a pipeline. Choose the pipeline at the top; the
app remembers your choice in this browser. **Board** and **List** switch
between the two views; the address of the page includes the view, the
pipeline, the search and the filters, so you can bookmark or share it.

### Board

Each stage is a column with the number of deals, the total amount per
currency and, for open stages, the **weighted** total (amount ×
probability). Cards show the title, organization, amount, owner and the
expected close date (overdue dates of open deals are highlighted).

- Open stages list their deals in board order; won and lost stages list the
  most recently closed first. A column shows 25 deals; **Show more** loads
  the next ones. Counts and totals always cover all matching deals.
- **Move a deal** by dragging its handle to another column or position.
  With the keyboard: focus the handle, press space or enter, use the arrow
  keys to move between stages, and press space or enter to drop it (escape
  cancels). A screen reader announces where the deal is. Each card's
  **…** menu also moves it to a stage, which is handy on small screens.
- The board updates at once; if the move fails (for example because someone
  else changed the deal), the card goes back and a message says why.
- Search and **Filter** narrow the board like a list.

You need edit access to a deal to move it; cards you can only read have no
handle.

### List

The list shows the deals of the selected pipeline as a table, with search,
filters, sorting, columns, saved views, inline editing, bulk actions and CSV
export (the export also stays in the pipeline). The **Stage** filter lists
the stages of all pipelines; with more than one pipeline each stage is
named with its pipeline ("Grants · Proposal"). The amount always shows in
the deal's currency; an export with an amount column also has the
**Currency** column.

## Creating and editing a deal

**New deal** asks for the title, pipeline and stage (the first open stage
is preselected). Optional: description, amount and currency (default: your
organization's currency), probability, expected close date, organization,
a first contact with a role, owner, team, tags and custom properties.

- Leave **probability** empty to use the stage's default.
- A deal created in a won or lost stage is closed today unless you enter
  another **Closed on** date.
- **New deal** on a contact's or an organization's page starts with that
  contact or organization filled in.

## The deal page

The header shows the stage, pipeline, organization, amount and close date,
and the **stages** of the pipeline as buttons: choose one to move the deal
there.

- **Overview**: the details (click a value to edit it), the contacts with
  their roles, custom properties, and who created and last changed the
  deal. **Add contact** links a contact you can see; the pencil changes the
  role, the bin removes the link.
- **Stage history**: every stage the deal entered, who moved it, when, and
  how long it stayed.
- **Timeline**: notes, calls, emails and an entry for every stage change.
- **History**: every change, for administrators.

Contact and organization pages show a **Deals** section with the deals
linked to them that you can see, open ones first.

## What moving a deal does

Whether you drag a card, use a stage button, change the stage in the edit
form or call the API, moving a deal

- records the change in the stage history and on the deal's timeline,
- sets **Closed on** to today when the deal enters a won or lost stage, and
  clears it when it goes back to an open stage (you can correct the date
  afterwards),
- takes the new stage's probability — but only when the deal still had the
  old stage's default. A probability you set yourself stays,
- notifies webhooks (`deal.updated` and `deal.stage_changed`).

Moving a deal to another pipeline works from the edit form (choose the
pipeline, then a stage) or the API.

## API

All endpoints are below `/api/v1`; see the [API reference](../api.md) for
authentication. API keys need `deals:read` or `deals:write`, and
`contacts:read` to see a deal's contacts, to link them and to list a
contact's deals.

| Endpoint                                                                    | Purpose                                                                        |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `GET /pipelines`                                                            | Pipelines with their stages (everyone signed in).                              |
| `POST /pipelines`, `PATCH`/`DELETE /pipelines/{id}`                         | Create, change, delete pipelines (administrators).                             |
| `PUT /pipelines/order`                                                      | Reorder pipelines (administrators).                                            |
| `POST /pipelines/{id}/stages`, `PUT /pipelines/{id}/stages/order`           | Add and reorder stages (administrators).                                       |
| `PATCH`/`DELETE /stages/{id}`                                               | Change or delete a stage (administrators); `409` while it holds deals.         |
| `GET /deals`                                                                | The list engine; add `pipelineId` to limit it to one pipeline.                 |
| `POST /deals`, `GET`/`PATCH`/`DELETE /deals/{id}`                           | Create, read, change (send `version`), delete.                                 |
| `POST /deals/{id}/restore`, `POST /deals/bulk`, `POST /deals/export`        | Restore, bulk actions, CSV export (accepts `pipelineId`).                      |
| `POST /deals/{id}/move`                                                     | `{ stageId, pipelineId?, version?, afterId? }`: move to a stage.               |
| `GET /deals/{id}/history/stages`                                            | Stage history, newest first, with the time spent in each stage.                |
| `POST /deals/{id}/contacts`, `PATCH`/`DELETE /deals/{id}/contacts/{linkId}` | Link contacts with a role.                                                     |
| `GET /deals/related?contactId=…` or `?organizationId=…`                     | Deals of a contact or an organization.                                         |
| `GET /deals/board?pipelineId=…&q=…&filter=…`                                | Per stage: count, totals per currency, weighted totals and the first 25 cards. |
| `GET /deals/board/stage/{stageId}?cursor=…`                                 | The next cards of a column (`nextCursor` of the column).                       |

`POST /deals` needs `pipelineId` and `stageId`; `currency` defaults to the
organization's currency and `probability` to the stage's. A `PATCH` with a
new `stageId` moves the deal as described above. `afterId` places the card
after another deal of the stage on the board (default: first).
