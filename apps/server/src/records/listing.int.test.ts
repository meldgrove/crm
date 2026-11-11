import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { FilterRule, FilterState } from "@crm/shared/filters";
import type { FieldOption } from "@crm/shared/custom-fields";
import { getDb } from "../db/client";
import {
  contactOrganizations,
  contacts,
  customFieldDefinitions,
  objectGrants,
  organizations,
  settings,
} from "../db/schema";
import { refreshSearchText } from "../core/search-text";
import type { Principal } from "../auth/principal";
import {
  contextFor,
  createApiKey,
  createTeam,
  createUser,
  request,
  resetDatabase,
  systemContext,
} from "../test/helpers";
import { filterCondition, listRecords } from "./listing";

type ContactInput = typeof contacts.$inferInsert;

async function addContacts(rows: ContactInput[]) {
  const created = await getDb().insert(contacts).values(rows).returning({ id: contacts.id });
  await refreshSearchText(
    getDb(),
    "contact",
    created.map((row) => row.id),
  );
  return created.map((row) => row.id);
}

const option = (value: string, archived = false): FieldOption => ({
  value,
  label: value[0]!.toUpperCase() + value.slice(1),
  color: "gray",
  archived,
});

async function addField(
  values: Partial<typeof customFieldDefinitions.$inferInsert> & { key: string; type: string },
) {
  await getDb()
    .insert(customFieldDefinitions)
    .values({
      entityType: "contact",
      label: values.key,
      ...values,
    } as typeof customFieldDefinitions.$inferInsert);
}

const rule = (field: string, operator: FilterRule["operator"], value?: FilterRule["value"]): FilterState => ({
  connector: "and",
  groups: [{ connector: "and", rules: [{ field, operator, ...(value === undefined ? {} : { value }) }] }],
});

async function names(principal: Principal, filter?: FilterState, extra: Record<string, unknown> = {}) {
  const list = await listRecords(contextFor(principal), "contact", {
    filter: filter ? JSON.stringify(filter) : undefined,
    pageSize: 200,
    sort: "firstName",
    ...extra,
  });
  return list.items.map((item) => String(item.values.name));
}

