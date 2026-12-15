import { beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { getDb } from "../../db/client";
import {
  auditLog,
  contacts,
  deals,
  forms,
  pipelineStages,
  pipelines,
  savedViews,
  segments,
} from "../../db/schema";
import { createApiKey, createTeam, createUser, request, resetDatabase, signIn } from "../../test/helpers";

const PASSWORD = "long-enough-password";

async function session(options: Parameters<typeof createUser>[0] = {}) {
  const user = await createUser({ ...options, password: PASSWORD });
  return { user, cookie: await signIn(user.email, PASSWORD) };
}

const opt = (value: string, archived = false) => ({
  value,
  label: value.toUpperCase(),
  color: "gray",
  archived,
});

describe("custom fields", () => {
  beforeEach(resetDatabase);

  it("creates fields with permanent, unique keys and only lets administrators manage them", async () => {
    const admin = await session({ role: "admin" });
    const member = await session();
    const post = (cookie: string, body: unknown) =>
      request("POST", "/api/v1/metadata/contact/custom-fields", { cookie, body });
    expect((await post(member.cookie, { key: "region", label: "Region", type: "text" })).status).toBe(403);
    const created = await post(admin.cookie, {
      key: "region",
      label: "Region",
      type: "select",
      options: [opt("north")],
    });
    expect(created.status).toBe(200);
    expect(created.body).toMatchObject({
      key: "region",
      type: "select",
      isArchived: false,
      displayOrder: 0,
      writable: true,
    });
    const again = await post(admin.cookie, { key: "region", label: "Other", type: "text" });
    expect(again.status).toBe(409);
    expect(again.body.error.fields.key).toBeDefined();
    expect((await post(admin.cookie, { key: "Bad Key", label: "X", type: "text" })).status).toBe(422);
    expect((await post(admin.cookie, { key: "empty", label: "X", type: "select", options: [] })).status).toBe(
      422,
    );
    const searchableNumber = await post(admin.cookie, {
      key: "n",
      label: "N",
      type: "number",
      isSearchable: true,
    });
    expect(searchableNumber.body.error.fields.isSearchable).toBeDefined();
    const nested = await post(admin.cookie, {
      key: "p",
      label: "P",
      type: "text",
      validation: { pattern: "(a+)+$" },
    });
    expect(nested.body.error.fields["validation.pattern"]).toBeDefined();
    expect(
      (
        await request("POST", "/api/v1/metadata/meeting/custom-fields", {
          cookie: admin.cookie,
          body: { key: "x", label: "X", type: "text" },
        })
      ).status,
    ).toBe(422);

    const rename = await request("PATCH", `/api/v1/metadata/custom-fields/${created.body.id}`, {
      cookie: admin.cookie,
      body: { key: "area" },
    });
    expect(rename.status).toBe(422);
    const archived = await request("POST", `/api/v1/metadata/custom-fields/${created.body.id}/archive`, {
      cookie: admin.cookie,
    });
    expect(archived.body.isArchived).toBe(true);
    const list = await request("GET", "/api/v1/metadata/contact/custom-fields", { cookie: admin.cookie });
    expect(list.body.map((field: { key: string }) => field.key)).toEqual(["region"]);
    const catalog = await request("GET", "/api/v1/metadata/contact/fields", { cookie: member.cookie });
    expect(catalog.body.fields.some((field: { key: string }) => field.key === "custom.region")).toBe(false);
    await request("POST", `/api/v1/metadata/custom-fields/${created.body.id}/unarchive`, {
      cookie: admin.cookie,
    });
    const after = await request("GET", "/api/v1/metadata/contact/fields", { cookie: member.cookie });
    expect(after.body.fields.find((field: { key: string }) => field.key === "custom.region")).toMatchObject({
      kind: "select",
      source: "custom",
      writable: true,
    });
    const audits = await getDb().select().from(auditLog).where(eq(auditLog.entityType, "custom_field"));
    expect(audits.map((entry) => entry.action).sort()).toEqual(["archive", "create", "unarchive"]);
  });

  it("keeps option values that records hold and at least one active option on required fields", async () => {
    const { cookie } = await session({ role: "admin" });
    const field = (
      await request("POST", "/api/v1/metadata/contact/custom-fields", {
        cookie,
        body: {
          key: "tier",
          label: "Tier",
          type: "select",
          isRequired: true,
          options: [opt("gold"), opt("silver")],
        },
      })
    ).body;
    const [deleted] = await getDb()
      .insert(contacts)
      .values({ firstName: "Old", customFields: { tier: "silver" }, deletedAt: new Date() })
      .returning();
    const patch = (body: unknown) =>
      request("PATCH", `/api/v1/metadata/custom-fields/${field.id}`, { cookie, body });
    const removeHeld = await patch({ options: [opt("gold")] });
    expect(removeHeld.status).toBe(422);
    expect(removeHeld.body.error.fields.options[0]).toContain(`"SILVER" is used by 1 record`);
    expect((await patch({ options: [opt("gold", true), opt("silver", true)] })).status).toBe(422);
    const archiveOne = await patch({
      options: [opt("gold"), { ...opt("silver", true), label: "Silver (old)" }],
    });
    expect(archiveOne.status).toBe(200);
    await getDb().delete(contacts).where(eq(contacts.id, deleted!.id));
    expect((await patch({ options: [opt("gold")] })).status).toBe(200);
  });

  it("changes types only without values, between text-compatible types, and when filters still run", async () => {
    const { user, cookie } = await session({ role: "admin" });
    const create = async (body: Record<string, unknown>) =>
      (await request("POST", "/api/v1/metadata/contact/custom-fields", { cookie, body })).body;
    const patch = (id: string, body: unknown) =>
      request("PATCH", `/api/v1/metadata/custom-fields/${id}`, { cookie, body });

    const empty = await create({ key: "empty", label: "Empty", type: "text" });
    expect((await patch(empty.id, { type: "number" })).status).toBe(200);

    const email = await create({ key: "work_email", label: "Work email", type: "email" });
    await getDb()
      .insert(contacts)
      .values({ firstName: "A", customFields: { work_email: "a@example.org" } });
    expect((await patch(email.id, { type: "number" })).status).toBe(422);
    expect((await patch(email.id, { type: "text" })).status).toBe(200);

    const notes = await create({ key: "bio", label: "Bio", type: "textarea" });
    await getDb()
      .insert(contacts)
      .values({ firstName: "B", customFields: { bio: "x".repeat(600) } });
    const tooLong = await patch(notes.id, { type: "text" });
    expect(tooLong.status).toBe(422);
    expect(tooLong.body.error.fields.type[0]).toContain("longer than 500 characters");

    const nick = await create({ key: "nick", label: "Nick", type: "text" });
    await getDb()
      .insert(savedViews)
      .values({
        entityType: "contact",
        name: "Nick view",
        ownerId: user.id,
        filters: {
          connector: "and",
          groups: [{ connector: "and", rules: [{ field: "custom.nick", operator: "contains", value: "a" }] }],
        },
      });
    const blocked = await patch(nick.id, { type: "date" });
    expect(blocked.status).toBe(422);
    expect(blocked.body.error.fields.type[0]).toContain(`Saved view "Nick view"`);
    expect((await patch(nick.id, { type: "textarea" })).status).toBe(200);
  });

  it("reports usage and refreshes search text when searchability changes", async () => {
    const { user, cookie } = await session({ role: "admin" });
    const field = (
      await request("POST", "/api/v1/metadata/contact/custom-fields", {
        cookie,
        body: { key: "alias", label: "Alias", type: "text" },
      })
    ).body;
    const [contact] = await getDb()
      .insert(contacts)
      .values({ firstName: "Pat", ownerId: user.id, customFields: { alias: "Zebra" } })
      .returning();
    const filter = {
      connector: "and",
      groups: [{ connector: "and", rules: [{ field: "custom.alias", operator: "is_empty" }] }],
    };
    await getDb()
      .insert(savedViews)
      .values([
        {
          entityType: "contact",
          name: "Columns",
          ownerId: user.id,
          filters: { connector: "and", groups: [] },
          columns: [{ key: "custom.alias" }],
        },
        {
          entityType: "contact",
          name: "Unrelated",
          ownerId: user.id,
          filters: { connector: "and", groups: [] },
        },
      ]);
    await getDb()
      .insert(segments)
      .values({ name: "Dyn", type: "dynamic", filters: filter as never });
    await getDb()
      .insert(forms)
      .values({ title: "F", slug: "f", contactMapping: { q1: "custom.alias" } });
    const usage = await request("GET", `/api/v1/metadata/custom-fields/${field.id}/usage`, { cookie });
    expect(usage.body).toEqual({ recordCount: 1, savedViews: 1, segments: 1, forms: 1 });

    const search = async () =>
      (await request("GET", "/api/v1/search?q=zebra&types=contact", { cookie })).body.results.length;
    expect(await search()).toBe(0);
    await request("PATCH", `/api/v1/metadata/custom-fields/${field.id}`, {
      cookie,
      body: { isSearchable: true },
    });
    expect(await search()).toBe(1);
    await request("POST", `/api/v1/metadata/custom-fields/${field.id}/archive`, { cookie });
    expect(await search()).toBe(0);
    expect(contact).toBeDefined();
  });
});

describe("groups and field permissions", () => {
  beforeEach(resetDatabase);

  it("manages property groups", async () => {
    const { cookie } = await session({ role: "admin" });
    const post = (name: string) =>
      request("POST", "/api/v1/metadata/contact/groups", { cookie, body: { name } });
    const a = (await post("Basics")).body;
    const b = (await post("Giving")).body;
    expect([a.displayOrder, b.displayOrder]).toEqual([0, 1]);
    expect((await post("basics")).status).toBe(409);
    const ordered = await request("PUT", "/api/v1/metadata/contact/groups/order", {
      cookie,
      body: { ids: [b.id, a.id] },
    });
    expect(ordered.body.map((group: { name: string }) => group.name)).toEqual(["Giving", "Basics"]);
    const field = await request("POST", "/api/v1/metadata/contact/custom-fields", {
      cookie,
      body: { key: "amount", label: "Amount", type: "currency", groupId: b.id },
    });
    expect(field.body.groupId).toBe(b.id);
    const renamed = await request("PATCH", `/api/v1/metadata/groups/${b.id}`, {
      cookie,
      body: { name: "Donations" },
    });
    expect(renamed.body.name).toBe("Donations");
    expect((await request("DELETE", `/api/v1/metadata/groups/${b.id}`, { cookie })).status).toBe(200);
    const fields = await request("GET", "/api/v1/metadata/contact/custom-fields", { cookie });
    expect(fields.body[0].groupId).toBeNull();
    const catalog = await request("GET", "/api/v1/metadata/contact/fields", { cookie });
    expect(catalog.body.groups.map((group: { name: string }) => group.name)).toEqual(["Basics"]);
    expect(catalog.body.fields.find((entry: { key: string }) => entry.key === "custom.amount").currency).toBe(
      "EUR",
    );
  });

  it("restricts fields to roles and teams, with a security audit", async () => {
    const team = await createTeam("Finance");
    const admin = await session({ role: "admin" });
    const inTeam = await session({ teams: [{ id: team.id }] });
    const other = await session();
    const put = (fieldKey: string, principals: unknown[]) =>
      request("PUT", `/api/v1/metadata/contact/field-permissions/${fieldKey}`, {
        cookie: admin.cookie,
        body: { principals },
      });
    const set = await put("email", [
      { type: "team", id: team.id },
      { type: "role", id: "manager" },
    ]);
    expect(set.status).toBe(200);
    expect(set.body).toEqual({
      fieldKey: "email",
      principals: [
        { type: "role", id: "manager", label: "Manager" },
        { type: "team", id: team.id, label: "Finance" },
      ],
    });
    expect((await put("createdAt", [{ type: "role", id: "member" }])).status).toBe(404);
    expect((await put("custom.nope", [{ type: "role", id: "member" }])).status).toBe(404);
    expect((await put("email", [{ type: "role", id: "boss" }])).status).toBe(422);
    const list = await request("GET", "/api/v1/metadata/contact/field-permissions", { cookie: admin.cookie });
    expect(list.body).toHaveLength(1);
    expect(
      (await request("GET", "/api/v1/metadata/contact/field-permissions", { cookie: other.cookie })).status,
    ).toBe(403);

    const writable = async (cookie: string) =>
      (await request("GET", "/api/v1/metadata/contact/fields", { cookie })).body.fields.find(
        (field: { key: string }) => field.key === "email",
      ).writable;
    expect(await writable(inTeam.cookie)).toBe(true);
    expect(await writable(other.cookie)).toBe(false);

    expect((await put("email", [])).body.principals).toEqual([]);
    expect(await writable(other.cookie)).toBe(true);
    const audits = await getDb()
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.action, "field_permissions.updated"), eq(auditLog.category, "security")));
    expect(audits).toHaveLength(2);
  });
});

