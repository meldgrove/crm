import { beforeEach, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { getDb } from "../../db/client";
import {
  activities,
  auditLog,
  contactOrganizations,
  contacts,
  customFieldDefinitions,
  dealContacts,
  deals,
  emailSuppressions,
  fieldPermissions,
  followUps,
  organizations,
  outboundMessages,
  pipelineStages,
  pipelines,
  segmentMembers,
  segments,
  teams,
  users,
  webhookDeliveries,
  webhookSubscriptions,
} from "../../db/schema";
import { addressHash, encryptSecret } from "../../core/crypto";
import { refreshSearchText } from "../../core/search-text";
import { contextFor, createUser, request, resetDatabase, signIn } from "../../test/helpers";
import { contactIdsOf, removeDealContact } from "../deals/service";
import { mergeContacts } from "./merge";
import { findDuplicates } from "./duplicates";

const PASSWORD = "long-enough-password";

async function session(options: Parameters<typeof createUser>[0] = {}) {
  const user = await createUser({ ...options, password: PASSWORD });
  return { user, cookie: await signIn(user.email, PASSWORD) };
}

describe("contact merge", () => {
  beforeEach(resetDatabase);

  it("moves relations, combines values and deletes the source", async () => {
    const { user, cookie } = await session({ name: "Mo Merger" });
    await getDb()
      .insert(webhookSubscriptions)
      .values({
        name: "All",
        url: "https://hooks.example.org/in",
        secretEncrypted: encryptSecret("s"),
        topics: ["contact.merged"],
      });
    await getDb()
      .insert(customFieldDefinitions)
      .values([
        { entityType: "contact", key: "nick", label: "Nick", type: "text" },
        { entityType: "contact", key: "level", label: "Level", type: "number" },
      ]);
    const create = (body: Record<string, unknown>) => request("POST", "/api/v1/contacts", { cookie, body });
    const target = (
      await create({
        firstName: "Jo",
        lastName: "Smith",
        email: "jo@example.org",
        tags: ["Donor"],
        customFields: { level: 1 },
      })
    ).body;
    const source = (
      await create({
        firstName: "Joanna",
        lastName: "Smith",
        email: "joanna@example.org",
        additionalEmails: ["js@example.org"],
        phone: "+49 30 1234",
        jobTitle: "Chair",
        tags: ["VIP"],
        customFields: { nick: "Jojo", level: 3 },
      })
    ).body;

    const [orgA, orgB] = await getDb()
      .insert(organizations)
      .values([
        { name: "Shared Org", ownerId: user.id },
        { name: "Source Org", ownerId: user.id },
      ])
      .returning();
    await getDb()
      .insert(contactOrganizations)
      .values([
        { contactId: target.id, organizationId: orgA!.id, isPrimary: true },
        { contactId: source.id, organizationId: orgA!.id, isPrimary: true },
        { contactId: source.id, organizationId: orgB!.id },
      ]);
    const [pipeline] = await getDb().insert(pipelines).values({ name: "Main" }).returning();
    const [stage] = await getDb()
      .insert(pipelineStages)
      .values({ pipelineId: pipeline!.id, name: "Open" })
      .returning();
    const [deal] = await getDb()
      .insert(deals)
      .values({
        title: "Grant",
        currency: "EUR",
        pipelineId: pipeline!.id,
        stageId: stage!.id,
        ownerId: user.id,
      })
      .returning();
    await getDb().insert(dealContacts).values({ dealId: deal!.id, contactId: source.id });
    const [segment] = await getDb().insert(segments).values({ name: "Static", type: "static" }).returning();
    await getDb().insert(segmentMembers).values({ segmentId: segment!.id, contactId: source.id });

    const merged = await request("POST", "/api/v1/contacts/merge", {
      cookie,
      body: { sourceId: source.id, targetId: target.id, takeFromSource: ["firstName", "custom.level"] },
    });
    expect(merged.status).toBe(200);
    expect(merged.body).toMatchObject({
      id: target.id,
      firstName: "Joanna",
      lastName: "Smith",
      email: "jo@example.org",
      phone: "+49 30 1234",
      jobTitle: "Chair",
      tags: ["Donor", "VIP"],
      customFields: { level: 3, nick: "Jojo" },
      version: 2,
    });
    expect([...merged.body.additionalEmails].sort()).toEqual(["joanna@example.org", "js@example.org"]);
    expect(
      merged.body.organizations.map((link: { organization: { label: string }; isPrimary: boolean }) => [
        link.organization.label,
        link.isPrimary,
      ]),
    ).toEqual([
      ["Shared Org", true],
      ["Source Org", false],
    ]);

    const [sourceRow] = await getDb().select().from(contacts).where(eq(contacts.id, source.id));
    expect(sourceRow!.deletedAt).not.toBeNull();
    expect((await getDb().select().from(dealContacts)).map((row) => row.contactId)).toEqual([target.id]);
    expect((await getDb().select().from(segmentMembers))[0]!.contactId).toBe(target.id);
    const timeline = await getDb().select().from(activities).where(eq(activities.entityId, target.id));
    expect(timeline.map((entry) => entry.title)).toContain("Merged with Joanna Smith");
    expect(timeline).toHaveLength(3); // both "Contact created" entries and the merge
    const [entry] = await getDb().select().from(auditLog).where(eq(auditLog.action, "merge"));
    expect(entry!.changes).toMatchObject({ mergedFrom: source.id, firstName: ["Jo", "Joanna"] });
    const [delivery] = await getDb().select().from(webhookDeliveries);
    expect(delivery!.topic).toBe("contact.merged");
    expect(delivery!.payload).toMatchObject({ data: { id: target.id, mergedContactId: source.id } });

    // The source's addresses are free again: a new contact may use one.
    const [reused] = await getDb()
      .insert(contacts)
      .values({ firstName: "New", email: "other@example.org" })
      .returning();
    expect(reused).toBeDefined();
  });

  it("needs manage access on both contacts and valid fields", async () => {
    const owner = await session();
    const other = await session();
    const mine = (
      await request("POST", "/api/v1/contacts", { cookie: owner.cookie, body: { firstName: "Mine" } })
    ).body;
    const theirs = (
      await request("POST", "/api/v1/contacts", { cookie: other.cookie, body: { firstName: "Theirs" } })
    ).body;
    const forbidden = await request("POST", "/api/v1/contacts/merge", {
      cookie: owner.cookie,
      body: { sourceId: theirs.id, targetId: mine.id },
    });
    expect(forbidden.status).toBe(404);
    const second = (
      await request("POST", "/api/v1/contacts", { cookie: owner.cookie, body: { firstName: "Two" } })
    ).body;
    const unknown = await request("POST", "/api/v1/contacts/merge", {
      cookie: owner.cookie,
      body: { sourceId: second.id, targetId: mine.id, takeFromSource: ["tags", "custom.nope"] },
    });
    expect(unknown.status).toBe(422);
    const same = await request("POST", "/api/v1/contacts/merge", {
      cookie: owner.cookie,
      body: { sourceId: mine.id, targetId: mine.id },
    });
    expect(same.status).toBe(422);
  });

  it("validates changes and leaves archived fields on their original contacts", async () => {
    const { user, cookie } = await session();
    const db = getDb();
    await db.insert(customFieldDefinitions).values([
      { entityType: "contact", key: "region", label: "Region", type: "text", isRequired: true },
      { entityType: "contact", key: "old", label: "Old", type: "text", isArchived: true },
      { entityType: "contact", key: "score", label: "Score", type: "number" },
      { entityType: "contact", key: "visit", label: "Visit", type: "date" },
    ]);
    const [target, source] = await db
      .insert(contacts)
      .values([
        { firstName: "Kept", ownerId: user.id, customFields: { region: "East" } },
        {
          firstName: "Source",
          ownerId: user.id,
          customFields: { old: "History", score: 0, visit: "0026-12-31" },
        },
      ])
      .returning();
    const merge = (takeFromSource: string[]) =>
      request("POST", "/api/v1/contacts/merge", {
        cookie,
        body: { sourceId: source!.id, targetId: target!.id, takeFromSource },
      });
    for (const key of ["region", "old"]) {
      const result = await merge(["custom." + key]);
      expect(result.status).toBe(422);
      expect(result.body.error.fields["customFields." + key]).toBeDefined();
    }
    const read = async (id: string) => (await db.select().from(contacts).where(eq(contacts.id, id)))[0]!;
    expect(await read(source!.id)).toEqual(source);
    expect(await read(target!.id)).toEqual(target);
    expect((await merge([])).status).toBe(200);
    expect((await read(target!.id)).customFields).toEqual({
      region: "East",
      score: 0,
      // Saved before years needed four digits: it must not stop the merge.
      visit: "0026-12-31",
    });
    expect((await read(source!.id)).customFields).toEqual(source!.customFields);
  });

  it("needs write permission on a custom field it clears", async () => {
    const { user, cookie } = await session();
    await getDb()
      .insert(customFieldDefinitions)
      .values({ entityType: "contact", key: "level", label: "Level", type: "number" });
    // Only administrators may change the level.
    await getDb().insert(fieldPermissions).values({
      entityType: "contact",
      fieldKey: "custom.level",
      principalType: "role",
      principalId: "admin",
    });
    const [target, source] = await getDb()
      .insert(contacts)
      .values([
        { firstName: "Kim", ownerId: user.id, customFields: { level: 3 } },
        { firstName: "Kim", ownerId: user.id },
      ])
      .returning();
    const merged = await request("POST", "/api/v1/contacts/merge", {
      cookie,
      body: { sourceId: source!.id, targetId: target!.id, takeFromSource: ["custom.level"] },
    });
    expect(merged.status).toBe(403);
    const [kept] = await getDb().select().from(contacts).where(eq(contacts.id, target!.id));
    expect(kept!.customFields).toEqual({ level: 3 });
  });

  it("takes only an active owner and a team that is not archived", async () => {
    const { user, cookie } = await session({ role: "admin" });
    const former = await createUser({ name: "Former Owner" });
    await getDb().update(users).set({ isActive: false }).where(eq(users.id, former.id));
    const [team] = await getDb()
      .insert(teams)
      .values({ name: "Old team", archivedAt: new Date() })
      .returning();
    const pair = async (target: Partial<typeof contacts.$inferInsert>) =>
      getDb()
        .insert(contacts)
        .values([
          { firstName: "Kim", ...target },
          { firstName: "Kim", lastName: "Lee", ownerId: former.id, teamId: team!.id },
        ])
        .returning();
    const merge = (body: Record<string, unknown>) =>
      request("POST", "/api/v1/contacts/merge", { cookie, body });

    // Filling the target's empty owner and team skips ones that can't be chosen any more.
    const [target, source] = await pair({});
    const filled = await merge({ sourceId: source!.id, targetId: target!.id });
    expect(filled.status).toBe(200);
    expect(filled.body).toMatchObject({ lastName: "Lee", owner: null, team: null });

    // Asking for them is refused.
    const [owned, other] = await pair({ ownerId: user.id });
    for (const key of ["ownerId", "teamId"]) {
      const refused = await merge({ sourceId: other!.id, targetId: owned!.id, takeFromSource: [key] });
      expect(refused.status).toBe(422);
      expect(refused.body.error.message).toMatch(/^Can't merge: Choose an? /);
      expect(Object.keys(refused.body.error.fields)).toEqual([key]);
    }
  });
});

describe("contact duplicates", () => {
  beforeEach(resetDatabase);

  it("keeps the same pairs as exact trigram scoring, including the 0.6 boundary", async () => {
    const user = await createUser();
    const names = [
      "Martin",
      "Martinez",
      "Martine",
      "Mártin",
      "Martins",
      "Marta",
      "Marin",
      "M.",
      "M",
      "Aaron",
      "Aarons",
      "Aa",
      "Åsa",
      "Asa",
      "O'Neil",
      "O'Neill",
      "O'Neal",
      "山田",
      "山田太郎",
    ];
    await getDb()
      .insert(contacts)
      .values(names.map((firstName) => ({ firstName, ownerId: user.id })));
    const exact = await getDb().execute<{ pair: string; score: number }>(sql`
      with names as (select id, crm_fold(first_name) as key from contacts)
      select a.id || '/' || b.id as pair, similarity(a.key, b.key) as score
      from names a join names b on a.id < b.id and left(a.key, 2) = left(b.key, 2)
      where similarity(a.key, b.key) >= 0.6::real`);
    expect(exact.rows.some((row) => row.score === 0.6)).toBe(true);
    const { items } = await findDuplicates(contextFor(user));
    const pairs = items.map(({ contact, duplicate }) => [contact.id, duplicate.id].sort().join("/"));
    expect(pairs.sort()).toEqual(exact.rows.map((row) => row.pair).sort());
  });

  it("finds shared addresses and similar names among readable contacts", async () => {
    const { user, cookie } = await session();
    const rows = await getDb()
      .insert(contacts)
      .values([
        { firstName: "Anna", lastName: "Müller", email: "anna@example.org", ownerId: user.id },
        { firstName: "Anna", lastName: "Mueller", ownerId: user.id },
        { firstName: "Müller", lastName: "Anna", ownerId: user.id },
        { firstName: "Ben", lastName: "Stone", additionalEmails: ["anna@example.org"], ownerId: user.id },
        { firstName: "Carla", lastName: "Diaz", ownerId: user.id },
        { firstName: "Anna", lastName: "Müller" },
      ])
      .returning();
    await refreshSearchText(
      getDb(),
      "contact",
      rows.map((row) => row.id),
    );
    const response = await request("GET", "/api/v1/contacts/duplicates", { cookie });
    expect(response.status).toBe(200);
    const pairs = response.body.items.map(
      (item: { contact: { name: string }; duplicate: { name: string }; reason: string }) =>
        [...[item.contact.name, item.duplicate.name].sort(), item.reason].join(" | "),
    );
    expect(pairs).toContain("Anna Müller | Ben Stone | same_email");
    expect(pairs).toContain("Anna Mueller | Anna Müller | similar_name");
    expect(pairs).toContain("Anna Müller | Müller Anna | similar_name");
    expect(pairs).toContain("Anna Mueller | Müller Anna | similar_name");
    expect(pairs.some((pair: string) => pair.includes("Carla"))).toBe(false);
    // The unowned contact is invisible to this user, so it pairs with nothing.
    expect(
      response.body.items.flatMap((item: { contact: { id: string }; duplicate: { id: string } }) => [
        item.contact.id,
        item.duplicate.id,
      ]),
    ).not.toContain(rows[5]!.id);
  });
});

describe("contact merge checks", () => {
  beforeEach(resetDatabase);

  const merge = (cookie: string, sourceId: string, targetId: string) =>
    request("POST", "/api/v1/contacts/merge", { cookie, body: { sourceId, targetId } });

  it("refuses the same contact written in other letter case", async () => {
    const { user, cookie } = await session();
    const [only] = await getDb().insert(contacts).values({ firstName: "Ida", ownerId: user.id }).returning();
    expect((await merge(cookie, only!.id.toUpperCase(), only!.id)).status).toBe(422);
    const [kept] = await getDb().select().from(contacts).where(eq(contacts.id, only!.id));
    expect(kept!.deletedAt).toBeNull();
  });

  it("moves the source's follow-up, and asks to resolve one when both have one", async () => {
    const { user, cookie } = await session();
    const [target, source, other] = await getDb()
      .insert(contacts)
      .values([
        { firstName: "Lea", ownerId: user.id },
        { firstName: "Lea", ownerId: user.id },
        { firstName: "Lea", ownerId: user.id },
      ])
      .returning();
    const followUp = (entityId: string) => ({
      entityType: "contact" as const,
      entityId,
      action: "Call back",
      dueDate: "2026-12-18",
      remind: true,
    });
    await getDb()
      .insert(followUps)
      .values([followUp(source!.id), followUp(other!.id), followUp(target!.id)]);
    expect((await merge(cookie, other!.id, target!.id)).status).toBe(409);
    await getDb().delete(followUps).where(eq(followUps.entityId, target!.id));

    expect((await merge(cookie, source!.id, target!.id)).status).toBe(200);
    const [moved] = await getDb().select().from(followUps).where(eq(followUps.entityId, target!.id));
    expect(moved).toMatchObject({ action: "Call back" });
  });

  it("needs the checks of the links it moves: the organization field and write access on deals", async () => {
    const { user, cookie } = await session();
    const owner = await createUser();
    const [target, source] = await getDb()
      .insert(contacts)
      .values([
        { firstName: "Max", ownerId: user.id },
        { firstName: "Max", ownerId: user.id },
      ])
      .returning();
    const [organization] = await getDb()
      .insert(organizations)
      .values({ name: "Club", ownerId: user.id })
      .returning();
    await getDb()
      .insert(contactOrganizations)
      .values({ contactId: source!.id, organizationId: organization!.id });
    // Only administrators may change the organizations of contacts.
    await getDb().insert(fieldPermissions).values({
      entityType: "contact",
      fieldKey: "organizationId",
      principalType: "role",
      principalId: "admin",
    });
    expect((await merge(cookie, source!.id, target!.id)).status).toBe(403);
    await getDb().delete(fieldPermissions);

    // A deal of someone else that the person can't change.
    const [pipeline] = await getDb().insert(pipelines).values({ name: "Main" }).returning();
    const [stage] = await getDb()
      .insert(pipelineStages)
      .values({ pipelineId: pipeline!.id, name: "Open" })
      .returning();
    const [deal] = await getDb()
      .insert(deals)
      .values({
        title: "Grant",
        currency: "EUR",
        pipelineId: pipeline!.id,
        stageId: stage!.id,
        ownerId: owner.id,
      })
      .returning();
    await getDb().insert(dealContacts).values({ dealId: deal!.id, contactId: source!.id });
    expect((await merge(cookie, source!.id, target!.id)).status).toBe(404);
    const [kept] = await getDb().select().from(contacts).where(eq(contacts.id, source!.id));
    expect(kept!.deletedAt).toBeNull();

    // Linked to the target already: the link stays with the source, so no check.
    await getDb().insert(dealContacts).values({ dealId: deal!.id, contactId: target!.id });
    expect((await merge(cookie, source!.id, target!.id)).status).toBe(200);
  });

  it("changes the deals it moves: version, history and webhook", async () => {
    const { user, cookie } = await session({ name: "Mo Merger" });
    const db = getDb();
    await db.insert(webhookSubscriptions).values({
      name: "Deals",
      url: "https://hooks.example.org/in",
      secretEncrypted: encryptSecret("s"),
      topics: ["deal.updated"],
    });
    const [target, source] = await db
      .insert(contacts)
      .values([
        { firstName: "Jo", ownerId: user.id },
        { firstName: "Joanna", ownerId: user.id },
      ])
      .returning();
    const [pipeline] = await db.insert(pipelines).values({ name: "Main" }).returning();
    const [stage] = await db
      .insert(pipelineStages)
      .values({ pipelineId: pipeline!.id, name: "Open" })
      .returning();
    const deal = (title: string, deletedAt: Date | null = null) => ({
      title,
      currency: "EUR",
      pipelineId: pipeline!.id,
      stageId: stage!.id,
      ownerId: user.id,
      deletedAt,
    });
    const [moved, deleted, shared] = await db
      .insert(deals)
      .values([deal("Moved"), deal("Deleted", new Date()), deal("Linked to both")])
      .returning();
    await db.insert(dealContacts).values([
      { dealId: moved!.id, contactId: source!.id },
      { dealId: deleted!.id, contactId: source!.id },
      { dealId: shared!.id, contactId: source!.id },
      { dealId: shared!.id, contactId: target!.id },
    ]);

    expect((await merge(cookie, source!.id, target!.id)).status).toBe(200);

    const rows = new Map((await db.select().from(deals)).map((row) => [row.id, row]));
    expect(rows.get(moved!.id)).toMatchObject({ version: 2, updatedByLabel: "Mo Merger" });
    expect(rows.get(deleted!.id)).toMatchObject({ version: 2 });
    expect(rows.get(shared!.id)).toMatchObject({ version: 1 });
    const history = await db.select().from(auditLog).where(eq(auditLog.entityType, "deal"));
    expect(history.map((entry) => entry.entityId).sort()).toEqual([moved!.id, deleted!.id].sort());
    expect(history[0]).toMatchObject({
      action: "update",
      changes: { contactIds: [[source!.id], [target!.id]] },
    });
    // A deleted deal is not announced.
    const sent = (await db.select().from(webhookDeliveries)).map((delivery) => delivery.payload);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      topic: "deal.updated",
      data: { id: moved!.id, version: 2, contacts: [{ contact: { id: target!.id } }] },
    });
  });

  it("moves queued email, so that it is logged on the kept contact once it is sent", async () => {
    const { user, cookie } = await session();
    const db = getDb();
    const [target, source, other] = await db
      .insert(contacts)
      .values(["Jo", "Joanna", "Pat"].map((firstName) => ({ firstName, ownerId: user.id })))
      .returning();
    const message = { toEmail: "jo@example.org", subject: "Hello", bodyHtml: "Hello", bodyText: "Hello" };
    const link = (contactId: string) => ({ contactId, role: "cc" as const });
    await db.insert(outboundMessages).values([
      { ...message, kind: "one", contactId: source!.id },
      { ...message, kind: "two", contactId: other!.id, contactLinks: [link(source!.id), link(other!.id)] },
      { ...message, kind: "three", contactId: other!.id },
    ]);
    expect((await merge(cookie, source!.id, target!.id)).status).toBe(200);
    const queued = await db.select().from(outboundMessages).orderBy(outboundMessages.kind);
    expect(queued.map(({ kind, contactId, contactLinks }) => ({ kind, contactId, contactLinks }))).toEqual([
      { kind: "one", contactId: target!.id, contactLinks: [] },
      { kind: "three", contactId: other!.id, contactLinks: [] },
      { kind: "two", contactId: other!.id, contactLinks: [link(target!.id), link(other!.id)] },
    ]);
  });

  it("accounts for every column that can lead to a contact", async () => {
    const { rows } = await getDb().execute<{ name: string }>(sql`
      select table_name || '.' || column_name as name from information_schema.columns
      where table_schema = 'public' and (column_name in ('contact_id', 'contact_links', 'entity_id', 'record_id')
          or table_name = 'mailings' and column_name = 'audience')
      order by 1`);
    // A new column: decide what a merge does with it (merge.ts, records/source-ids.ts), then add it here.
    expect(rows.map((row) => row.name)).toEqual(
      [
        "activities.entity_id",
        "attendance_evidence.contact_id",
        "contact_organizations.contact_id",
        "deal_contacts.contact_id",
        "email_contacts.contact_id",
        "event_participants.contact_id",
        "follow_ups.entity_id",
        "form_submissions.contact_id",
        "hubspot_links.record_id",
        "import_identities.record_id",
        "mailing_recipients.contact_id",
        "outbound_messages.contact_id",
        "outbound_messages.contact_links",
        "segment_members.contact_id",
        // These stay with the merged contact.
        "audit_log.entity_id",
        "mailings.audience",
        "notifications.entity_id",
        "object_grants.entity_id",
      ].sort(),
    );
  });

  it("moves only checked links when another edit unlinks contacts during the merge", async () => {
    const user = await createUser({ role: "admin" });
    const ctx = contextFor(user);
    const db = getDb();
    const [source, target] = await db
      .insert(contacts)
      .values([
        { firstName: "Jo", ownerId: user.id },
        { firstName: "Joanna", ownerId: user.id },
      ])
      .returning();
    const [pipeline] = await db.insert(pipelines).values({ name: "Main" }).returning();
    const [stage] = await db
      .insert(pipelineStages)
      .values({ name: "Open", pipelineId: pipeline!.id })
      .returning();
    const rows = await db
      .insert(deals)
      .values(
        ["First", "Second", "Shared"].map((title) => ({
          title,
          currency: "EUR",
          pipelineId: pipeline!.id,
          stageId: stage!.id,
          ownerId: user.id,
        })),
      )
      .returning();
    const [first, second, shared] = rows.sort((a, b) => a.id.localeCompare(b.id));
    const [, removed, , duplicate] = await db
      .insert(dealContacts)
      .values([
        { dealId: first!.id, contactId: source!.id },
        { dealId: second!.id, contactId: source!.id },
        { dealId: shared!.id, contactId: source!.id },
        { dealId: shared!.id, contactId: target!.id },
      ])
      .returning();
    const before = await contactIdsOf(db, shared!.id);
    let merge: ReturnType<typeof mergeContacts> | undefined;
    await db.transaction(async (tx) => {
      // Hold the first lock until the merge has selected which links need checks.
      await tx.select().from(deals).where(eq(deals.id, first!.id)).for("update");
      merge = mergeContacts(ctx, { sourceId: source!.id, targetId: target!.id });
      await vi.waitFor(
        async () => {
          const blocked = await tx.execute(sql`
          select 1 from pg_locks where not granted and pg_backend_pid() = any(pg_blocking_pids(pid))`);
          expect(blocked.rowCount).toBe(1);
        },
        { timeout: 3000 },
      );
      await removeDealContact(ctx, shared!.id, duplicate!.id);
      await removeDealContact(ctx, second!.id, removed!.id);
    });
    await merge;
    expect(await contactIdsOf(db, first!.id)).toEqual([target!.id]);
    const current = await contactIdsOf(db, shared!.id);
    expect(current).toEqual([source!.id]);
    const history = await db.select().from(auditLog).where(eq(auditLog.entityId, shared!.id));
    expect(history).toMatchObject([{ changes: { contactIds: [before, current] } }]);
    // The second deal changed only once, when its link was removed.
    expect(await contactIdsOf(db, second!.id)).toEqual([]);
    const [unlinked] = await db.select().from(deals).where(eq(deals.id, second!.id));
    expect(unlinked!.version).toBe(2);
  });

  it("takes the email status of an address it takes from the source", async () => {
    const { user, cookie } = await session();
    await getDb()
      .insert(emailSuppressions)
      .values({
        addressHash: addressHash("gone@example.org"),
        email: "gone@example.org",
        reason: "bounced",
        source: "test",
      });
    const [target, source] = await getDb()
      .insert(contacts)
      .values([
        { firstName: "Ola", ownerId: user.id },
        { firstName: "Ola", ownerId: user.id, email: "gone@example.org", emailStatus: "bounced" },
      ])
      .returning();
    const merged = await merge(cookie, source!.id, target!.id);
    expect(merged.status).toBe(200);
    expect(merged.body).toMatchObject({ email: "gone@example.org", emailStatus: "bounced" });
  });
});
