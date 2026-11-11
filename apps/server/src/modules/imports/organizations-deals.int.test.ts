import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { ImportRowResult } from "@crm/shared/api/imports";
import { getDb } from "../../db/client";
import { customFieldDefinitions, deals, organizations, pipelineStages, pipelines } from "../../db/schema";
import { createUser, request, resetDatabase, signIn } from "../../test/helpers";

const PASSWORD = "long-enough-password";

async function admin() {
  const user = await createUser({ role: "admin", name: "Avery Admin", password: PASSWORD });
  return { user, cookie: await signIn(user.email, PASSWORD) };
}

type Cells = Record<string, string | null>;
const rows = (...items: Cells[]) => items.map((values, index) => ({ row: index + 1, values }));
const statuses = (results: ImportRowResult[]) => results.map((result) => result.status);

describe("organization import", () => {
  beforeEach(resetDatabase);

  it("finds duplicates by name, links parents by name and creates through the service", async () => {
    const { user, cookie } = await admin();
    await getDb()
      .insert(customFieldDefinitions)
      .values({ entityType: "organization", key: "members", label: "Members", type: "number" });
    const [existing] = await getDb()
      .insert(organizations)
      .values([{ name: "Green  Garden Club" }, { name: "City Network" }])
      .returning();
    const fields = await request("GET", "/api/v1/imports/organization/fields", { cookie });
    const byId = new Map((fields.body.fields as { id: string }[]).map((field) => [field.id, field]));
    expect(byId.get("name")).toMatchObject({ required: true, format: "text" });
    expect(byId.get("parentId")).toMatchObject({ format: "organization_name" });
    expect(byId.get("custom.members")).toMatchObject({ format: "number" });
    expect(fields.body).toMatchObject({ duplicates: "name", requiredGroups: [] });

    const mapping = {
      Name: "name",
      Parent: "parentId",
      Members: "custom.members",
      Tags: "tags",
      Web: "website",
    };
    const body = {
      mapping,
      rows: rows(
        { Name: "green garden club" },
        { Name: "River Trust", Parent: "city network", Members: "12", Tags: '["Partner"]' },
        { Name: "RIVER  trust" },
        { Name: "Lake Trust", Parent: "Unknown Org" },
        { Name: "   " },
        { Name: "Hill Trust", Web: "https://hill.example.org" },
      ),
    };
    const review = await request("POST", "/api/v1/imports/organization/review", { cookie, body });
    expect(review.status).toBe(200);
    expect(statuses(review.body.results)).toEqual([
      "duplicate",
      "valid",
      "duplicate",
      "error",
      "error",
      "valid",
    ]);
    expect(review.body.results[0]).toMatchObject({ rule: "name", existingId: existing!.id });
    expect(review.body.results[2]).toMatchObject({ rule: "name", duplicateOfRow: 2 });
    expect(review.body.results[3].fields).toEqual({ parentId: ["No organization is named Unknown Org"] });
    expect(Object.keys(review.body.results[4].fields)).toEqual(["name"]);

    const commit = await request("POST", "/api/v1/imports/organization/commit", { cookie, body });
    expect(statuses(commit.body.results)).toEqual([
      "duplicate",
      "created",
      "duplicate",
      "error",
      "error",
      "created",
    ]);
    const [river] = await getDb()
      .select()
      .from(organizations)
      .where(eq(organizations.id, commit.body.results[1].id));
    const city = (
      await getDb().select().from(organizations).where(eq(organizations.name, "City Network"))
    )[0];
    expect(river).toMatchObject({
      name: "River Trust",
      parentId: city!.id,
      tags: ["Partner"],
      customFields: { members: 12 },
      ownerId: user.id,
      createdByKind: "import",
      createdById: user.id,
    });
  });
});