describe("record listing", () => {
  beforeEach(resetDatabase);

  it("lists exactly the contacts each principal can read, with their access level", async () => {
    const teamA = await createTeam("A");
    const owner = await createUser();
    const member = await createUser({ teams: [{ id: teamA.id }] });
    const lead = await createUser({ teams: [{ id: teamA.id, role: "lead" }] });
    const viewer = await createUser({ role: "viewer", teams: [{ id: teamA.id }] });
    const admin = await createUser({ role: "admin" });
    const outsider = await createUser();
    const { principal: key } = await createApiKey();
    const [ownedId, teamId, , sharedId, keyId] = await addContacts([
      { firstName: "Owned", ownerId: owner.id },
      { firstName: "Team", teamId: teamA.id },
      { firstName: "Private" },
      { firstName: "Shared" },
      { firstName: "Keyed" },
    ]);
    await getDb()
      .insert(objectGrants)
      .values([
        {
          entityType: "contact",
          entityId: sharedId!,
          principalType: "user",
          principalId: outsider.id,
          level: "write",
        },
        {
          entityType: "contact",
          entityId: keyId!,
          principalType: "api_key",
          principalId: key.id,
          level: "read",
        },
        {
          entityType: "contact",
          entityId: ownedId!,
          principalType: "team",
          principalId: null,
          level: "read",
        },
      ]);

    expect(await names(owner)).toEqual(["Owned"]);
    expect(await names(member)).toEqual(["Owned", "Team"]);
    expect(await names(outsider)).toEqual(["Owned", "Shared"]);
    expect(await names(key)).toEqual(["Keyed", "Owned"]);
    expect(await names(admin)).toHaveLength(5);

    const access = async (principal: Principal) =>
      Object.fromEntries(
        (await listRecords(contextFor(principal), "contact", { pageSize: 50 })).items.map((item) => [
          item.values.name,
          item.access,
        ]),
      );
    expect(await access(member)).toEqual({ Owned: "read", Team: "write" });
    expect(await access(lead)).toEqual({ Owned: "read", Team: "manage" });
    expect(await access(viewer)).toEqual({ Owned: "read", Team: "read" });
    expect(await access(outsider)).toEqual({ Owned: "read", Shared: "write" });
    expect((await access(owner)).Owned).toBe("manage");
    expect(teamId).toBeDefined();
  });

  it("filters text, email, phone and name fields ignoring case and accents", async () => {
    await addContacts([
      { firstName: "Jürgen", lastName: "Müller", email: "jm@example.org", jobTitle: "Director" },
      { firstName: "Anna", lastName: "Mueller", email: "anna@example.org" },
      { firstName: "Bob", lastName: "Smith", jobTitle: "" },
    ]);
    const admin = await createUser({ role: "admin" });
    expect(await names(admin, rule("lastName", "contains", "muller"))).toEqual([
      "Anna Mueller",
      "Jürgen Müller",
    ]);
    expect(await names(admin, rule("name", "starts_with", "jur"))).toEqual(["Jürgen Müller"]);
    expect(await names(admin, rule("email", "equals", "JM@example.org"))).toEqual(["Jürgen Müller"]);
    // Negative operators include records without a value.
    expect(await names(admin, rule("jobTitle", "not_equals", "director"))).toEqual([
      "Anna Mueller",
      "Bob Smith",
    ]);
    expect(await names(admin, rule("jobTitle", "not_contains", "dir"))).toEqual([
      "Anna Mueller",
      "Bob Smith",
    ]);
    expect(await names(admin, rule("jobTitle", "is_empty"))).toEqual(["Anna Mueller", "Bob Smith"]);
    expect(await names(admin, rule("jobTitle", "is_not_empty"))).toEqual(["Jürgen Müller"]);
    expect(await names(admin, rule("email", "in", ["anna@example.org", "x@example.org"]))).toEqual([
      "Anna Mueller",
    ]);
    expect(await names(admin, rule("lastName", "contains", "50%"))).toEqual([]);
  });

  it("filters custom fields of every kind", async () => {
    await addField({ key: "level", type: "number" });
    await addField({ key: "donated", type: "date" });
    await addField({ key: "volunteer", type: "boolean" });
    await addField({ key: "region", type: "select", options: [option("north"), option("south", true)] });
    await addField({ key: "topics", type: "multi_select", options: [option("climate"), option("health")] });
    await addField({ key: "nickname", type: "text" });
    const today = new Date().toISOString().slice(0, 10);
    const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
    await addContacts([
      {
        firstName: "A",
        customFields: {
          level: 5,
          donated: daysAgo(3),
          volunteer: true,
          region: "north",
          topics: ["climate"],
        },
      },
      {
        firstName: "B",
        customFields: {
          level: 12.5,
          donated: daysAgo(40),
          volunteer: false,
          region: "south",
          topics: ["health", "climate"],
        },
      },
      { firstName: "C", customFields: { nickname: "Cee", level: "broken" } },
    ]);
    const admin = await createUser({ role: "admin" });
    expect(await names(admin, rule("custom.level", "gt", 6))).toEqual(["B"]);
    expect(await names(admin, rule("custom.level", "between", [1, 10]))).toEqual(["A"]);
    expect(await names(admin, rule("custom.level", "is_empty"))).toEqual(["C"]);
    expect(await names(admin, rule("custom.level", "not_equals", 5))).toEqual(["B", "C"]);
    expect(await names(admin, rule("custom.donated", "in_last_days", 7))).toEqual(["A"]);
    expect(await names(admin, rule("custom.donated", "lte", today))).toEqual(["A", "B"]);
    expect(await names(admin, rule("custom.donated", "between", [daysAgo(50), daysAgo(30)]))).toEqual(["B"]);
    expect(await names(admin, rule("custom.volunteer", "is_true"))).toEqual(["A"]);
    expect(await names(admin, rule("custom.volunteer", "is_false"))).toEqual(["B"]);
    expect(await names(admin, rule("custom.volunteer", "is_empty"))).toEqual(["C"]);
    expect(await names(admin, rule("custom.region", "equals", "south"))).toEqual(["B"]);
    expect(await names(admin, rule("custom.region", "not_in", ["north"]))).toEqual(["B", "C"]);
    expect(await names(admin, rule("custom.topics", "in", ["health"]))).toEqual(["B"]);
    expect(await names(admin, rule("custom.topics", "not_in", ["health"]))).toEqual(["A", "C"]);
    expect(await names(admin, rule("custom.topics", "is_empty"))).toEqual(["C"]);
    expect(await names(admin, rule("custom.nickname", "contains", "ee"))).toEqual(["C"]);
  });

  it("evaluates calendar days of timestamps in the organization's time zone", async () => {
    await getDb().insert(settings).values({ key: "defaultTimeZone", value: "Pacific/Auckland" });
    const [late] = await addContacts([{ firstName: "Late" }]);
    // 11:30 UTC on 10 March is 00:30 on 11 March in Auckland.
    await getDb()
      .update(contacts)
      .set({ createdAt: new Date("2026-03-10T11:30:00Z") })
      .where(eq(contacts.id, late!));
    const admin = await createUser({ role: "admin" });
    expect(await names(admin, rule("createdAt", "equals", "2026-03-11"))).toEqual(["Late"]);
    expect(await names(admin, rule("createdAt", "equals", "2026-03-10"))).toEqual([]);
    expect(await names(admin, rule("createdAt", "lt", "2026-03-11"))).toEqual([]);
    expect(await names(admin, rule("createdAt", "lte", "2026-03-11"))).toEqual(["Late"]);
    expect(await names(admin, rule("createdAt", "gt", "2026-03-10T11:00:00Z"))).toEqual(["Late"]);
    expect(await names(admin, rule("createdAt", "between", ["2026-03-01", "2026-03-11"]))).toEqual(["Late"]);
  });

  it("filters tags, additional emails, owner, team, organization and attribution", async () => {
    const team = await createTeam("Fundraising");
    const owner = await createUser({ name: "Olga Owner" });
    const admin = await createUser({ role: "admin" });
    const [orgA, orgB] = await getDb()
      .insert(organizations)
      .values([{ name: "Green Foundation" }, { name: "Blue Trust" }])
      .returning({ id: organizations.id });
    const [first, second] = await addContacts([
      {
        firstName: "A",
        tags: ["Donor", "VIP"],
        ownerId: owner.id,
        createdByKind: "user",
        createdById: owner.id,
        createdByLabel: "Olga Owner",
      },
      {
        firstName: "B",
        tags: ["Volunteer"],
        teamId: team.id,
        additionalEmails: ["b.alt@example.org"],
        createdByKind: "import",
      },
      { firstName: "C" },
    ]);
    await getDb()
      .insert(contactOrganizations)
      .values([
        { contactId: first!, organizationId: orgA!.id, isPrimary: true },
        { contactId: second!, organizationId: orgA!.id },
        { contactId: second!, organizationId: orgB!.id, isPrimary: true },
      ]);
    expect(await names(admin, rule("tags", "in", ["donor", "volunteer"]))).toEqual(["A", "B"]);
    expect(await names(admin, rule("tags", "not_in", ["vip"]))).toEqual(["B", "C"]);
    expect(await names(admin, rule("tags", "is_empty"))).toEqual(["C"]);
    expect(await names(admin, rule("additionalEmails", "contains", "alt"))).toEqual(["B"]);
    expect(await names(admin, rule("additionalEmails", "is_empty"))).toEqual(["A", "C"]);
    expect(await names(admin, rule("ownerId", "in", [owner.id]))).toEqual(["A"]);
    expect(await names(admin, rule("ownerId", "is_empty"))).toEqual(["B", "C"]);
    expect(await names(admin, rule("teamId", "equals", team.id))).toEqual(["B"]);
    expect(await names(admin, rule("teamId", "not_equals", team.id))).toEqual(["A", "C"]);
    expect(await names(admin, rule("organizationId", "in", [orgA!.id]))).toEqual(["A", "B"]);
    expect(await names(admin, rule("organizationId", "contains", "blue"))).toEqual(["B"]);
    expect(await names(admin, rule("organizationId", "is_empty"))).toEqual(["C"]);
    expect(await names(admin, rule("createdBy", "equals", { kind: "user", id: owner.id }))).toEqual(["A"]);
    expect(await names(admin, rule("createdBy", "equals", { kind: "import" }))).toEqual(["B"]);
    expect(await names(admin, rule("createdBy", "not_in", ["import", owner.id]))).toEqual(["C"]);

    // Values: refs carry labels; the organization column shows the primary link.
    const list = await listRecords(contextFor(admin), "contact", {
      columns: "ownerId,teamId,organizationId,createdBy,tags",
      sort: "firstName",
    });
    expect(list.items[0]!.values).toMatchObject({
      name: "A",
      ownerId: { id: owner.id, label: "Olga Owner" },
      organizationId: { id: orgA!.id, label: "Green Foundation" },
      createdBy: { kind: "user", id: owner.id, label: "Olga Owner" },
      tags: ["Donor", "VIP"],
    });
    expect(list.items[1]!.values).toMatchObject({
      teamId: { id: team.id, label: "Fundraising" },
      organizationId: { label: "Blue Trust" },
    });
    expect(Object.keys(list.items[0]!.values).sort()).toEqual(
      ["createdBy", "name", "organizationId", "ownerId", "tags", "teamId"].sort(),
    );
  });

  it("hides organizations the principal can't read from values and relation filters", async () => {
    const member = await createUser();
    const [org] = await getDb()
      .insert(organizations)
      .values([{ name: "Secret Org" }])
      .returning({ id: organizations.id });
    const [contact] = await addContacts([{ firstName: "Visible", ownerId: member.id }]);
    await getDb()
      .insert(contactOrganizations)
      .values({ contactId: contact!, organizationId: org!.id, isPrimary: true });
    expect(await names(member, rule("organizationId", "contains", "secret"))).toEqual([]);
    expect(await names(member, rule("organizationId", "is_empty"))).toEqual(["Visible"]);
    const list = await listRecords(contextFor(member), "contact", { columns: "organizationId" });
    expect(list.items[0]!.values.organizationId).toBeNull();
  });

  it("combines groups with and/or", async () => {
    await addContacts([
      { firstName: "A", addressCity: "Lisbon", jobTitle: "Lead" },
      { firstName: "B", addressCity: "Hamburg", jobTitle: "Lead" },
      { firstName: "C", addressCity: "Hamburg" },
    ]);
    const admin = await createUser({ role: "admin" });
    const state: FilterState = {
      connector: "or",
      groups: [
        { connector: "and", rules: [{ field: "addressCity", operator: "equals", value: "lisbon" }] },
        {
          connector: "and",
          rules: [
            { field: "addressCity", operator: "equals", value: "hamburg" },
            { field: "jobTitle", operator: "is_empty" },
          ],
        },
      ],
    };
    expect(await names(admin, state)).toEqual(["A", "C"]);
    const condition = await filterCondition(systemContext(), "contact", state);
    expect(condition).toBeDefined();
  });

  it("sorts with nulls last and an id tie-break, and pages with a total", async () => {
    await addField({ key: "score", type: "number" });
    await addContacts([
      { firstName: "A", customFields: { score: 3 } },
      { firstName: "B" },
      { firstName: "C", customFields: { score: 10 } },
      { firstName: "D", customFields: { score: 3 } },
    ]);
    const admin = await createUser({ role: "admin" });
    const asc = await listRecords(contextFor(admin), "contact", { sort: "custom.score", direction: "asc" });
    expect(asc.items.map((item) => item.values.name)).toEqual(expect.arrayContaining(["A", "D", "C", "B"]));
    expect(asc.items.map((item) => item.values.name).slice(2)).toEqual(["C", "B"]);
    const desc = await listRecords(contextFor(admin), "contact", { sort: "custom.score", direction: "desc" });
    expect(desc.items.map((item) => item.values.name)[0]).toBe("C");
    expect(desc.items.map((item) => item.values.name)[3]).toBe("B");
    const page = await listRecords(contextFor(admin), "contact", { page: 2, pageSize: 3 });
    expect(page).toMatchObject({ total: 4, page: 2, pageSize: 3 });
    expect(page.items).toHaveLength(1);
    expect(page.items[0]!.values.name).toBe("D");
    const searched = await listRecords(contextFor(admin), "contact", { q: "c" });
    expect(searched.items.map((item) => item.values.name)).toEqual(["C"]);
  });

  it("answers invalid filters and sorts with a readable 422", async () => {
    const admin = await createUser({ role: "admin" });
    const { token } = await createApiKey({ role: "admin" });
    const get = (query: string) => request("GET", `/api/v1/contacts?${query}`, { token });
    const filter = (state: FilterState) => `filter=${encodeURIComponent(JSON.stringify(state))}`;
    const cases: [string, string][] = [
      [filter(rule("nope", "equals", "x")), "Unknown filter field: nope"],
      [filter(rule("email", "gt", "x")), `Email can't be filtered with "gt"`],
      [filter(rule("birthday", "equals", "2026-02-30")), "Birthday needs a date (YYYY-MM-DD)"],
      [filter(rule("ownerId", "in", ["not-an-id"])), `Owner needs ids, not "not-an-id"`],
      [filter(rule("createdAt", "in_last_days", -1)), "Created needs a whole number of days from 0 to 3650"],
      ["filter=%7Bbroken", "The filter parameter is not valid JSON"],
      ["sort=tags", "Tags can't be sorted"],
    ];
    for (const [query, message] of cases) {
      const response = await get(query);
      expect(response.status, query).toBe(422);
      expect(response.body.error.message).toBe(message);
    }
    expect(admin).toBeDefined();
  });
});
