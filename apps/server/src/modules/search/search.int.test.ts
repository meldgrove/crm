import { beforeEach, describe, expect, it } from "vitest";
import { getDb } from "../../db/client";
import {
  contacts,
  customFieldDefinitions,
  deals,
  organizations,
  pipelineStages,
  pipelines,
  segments,
} from "../../db/schema";
import { refreshSearchText } from "../../core/search-text";
import { createApiKey, createUser, request, resetDatabase } from "../../test/helpers";

async function seedContacts(rows: (typeof contacts.$inferInsert)[]) {
  const created = await getDb().insert(contacts).values(rows).returning({ id: contacts.id });
  await refreshSearchText(
    getDb(),
    "contact",
    created.map((row) => row.id),
  );
  return created.map((row) => row.id);
}

describe("global search", () => {
  beforeEach(resetDatabase);

  it("ranks exact names, emails, prefixes, all words and other fields", async () => {
    const { token } = await createApiKey({ role: "admin" });
    await seedContacts([
      { firstName: "Anna", lastName: "Berg", jobTitle: "Annapolis office" },
      { firstName: "Annabel", lastName: "Stone" },
      { firstName: "Hanna", lastName: "Annas" },
      { firstName: "Anna", lastName: "Müller" },
      { firstName: "Paul", lastName: "Kern", email: "anna@example.org" },
    ]);
    const search = async (q: string) =>
      (
        await request("GET", `/api/v1/search?q=${encodeURIComponent(q)}&types=contact`, { token })
      ).body.results.map((result: { title: string }) => result.title);
    // Exact name first, then the prefix match, then the rest.
    expect((await search("anna müller"))[0]).toBe("Anna Müller");
    expect(await search("Mueller Anna")).toEqual(["Anna Müller"]);
    expect((await search("anna@example.org"))[0]).toBe("Paul Kern");
    // Name prefixes (either order) come first, similarity breaks ties; other fields last.
    const anna = await search("anna");
    expect(anna.slice(0, 4).sort()).toEqual(["Anna Berg", "Anna Müller", "Annabel Stone", "Hanna Annas"]);
    expect(anna[0]).toBe("Anna Berg");
    expect(anna.indexOf("Anna Müller")).toBeLessThan(anna.indexOf("Annabel Stone"));
    expect(anna.at(-1)).toBe("Paul Kern");
    // All words in the name rank above matches in other fields.
    expect(await search("berg anna")).toEqual(["Anna Berg"]);
    expect(await search("annapolis")).toEqual(["Anna Berg"]);
  });

  it("searches every readable type, honours access and scopes, and searchable custom fields", async () => {
    const member = await createUser();
    await getDb()
      .insert(customFieldDefinitions)
      .values({ entityType: "contact", key: "alias", label: "Alias", type: "text", isSearchable: true });
    await seedContacts([
      { firstName: "Green", lastName: "Owned", ownerId: member.id, customFields: { alias: "Leafy" } },
      { firstName: "Green", lastName: "Hidden" },
    ]);
    const [org] = await getDb()
      .insert(organizations)
      .values({ name: "Green Foundation", ownerId: member.id })
      .returning();
    await refreshSearchText(getDb(), "organization", [org!.id]);
    const [pipeline] = await getDb().insert(pipelines).values({ name: "P" }).returning();
    const [stage] = await getDb()
      .insert(pipelineStages)
      .values({ pipelineId: pipeline!.id, name: "S" })
      .returning();
    const [deal] = await getDb()
      .insert(deals)
      .values({
        title: "Green grant",
        currency: "EUR",
        amount: "5000",
        pipelineId: pipeline!.id,
        stageId: stage!.id,
        ownerId: member.id,
      })
      .returning();
    await refreshSearchText(getDb(), "deal", [deal!.id]);
    await getDb().insert(segments).values({ name: "Green supporters", type: "static", ownerId: member.id });

    const { token } = await createApiKey({ role: "member" });
    const asKey = await request("GET", "/api/v1/search?q=green", { token });
    expect(asKey.body.results).toEqual([]);

    const memberKey = await createApiKey({ role: "admin", scopes: ["contacts:read", "deals:read"] });
    const scoped = await request("GET", "/api/v1/search?q=green", { token: memberKey.token });
    expect(new Set(scoped.body.results.map((result: { type: string }) => result.type))).toEqual(
      new Set(["contact", "deal"]),
    );
    expect(scoped.body.results.find((result: { type: string }) => result.type === "deal")).toMatchObject({
      title: "Green grant",
      subtitle: "5000.00 EUR",
    });

    const admin = await createApiKey({ role: "admin" });
    const all = await request("GET", "/api/v1/search?q=green&limit=1", { token: admin.token });
    expect(all.body.results.map((result: { type: string }) => result.type).sort()).toEqual(
      ["contact", "deal", "organization", "segment"].sort(),
    );
    const alias = await request("GET", "/api/v1/search?q=leafy", { token: admin.token });
    expect(alias.body.results.map((result: { title: string }) => result.title)).toEqual(["Green Owned"]);
    expect((await request("GET", "/api/v1/search?q=x&types=nope", { token: admin.token })).status).toBe(422);
  });
});