describe("deal import", () => {
  beforeEach(resetDatabase);

  async function setup() {
    const db = getDb();
    await db.insert(pipelines).values({ name: "Old", displayOrder: 0, isActive: false });
    const [grants] = await db.insert(pipelines).values({ name: "Grants", displayOrder: 1 }).returning();
    const [sponsors] = await db.insert(pipelines).values({ name: "Sponsors", displayOrder: 2 }).returning();
    const stages = await db
      .insert(pipelineStages)
      .values([
        { pipelineId: grants!.id, name: "Idea", displayOrder: 0 },
        { pipelineId: grants!.id, name: "Applied", displayOrder: 1, probability: 40 },
        { pipelineId: grants!.id, name: "Won", displayOrder: 2, kind: "won" },
        { pipelineId: sponsors!.id, name: "Contacted", displayOrder: 0 },
      ])
      .returning();
    const [organization] = await db.insert(organizations).values({ name: "Green Garden Club" }).returning();
    return { grants: grants!, sponsors: sponsors!, stages, organization: organization! };
  }

  it("places deals by pipeline and stage name and never treats them as duplicates", async () => {
    const { user, cookie } = await admin();
    const { grants, sponsors, stages, organization } = await setup();
    const fields = await request("GET", "/api/v1/imports/deal/fields", { cookie });
    const byId = new Map((fields.body.fields as { id: string }[]).map((field) => [field.id, field]));
    expect(byId.get("title")).toMatchObject({ required: true });
    expect(byId.get("pipelineId")).toMatchObject({ format: "pipeline_name" });
    expect(byId.get("stageId")).toMatchObject({ format: "stage_name" });
    expect(byId.get("amount")).toMatchObject({ format: "number" });
    expect(byId.get("organizationId")).toMatchObject({ format: "organization_name" });
    expect(byId.has("contactIds")).toBe(false);
    expect(byId.has("weightedAmount")).toBe(false);
    expect(fields.body.duplicates).toBeNull();

    const mapping = {
      Title: "title",
      Pipeline: "pipelineId",
      Stage: "stageId",
      Amount: "amount",
      Currency: "currency",
      Close: "expectedCloseDate",
      Org: "organizationId",
      Owner: "ownerId",
    };
    const body = {
      mapping,
      rows: rows(
        { Title: "Default placement", Amount: "1500.50", Currency: "usd" },
        {
          Title: "Named",
          Pipeline: "sponsors",
          Stage: "CONTACTED",
          Org: "green garden club",
          Close: "2026-12-31",
        },
        {
          Title: "Named",
          Pipeline: "sponsors",
          Stage: "CONTACTED",
          Org: "green garden club",
          Close: "2026-12-31",
        },
        { Title: "Wrong stage", Pipeline: "Grants", Stage: "Contacted" },
        { Title: "Unknown pipeline", Pipeline: "Nope" },
        { Title: "Bad amount", Amount: "1.500,00", Owner: user.email.toUpperCase() },
        { Title: "Inactive", Pipeline: "Old" },
      ),
    };
    const review = await request("POST", "/api/v1/imports/deal/review", { cookie, body });
    expect(statuses(review.body.results)).toEqual([
      "valid",
      "valid",
      "valid",
      "error",
      "error",
      "error",
      "error",
    ]);
    expect(review.body.results[3].fields).toEqual({ stageId: ["Grants has no stage named Contacted"] });
    expect(review.body.results[4].fields).toEqual({ pipelineId: ["No pipeline is named Nope"] });
    expect(Object.keys(review.body.results[5].fields)).toEqual(["amount"]);
    // The pipeline "Old" has no stages: no placement.
    expect(review.body.results[6].fields).toHaveProperty("stageId");
    expect(await getDb().select().from(deals)).toHaveLength(0);

    const commit = await request("POST", "/api/v1/imports/deal/commit", { cookie, body });
    expect(statuses(commit.body.results)).toEqual([
      "created",
      "created",
      "created",
      "error",
      "error",
      "error",
      "error",
    ]);
    const created = await getDb().select().from(deals);
    expect(created).toHaveLength(3);
    const first = created.find((deal) => deal.title === "Default placement")!;
    expect(first).toMatchObject({
      pipelineId: grants.id,
      stageId: stages[0]!.id,
      amount: "1500.50",
      currency: "USD",
      ownerId: user.id,
      createdByKind: "import",
    });
    const named = created.filter((deal) => deal.title === "Named");
    expect(named).toHaveLength(2);
    expect(named[0]).toMatchObject({
      pipelineId: sponsors.id,
      stageId: stages[3]!.id,
      organizationId: organization.id,
      expectedCloseDate: "2026-12-31",
    });
  });
});