describe("tags", () => {
  beforeEach(resetDatabase);

  it("lists tags with usage and renames or deletes them on every record", async () => {
    const admin = await session({ role: "admin" });
    const member = await session();
    await request("POST", "/api/v1/contacts", {
      cookie: member.cookie,
      body: { firstName: "A", tags: ["Climate", "Health"] },
    });
    await request("POST", "/api/v1/contacts", {
      cookie: member.cookie,
      body: { firstName: "B", tags: ["climate"] },
    });
    const [pipeline] = await getDb().insert(pipelines).values({ name: "P" }).returning();
    const [stage] = await getDb()
      .insert(pipelineStages)
      .values({ pipelineId: pipeline!.id, name: "S" })
      .returning();
    await getDb()
      .insert(deals)
      .values({
        title: "D",
        currency: "EUR",
        pipelineId: pipeline!.id,
        stageId: stage!.id,
        tags: ["Climate"],
      });

    const list = await request("GET", "/api/v1/tags", { cookie: member.cookie });
    expect(list.body.map((tag: { name: string; usageCount: number }) => [tag.name, tag.usageCount])).toEqual([
      ["Climate", 3],
      ["Health", 1],
    ]);
    const filtered = await request("GET", "/api/v1/tags?q=heal", {
      token: (await createApiKey({ scopes: ["contacts:read"] })).token,
    });
    expect(filtered.body.map((tag: { name: string }) => tag.name)).toEqual(["Health"]);

    const climate = list.body[0];
    const health = list.body[1];
    expect(
      (await request("PATCH", `/api/v1/tags/${climate.id}`, { cookie: member.cookie, body: { name: "X" } }))
        .status,
    ).toBe(403);
    expect(
      (
        await request("PATCH", `/api/v1/tags/${climate.id}`, {
          cookie: admin.cookie,
          body: { name: "health" },
        })
      ).status,
    ).toBe(409);
    const renamed = await request("PATCH", `/api/v1/tags/${climate.id}`, {
      cookie: admin.cookie,
      body: { name: "Climate action", color: "green" },
    });
    expect(renamed.body).toMatchObject({ name: "Climate action", color: "green", usageCount: 3 });
    const rows = await getDb().select({ tags: contacts.tags }).from(contacts).orderBy(contacts.firstName);
    expect(rows.map((row) => row.tags)).toEqual([["Climate action", "Health"], ["Climate action"]]);
    expect((await getDb().select({ tags: deals.tags }).from(deals))[0]!.tags).toEqual(["Climate action"]);

    expect((await request("DELETE", `/api/v1/tags/${health.id}`, { cookie: admin.cookie })).status).toBe(200);
    const afterDelete = await getDb()
      .select({ tags: contacts.tags })
      .from(contacts)
      .orderBy(contacts.firstName);
    expect(afterDelete.map((row) => row.tags)).toEqual([["Climate action"], ["Climate action"]]);
    const created = await request("POST", "/api/v1/tags", { cookie: admin.cookie, body: { name: "Events" } });
    expect(created.body).toMatchObject({ name: "Events", color: "gray", usageCount: 0 });
    expect(
      (await request("POST", "/api/v1/tags", { cookie: admin.cookie, body: { name: "events" } })).status,
    ).toBe(409);
  });

  it("lists tags to API keys only with a scope that reads records or metadata", async () => {
    const formsOnly = await createApiKey({ scopes: ["forms:read"] });
    expect((await request("GET", "/api/v1/tags", { token: formsOnly.token })).status).toBe(403);
    const reader = await createApiKey({ scopes: ["contacts:read"] });
    expect((await request("GET", "/api/v1/tags", { token: reader.token })).status).toBe(200);
  });
});
