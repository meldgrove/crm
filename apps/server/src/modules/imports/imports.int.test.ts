import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { ImportRowResult } from "@crm/shared/api/imports";
import { getDb } from "../../db/client";
import {
  activities,
  auditLog,
  contactOrganizations,
  contacts,
  customFieldDefinitions,
  importRuns,
  organizations,
  tags,
  webhookDeliveries,
  webhookSubscriptions,
} from "../../db/schema";
import { encryptSecret } from "../../core/crypto";
import { createApiKey, createTeam, createUser, request, resetDatabase, signIn } from "../../test/helpers";

const PASSWORD = "long-enough-password";

async function session(options: Parameters<typeof createUser>[0] = {}) {
  const user = await createUser({ ...options, password: PASSWORD });
  return { user, cookie: await signIn(user.email, PASSWORD) };
}

const admin = () => session({ role: "admin", name: "Avery Admin" });

type Cells = Record<string, string | null>;
const rows = (...items: Cells[]) => items.map((values, index) => ({ row: index + 1, values }));
const statuses = (results: ImportRowResult[]) => results.map((result) => result.status);

async function customFields() {
  await getDb()
    .insert(customFieldDefinitions)
    .values([
      { entityType: "contact", key: "nickname", label: "Nickname", type: "text" },
      { entityType: "contact", key: "bio", label: "Bio", type: "textarea" },
      { entityType: "contact", key: "score", label: "Score", type: "number" },
      { entityType: "contact", key: "pledge", label: "Pledge", type: "currency" },
      { entityType: "contact", key: "joined", label: "Joined", type: "date" },
      { entityType: "contact", key: "last_seen", label: "Last seen", type: "datetime" },
      {
        entityType: "contact",
        key: "region",
        label: "Region",
        type: "select",
        options: [
          { value: "north", label: "North", color: "gray", archived: false },
          { value: "south", label: "South", color: "gray", archived: false },
          { value: "old", label: "Old", color: "gray", archived: true },
        ],
      },
      {
        entityType: "contact",
        key: "topics",
        label: "Topics",
        type: "multi_select",
        options: [
          { value: "water", label: "Water", color: "blue", archived: false },
          { value: "soil", label: "Soil", color: "green", archived: false },
        ],
      },
      { entityType: "contact", key: "volunteer", label: "Volunteer", type: "boolean" },
      { entityType: "contact", key: "work_email", label: "Work email", type: "email" },
      { entityType: "contact", key: "fax", label: "Fax", type: "phone" },
      { entityType: "contact", key: "blog", label: "Blog", type: "url" },
      {
        entityType: "contact",
        key: "code",
        label: "Code",
        type: "text",
        validation: { maxLength: 5 },
      },
      { entityType: "contact", key: "retired", label: "Retired", type: "text", isArchived: true },
    ]);
}

const fullMapping = {
  "First name": "firstName",
  "Last name": "lastName",
  "E-mail": "email",
  "Other emails": "additionalEmails",
  Birthday: "birthday",
  Organization: "organizationId",
  Owner: "ownerId",
  Team: "teamId",
  Tags: "tags",
  Nickname: "custom.nickname",
  Bio: "custom.bio",
  Score: "custom.score",
  Pledge: "custom.pledge",
  Joined: "custom.joined",
  "Last seen": "custom.last_seen",
  Region: "custom.region",
  Topics: "custom.topics",
  Volunteer: "custom.volunteer",
  "Work email": "custom.work_email",
  Fax: "custom.fax",
  Blog: "custom.blog",
};

describe("imports API", () => {
  beforeEach(resetDatabase);

  it("lists the mappable fields with formats, custom fields and required groups", async () => {
    await customFields();
    const { cookie } = await admin();
    const response = await request("GET", "/api/v1/imports/contact/fields", { cookie });
    expect(response.status).toBe(200);
    const fields = response.body.fields as { id: string; format: string; required: boolean }[];
    const byId = new Map(fields.map((field) => [field.id, field]));
    expect(byId.get("email")).toMatchObject({ format: "email", source: "core", label: "Email" });
    expect(byId.get("additionalEmails")?.format).toBe("email_list");
    expect(byId.get("tags")?.format).toBe("list");
    expect(byId.get("ownerId")?.format).toBe("user_email");
    expect(byId.get("teamId")?.format).toBe("team_name");
    expect(byId.get("organizationId")?.format).toBe("organization_name");
    expect(byId.get("birthday")).toMatchObject({ format: "date", example: "2026-03-31" });
    expect(byId.get("custom.region")).toMatchObject({
      format: "select",
      source: "custom",
      options: expect.arrayContaining([{ value: "north", label: "North", archived: false }]),
    });
    expect(byId.get("custom.pledge")?.format).toBe("number");
    expect(byId.get("custom.last_seen")?.format).toBe("datetime");
    // Not part of the write API, or archived.
    for (const id of ["name", "emailStatus", "createdAt", "createdBy", "custom.retired"]) {
      expect(byId.has(id)).toBe(false);
    }
    expect(response.body).toMatchObject({ requiredGroups: [["firstName", "lastName"]], duplicates: "email" });
  });

  it("documents the import, export and dashboard endpoints in the OpenAPI document", async () => {
    const response = await request("GET", "/api/v1/openapi.json");
    expect(response.status).toBe(200);
    const paths = response.body.paths as Record<string, Record<string, unknown>>;
    expect(Object.keys(paths["/imports/{type}/review"]!)).toEqual(["post"]);
    expect(paths["/imports/{type}/commit"]).toHaveProperty("post");
    expect(paths["/imports/{type}/fields"]).toHaveProperty("get");
    expect(paths["/imports/runs"]).toHaveProperty("get");
    expect(paths["/imports/runs/{id}/finish"]).toHaveProperty("post");
    expect(paths["/exports/full"]).toHaveProperty("post");
    expect(paths["/dashboard"]).toHaveProperty("get");
    expect(response.body.components.schemas).toHaveProperty("ImportRowResult");
  });

  it("is for signed-in administrators only", async () => {
    const { cookie } = await session({ role: "manager" });
    expect((await request("GET", "/api/v1/imports/contact/fields", { cookie })).status).toBe(403);
    const review = await request("POST", "/api/v1/imports/contact/review", {
      cookie,
      body: { mapping: { Last: "lastName" }, rows: rows({ Last: "Moreno" }) },
    });
    expect(review.status).toBe(403);
    expect((await request("GET", "/api/v1/imports/runs", { cookie })).status).toBe(403);
    const { token } = await createApiKey({ role: "admin" });
    expect((await request("GET", "/api/v1/imports/contact/fields", { token })).status).toBe(403);
    const commit = await request("POST", "/api/v1/imports/contact/commit", {
      token,
      body: { mapping: { Last: "lastName" }, rows: rows({ Last: "Moreno" }) },
    });
    expect(commit.status).toBe(403);
    expect(await getDb().select().from(contacts)).toHaveLength(0);
  });

  it("reads every field kind and reviews without saving anything", async () => {
    await customFields();
    const { cookie } = await admin();
    const owner = await createUser({ name: "Olive Owner", email: "olive@example.org" });
    const team = await createTeam("Field Team");
    await getDb().insert(organizations).values({ name: "Green Garden Club" });
    const row = {
      "First name": "Ada",
      "Last name": "Moreno",
      "E-mail": "Ada@Example.org",
      "Other emails": '["ada.l@example.org"]',
      Birthday: "1815-12-10",
      Organization: "  green garden   club",
      Owner: "OLIVE@example.org",
      Team: "field team",
      Tags: '["Donor","VIP"]',
      Nickname: "'=Countess",
      Bio: "Wrote the first program",
      Score: "42.5",
      Pledge: "1234.567",
      Joined: "2026-03-31",
      "Last seen": "2026-03-31T18:00:00+02:00",
      Region: "South",
      Topics: '["water","Soil"]',
      Volunteer: "TRUE",
      "Work email": "ADA@work.example.org",
      Fax: "+44 20 1234",
      Blog: "https://ada.example.org",
    };
    const review = await request("POST", "/api/v1/imports/contact/review", {
      cookie,
      body: { mapping: fullMapping, rows: rows(row) },
    });
    expect(review.status).toBe(200);
    expect(review.body).toMatchObject({
      created: 0,
      duplicates: 0,
      errors: 0,
      results: [{ row: 1, status: "valid", keys: ["email:ada@example.org", "email:ada.l@example.org"] }],
    });
    // Review writes nothing: no contacts, tags, audit entries, timeline entries or runs.
    expect(await getDb().select().from(contacts)).toHaveLength(0);
    expect(await getDb().select().from(tags)).toHaveLength(0);
    expect(await getDb().select().from(auditLog).where(eq(auditLog.category, "record"))).toHaveLength(0);
    expect(await getDb().select().from(activities)).toHaveLength(0);

    const commit = await request("POST", "/api/v1/imports/contact/commit", {
      cookie,
      body: { mapping: fullMapping, rows: rows(row) },
    });
    expect(commit.status).toBe(200);
    expect(commit.body).toMatchObject({ created: 1, results: [{ row: 1, status: "created" }] });
    const [contact] = await getDb().select().from(contacts);
    expect(contact).toMatchObject({
      id: commit.body.results[0].id,
      firstName: "Ada",
      lastName: "Moreno",
      email: "ada@example.org",
      additionalEmails: ["ada.l@example.org"],
      birthday: "1815-12-10",
      ownerId: owner.id,
      teamId: team.id,
      tags: ["Donor", "VIP"],
      customFields: {
        nickname: "=Countess",
        bio: "Wrote the first program",
        score: 42.5,
        pledge: 1234.57,
        joined: "2026-03-31",
        last_seen: "2026-03-31T16:00:00.000Z",
        region: "south",
        topics: ["water", "soil"],
        volunteer: true,
        work_email: "ada@work.example.org",
        fax: "+44 20 1234",
        blog: "https://ada.example.org/",
      },
    });
    const links = await getDb().select().from(contactOrganizations);
    expect(links).toMatchObject([{ contactId: contact!.id, isPrimary: true }]);
    expect(contact!.searchText).toContain("moreno");
  });

  it("reports invalid cells by field with the expected format", async () => {
    await customFields();
    const { cookie } = await admin();
    await getDb()
      .insert(organizations)
      .values([{ name: "Twin Org" }, { name: "twin org" }]);
    await createTeam("Archived");
    const review = await request("POST", "/api/v1/imports/contact/review", {
      cookie,
      body: {
        mapping: fullMapping,
        rows: rows(
          { "First name": "A", Birthday: "10.12.1815", Score: "1.234,5", Volunteer: "yes" },
          { "Last name": "B", Region: "East", Topics: "water, soil", Tags: "Donor; VIP" },
          { "Last name": "C", Owner: "nobody@example.org", Team: "No such team", Organization: "Twin Org" },
          { "Last name": "D", "E-mail": "not-an-email", "Last seen": "2026-03-31 18:00" },
          { "E-mail": "nameless@example.org" },
          { "Last name": "F", Region: "old" },
        ),
      },
    });
    expect(review.status).toBe(200);
    const results = review.body.results as Extract<ImportRowResult, { status: "error" }>[];
    expect(statuses(results)).toEqual(["error", "error", "error", "error", "error", "error"]);
    expect(Object.keys(results[0]!.fields).sort()).toEqual(["birthday", "custom.score", "custom.volunteer"]);
    expect(results[0]!.fields.birthday![0]).toContain("YYYY-MM-DD");
    expect(results[0]!.fields["custom.score"]![0]).toContain("1234.50");
    expect(Object.keys(results[1]!.fields).sort()).toEqual(["custom.region", "custom.topics", "tags"]);
    expect(results[2]!.fields).toEqual({
      ownerId: ["No active user has the email nobody@example.org"],
      teamId: ["No team is named No such team"],
      organizationId: ["Several organizations are named Twin Org"],
    });
    expect(Object.keys(results[3]!.fields).sort()).toEqual(["custom.last_seen", "email"]);
    expect(results[4]!.fields).toMatchObject({ firstName: ["Enter a first or last name"] });
    expect(results[5]!.fields).toEqual({ "custom.region": ["Old is archived"] });
    expect(results[0]!.message).toBeTruthy();
  });

  it("checks the mapping", async () => {
    const { cookie } = await admin();
    const unknown = await request("POST", "/api/v1/imports/contact/review", {
      cookie,
      body: { mapping: { A: "lastName", B: "nope" }, rows: rows({ A: "x" }) },
    });
    expect(unknown.status).toBe(422);
    expect(unknown.body.error.fields.mapping).toContain("Unknown field nope");
    const twice = await request("POST", "/api/v1/imports/contact/review", {
      cookie,
      body: { mapping: { A: "lastName", B: "lastName" }, rows: rows({ A: "x" }) },
    });
    expect(twice.body.error.fields.mapping).toContain("Two columns are mapped to Last name");
    const noName = await request("POST", "/api/v1/imports/contact/review", {
      cookie,
      body: { mapping: { A: "email" }, rows: rows({ A: "a@example.org" }) },
    });
    expect(noName.body.error.fields.mapping).toContain("Map a column to First name or Last name");
    await getDb()
      .insert(customFieldDefinitions)
      .values({ entityType: "contact", key: "level", label: "Level", type: "text", isRequired: true });
    const required = await request("POST", "/api/v1/imports/contact/review", {
      cookie,
      body: { mapping: { A: "lastName" }, rows: rows({ A: "x" }) },
    });
    expect(required.body.error.fields.mapping).toContain("Map a column to Level");
  });

  it("finds duplicates in the database and within the file", async () => {
    const { cookie } = await admin();
    await getDb()
      .insert(contacts)
      .values([
        { lastName: "Existing", email: "taken@example.org" },
        { lastName: "Other", email: "other@example.org", additionalEmails: ["alias@example.org"] },
        { lastName: "Deleted", email: "gone@example.org", deletedAt: new Date() },
      ]);
    const byName = async (lastName: string) =>
      (await getDb().select().from(contacts).where(eq(contacts.lastName, lastName)))[0];
    const existing = await byName("Existing");
    const other = await byName("Other");
    const mapping = { Name: "lastName", Email: "email", More: "additionalEmails" };
    const body = {
      mapping,
      rows: rows(
        { Name: "One", Email: "TAKEN@example.org" },
        { Name: "Two", Email: "new@example.org", More: '["alias@example.org"]' },
        { Name: "Three", Email: "fresh@example.org" },
        { Name: "Four", Email: "x@example.org", More: '["fresh@example.org"]' },
        { Name: "Five", Email: "gone@example.org" },
        { Name: "Six" },
        { Name: "Seven" },
      ),
    };
    const review = await request("POST", "/api/v1/imports/contact/review", { cookie, body });
    expect(review.body.results).toEqual([
      {
        row: 1,
        status: "duplicate",
        rule: "email",
        value: "taken@example.org",
        existingId: existing!.id,
        duplicateOfRow: null,
      },
      {
        row: 2,
        status: "duplicate",
        rule: "email",
        value: "alias@example.org",
        existingId: other!.id,
        duplicateOfRow: null,
      },
      { row: 3, status: "valid", keys: ["email:fresh@example.org"] },
      {
        row: 4,
        status: "duplicate",
        rule: "email",
        value: "fresh@example.org",
        existingId: null,
        duplicateOfRow: 3,
      },
      { row: 5, status: "valid", keys: ["email:gone@example.org"] },
      { row: 6, status: "valid", keys: [] },
      { row: 7, status: "valid", keys: [] },
    ]);

    // A later batch of the same file passes the keys of earlier valid rows.
    const later = await request("POST", "/api/v1/imports/contact/review", {
      cookie,
      body: {
        mapping,
        rows: [{ row: 501, values: { Name: "Again", Email: "Fresh@example.org" } }],
        seen: { "email:fresh@example.org": 3 },
      },
    });
    expect(later.body.results[0]).toMatchObject({ status: "duplicate", duplicateOfRow: 3 });

    const commit = await request("POST", "/api/v1/imports/contact/commit", { cookie, body });
    expect(statuses(commit.body.results)).toEqual([
      "duplicate",
      "duplicate",
      "created",
      "duplicate",
      "created",
      "created",
      "created",
    ]);
    expect(commit.body).toMatchObject({ created: 4, duplicates: 3, errors: 0 });
    // The next batch finds rows the import created as existing records.
    const again = await request("POST", "/api/v1/imports/contact/commit", {
      cookie,
      body: { mapping, rows: [{ row: 501, values: { Name: "Again", Email: "fresh@example.org" } }] },
    });
    expect(again.body.results[0]).toMatchObject({
      status: "duplicate",
      existingId: commit.body.results[2].id,
    });
  });

  it("gives the same outcome in review and commit, row by row", async () => {
    await customFields();
    const { cookie } = await admin();
    const body = {
      mapping: { Name: "lastName", Email: "email", Code: "custom.code", Score: "custom.score" },
      rows: rows(
        { Name: "Fine", Email: "fine@example.org", Code: "abc" },
        { Name: "Too long", Code: "abcdefgh" },
        { Name: "Bad score", Score: "many" },
        { Name: "Twin", Email: "fine@example.org" },
        { Name: "Also fine", Score: "7" },
      ),
    };
    const review = await request("POST", "/api/v1/imports/contact/review", { cookie, body });
    const commit = await request("POST", "/api/v1/imports/contact/commit", { cookie, body });
    const expected = ["valid", "error", "error", "duplicate", "valid"];
    expect(statuses(review.body.results)).toEqual(expected);
    expect(statuses(commit.body.results)).toEqual(
      expected.map((status) => (status === "valid" ? "created" : status)),
    );
    for (const index of [1, 2, 3]) {
      const { keys: _keys, ...withoutKeys } = review.body.results[index];
      expect(commit.body.results[index]).toEqual(withoutKeys);
    }
    // The service's own validation failed inside the row's savepoint; the other rows were saved.
    expect(commit.body.results[1]).toMatchObject({ fields: { "custom.code": ["At most 5 characters"] } });
    const saved = await getDb().select({ lastName: contacts.lastName }).from(contacts);
    expect(saved.map((row) => row.lastName).sort()).toEqual(["Also fine", "Fine"]);
  });

  it("creates records with import attribution, audit, timeline and webhooks", async () => {
    await getDb()
      .insert(webhookSubscriptions)
      .values({
        name: "All",
        url: "https://hooks.example.org/in",
        secretEncrypted: encryptSecret("s"),
        topics: ["*"],
      });
    const { user, cookie } = await admin();
    const commit = await request("POST", "/api/v1/imports/contact/commit", {
      cookie,
      body: {
        mapping: { Name: "lastName", Tags: "tags" },
        rows: rows({ Name: "Imported", Tags: '["New"]' }),
      },
    });
    const id = commit.body.results[0].id as string;
    const contact = await request("GET", `/api/v1/contacts/${id}`, { cookie });
    expect(contact.body).toMatchObject({
      createdBy: { kind: "import", id: user.id, label: "Avery Admin" },
      updatedBy: { kind: "import", id: user.id },
      owner: { id: user.id },
      tags: ["New"],
    });
    const [entry] = await getDb().select().from(auditLog).where(eq(auditLog.entityId, id));
    expect(entry).toMatchObject({ action: "create", actorKind: "import", actorId: user.id });
    const [timeline] = await getDb().select().from(activities).where(eq(activities.entityId, id));
    expect(timeline).toMatchObject({ title: "Contact created", actorKind: "import" });
    const deliveries = await getDb().select().from(webhookDeliveries);
    expect(deliveries.map((delivery) => delivery.topic)).toEqual(["contact.created"]);
    expect(deliveries[0]!.payload).toMatchObject({ data: { id, createdBy: { kind: "import" } } });
    // The person stays themselves outside the import.
    const direct = await request("POST", "/api/v1/contacts", { cookie, body: { lastName: "Direct" } });
    expect(direct.body.createdBy.kind).toBe("user");
  });

  it("reviews and commits a full batch of 500 rows", async () => {
    const { cookie } = await admin();
    const full = Array.from({ length: 500 }, (_, index) => ({
      row: index + 1,
      values: { Name: `Person ${index}`, Email: `person${index}@example.org`, Tags: '["Bulk"]' },
    }));
    const body = { mapping: { Name: "lastName", Email: "email", Tags: "tags" }, rows: full };
    const started = Date.now();
    const review = await request("POST", "/api/v1/imports/contact/review", { cookie, body });
    const reviewed = Date.now();
    expect(review.body.results.filter((result: ImportRowResult) => result.status === "valid")).toHaveLength(
      500,
    );
    const commit = await request("POST", "/api/v1/imports/contact/commit", { cookie, body });
    expect(commit.body.created).toBe(500);
    expect(await getDb().select({ id: contacts.id }).from(contacts)).toHaveLength(500);
    expect(reviewed - started).toBeLessThan(20_000);
  });

  it("enforces the request limits", async () => {
    const { cookie } = await admin();
    const many = Array.from({ length: 501 }, (_, index) => ({
      row: index + 1,
      values: { A: `Name ${index}` },
    }));
    const tooMany = await request("POST", "/api/v1/imports/contact/review", {
      cookie,
      body: { mapping: { A: "lastName" }, rows: many },
    });
    expect(tooMany.status).toBe(422);
    const big = "x".repeat(20_000);
    const heavy = Array.from({ length: 160 }, (_, index) => ({ row: index + 1, values: { A: big } }));
    const tooLarge = await request("POST", "/api/v1/imports/contact/commit", {
      cookie,
      body: { mapping: { A: "lastName" }, rows: heavy },
    });
    expect(tooLarge.status).toBe(413);
    expect(tooLarge.body.error.code).toBe("payload_too_large");
    const columns = Object.fromEntries(Array.from({ length: 201 }, (_, index) => [`C${index}`, "lastName"]));
    const wide = await request("POST", "/api/v1/imports/contact/review", {
      cookie,
      body: { mapping: columns, rows: rows({ C0: "x" }) },
    });
    expect(wide.status).toBe(422);
    const duplicateRows = await request("POST", "/api/v1/imports/contact/review", {
      cookie,
      body: {
        mapping: { A: "lastName" },
        rows: [
          { row: 1, values: { A: "x" } },
          { row: 1, values: { A: "y" } },
        ],
      },
    });
    expect(duplicateRows.status).toBe(422);
    expect(await getDb().select().from(contacts)).toHaveLength(0);
  });

  it("records runs: counts per batch, finish once, history", async () => {
    const { user, cookie } = await admin();
    const started = await request("POST", "/api/v1/imports/runs", {
      cookie,
      body: { type: "contact", fileName: "members.csv", totalRows: 5, errorRows: 1, duplicateRows: 1 },
    });
    expect(started.status).toBe(200);
    expect(started.body).toMatchObject({
      status: "running",
      totalRows: 5,
      skippedCount: 1,
      errorCount: 1,
      createdCount: 0,
    });
    const runId = started.body.id as string;
    await getDb().insert(contacts).values({ lastName: "Existing", email: "taken@example.org" });
    const commit = await request("POST", "/api/v1/imports/contact/commit", {
      cookie,
      body: {
        runId,
        mapping: { Name: "lastName", Email: "email" },
        rows: rows({ Name: "One" }, { Name: "Two", Email: "taken@example.org" }, { Name: "Three" }),
      },
    });
    expect(commit.body).toMatchObject({ created: 2, duplicates: 1 });
    // The response got lost and the wizard sends the batch again: nothing is saved twice.
    const retried = await request("POST", "/api/v1/imports/contact/commit", {
      cookie,
      body: {
        runId,
        mapping: { Name: "lastName", Email: "email" },
        rows: rows({ Name: "One" }, { Name: "Two", Email: "taken@example.org" }, { Name: "Three" }),
      },
    });
    expect(retried.body).toMatchObject({ created: 2, duplicates: 1 });
    expect(await getDb().select().from(contacts)).toHaveLength(3);
    const wrongType = await request("POST", "/api/v1/imports/organization/commit", {
      cookie,
      body: { runId, mapping: { Name: "name" }, rows: rows({ Name: "Org" }) },
    });
    expect([404, 422]).toContain(wrongType.status);

    const finished = await request("POST", `/api/v1/imports/runs/${runId}/finish`, { cookie, body: {} });
    expect(finished.body).toMatchObject({
      status: "completed",
      createdCount: 2,
      skippedCount: 2,
      errorCount: 1,
      fileName: "members.csv",
      createdBy: { id: user.id, label: "Avery Admin" },
    });
    expect(finished.body.completedAt).toBeTruthy();
    const again = await request("POST", `/api/v1/imports/runs/${runId}/finish`, {
      cookie,
      body: { status: "failed" },
    });
    expect(again.body.status).toBe("completed");
    const audits = await getDb().select().from(auditLog).where(eq(auditLog.action, "import"));
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      entityType: "import_run",
      entityId: runId,
      actorKind: "user",
      changes: { created: 2, duplicates: 2, errors: 1, fileName: "members.csv" },
    });

    const closed = await request("POST", "/api/v1/imports/contact/commit", {
      cookie,
      body: { runId, mapping: { Name: "lastName" }, rows: rows({ Name: "Late" }) },
    });
    expect(closed.status).toBe(409);

    const history = await request("GET", "/api/v1/imports/runs", { cookie });
    expect(history.body.items).toHaveLength(1);
    expect(history.body.items[0]).toMatchObject({ id: runId, type: "contact", status: "completed" });

    const other = await admin();
    const foreign = await request("POST", "/api/v1/imports/contact/commit", {
      cookie: other.cookie,
      body: { runId, mapping: { Name: "lastName" }, rows: rows({ Name: "X" }) },
    });
    expect(foreign.status).toBe(404);
    expect(await getDb().select().from(importRuns)).toHaveLength(1);
  });
});
