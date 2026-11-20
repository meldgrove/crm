import { beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { getDb } from "../../db/client";
import { auditLog, deals, pipelineStages } from "../../db/schema";
import { createApiKey, createUser, request, resetDatabase } from "../../test/helpers";
import { pipelineFixture, session } from "./test-support";

const stages = [
  { name: "Research", probability: 10, color: "blue" },
  { name: "Proposal", probability: 50 },
  { name: "Won", kind: "won", probability: 100, color: "green" },
];

describe("pipelines API", () => {
  beforeEach(resetDatabase);

  it("lets administrators create, change and reorder pipelines and stages", async () => {
    const { cookie } = await session({ role: "admin", name: "Ada Admin" });
    const noOpen = await request("POST", "/api/v1/pipelines", {
      cookie,
      body: { name: "Grants", stages: [{ name: "Won", kind: "won" }] },
    });
    expect(noOpen.status).toBe(422);
    expect(noOpen.body.error.message).toBe("A pipeline needs at least one open stage");

    const created = await request("POST", "/api/v1/pipelines", {
      cookie,
      body: { name: " Major gifts ", description: "Gifts above 10,000", stages },
    });
    expect(created.status).toBe(200);
    expect(created.body).toMatchObject({
      name: "Major gifts",
      description: "Gifts above 10,000",
      isActive: true,
      displayOrder: 0,
      dealCount: 0,
    });
    expect(
      created.body.stages.map((stage: { name: string; kind: string; color: string; probability: number }) => [
        stage.name,
        stage.kind,
        stage.color,
        stage.probability,
      ]),
    ).toEqual([
      ["Research", "open", "blue", 10],
      ["Proposal", "open", "gray", 50],
      ["Won", "won", "green", 100],
    ]);
    const id = created.body.id as string;
    const second = await request("POST", "/api/v1/pipelines", {
      cookie,
      body: { name: "Grants", stages: [{ name: "Idea" }] },
    });
    expect(second.body.displayOrder).toBe(1);

    const changed = await request("PATCH", `/api/v1/pipelines/${id}`, {
      cookie,
      body: { name: "Major donors", isActive: false, description: "" },
    });
    expect(changed.body).toMatchObject({ name: "Major donors", isActive: false, description: null });

    const added = await request("POST", `/api/v1/pipelines/${id}/stages`, {
      cookie,
      body: { name: "Lost", kind: "lost", probability: 0, color: "red" },
    });
    expect(added.body.stages.map((stage: { name: string }) => stage.name)).toEqual([
      "Research",
      "Proposal",
      "Won",
      "Lost",
    ]);
    const ids = (added.body.stages as { id: string }[]).map((stage) => stage.id);

    const stage = await request("PATCH", `/api/v1/stages/${ids[1]}`, {
      cookie,
      body: { name: "Proposal sent", probability: 60, color: "purple" },
    });
    expect(stage.body.stages[1]).toMatchObject({ name: "Proposal sent", probability: 60, color: "purple" });

    const incomplete = await request("PUT", `/api/v1/pipelines/${id}/stages/order`, {
      cookie,
      body: { ids: ids.slice(1) },
    });
    expect(incomplete.status).toBe(422);
    const reordered = await request("PUT", `/api/v1/pipelines/${id}/stages/order`, {
      cookie,
      body: { ids: [ids[1], ids[0], ids[2], ids[3]] },
    });
    expect(reordered.body.stages.map((entry: { name: string }) => entry.name)).toEqual([
      "Proposal sent",
      "Research",
      "Won",
      "Lost",
    ]);

    const order = await request("PUT", "/api/v1/pipelines/order", {
      cookie,
      body: { ids: [second.body.id, id] },
    });
    expect(order.body.items.map((pipeline: { name: string }) => pipeline.name)).toEqual([
      "Grants",
      "Major donors",
    ]);

    const audits = await getDb().select().from(auditLog).where(eq(auditLog.entityType, "pipeline"));
    expect(audits.map((entry) => entry.action)).toEqual(expect.arrayContaining(["create", "update"]));
    const stageAudit = await getDb()
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.entityType, "pipeline_stage"), eq(auditLog.entityId, ids[1]!)));
    expect(stageAudit[0]!.changes).toMatchObject({
      name: ["Proposal", "Proposal sent"],
      probability: [50, 60],
    });
  });

  it("lets everyone read pipelines but only administrators change them", async () => {
    const pipeline = await pipelineFixture();
    const member = await session();
    const list = await request("GET", "/api/v1/pipelines", { cookie: member.cookie });
    expect(list.status).toBe(200);
    expect(list.body.items).toHaveLength(1);
    expect(list.body.items[0].dealCount).toBeUndefined();
    expect(list.body.items[0].stages[0].dealCount).toBeUndefined();

    const key = await createApiKey({ role: "admin", scopes: ["contacts:read"] });
    expect((await request("GET", "/api/v1/pipelines", { token: key.token })).status).toBe(200);
    expect((await request("GET", "/api/v1/pipelines")).status).toBe(401);

    const attempts = [
      request("POST", "/api/v1/pipelines", { cookie: member.cookie, body: { name: "X", stages } }),
      request("PATCH", `/api/v1/pipelines/${pipeline.id}`, { cookie: member.cookie, body: { name: "X" } }),
      request("DELETE", `/api/v1/pipelines/${pipeline.id}`, { cookie: member.cookie }),
      request("POST", `/api/v1/pipelines/${pipeline.id}/stages`, {
        cookie: member.cookie,
        body: { name: "X" },
      }),
      request("PATCH", `/api/v1/stages/${pipeline.stage("Research")}`, {
        cookie: member.cookie,
        body: { name: "X" },
      }),
      request("DELETE", `/api/v1/stages/${pipeline.stage("Research")}`, { cookie: member.cookie }),
      request("POST", "/api/v1/pipelines", { token: key.token, body: { name: "X", stages } }),
    ];
    for (const response of await Promise.all(attempts)) expect(response.status).toBe(403);
  });

  it("keeps an open stage and refuses to delete stages and pipelines with deals", async () => {
    const admin = await session({ role: "admin" });
    const pipeline = await pipelineFixture("Major gifts", undefined, admin.user);
    const cookie = admin.cookie;

    const onlyOpen = await pipelineFixture("Small", [{ name: "Only" }, { name: "Done", kind: "won" }]);
    const lastOpenKind = await request("PATCH", `/api/v1/stages/${onlyOpen.stage("Only")}`, {
      cookie,
      body: { kind: "won" },
    });
    expect(lastOpenKind.status).toBe(422);
    const lastOpenDelete = await request("DELETE", `/api/v1/stages/${onlyOpen.stage("Only")}`, { cookie });
    expect(lastOpenDelete.status).toBe(422);
    expect((await request("DELETE", `/api/v1/stages/${onlyOpen.stage("Done")}`, { cookie })).status).toBe(
      200,
    );

    const deal = await request("POST", "/api/v1/deals", {
      cookie,
      body: { title: "Library roof", pipelineId: pipeline.id, stageId: pipeline.stage("Research") },
    });
    expect(deal.status).toBe(200);
    const listed = await request("GET", "/api/v1/pipelines", { cookie });
    const major = listed.body.items.find((item: { id: string }) => item.id === pipeline.id);
    expect(major.dealCount).toBe(1);
    expect(major.stages[0].dealCount).toBe(1);

    const busyDelete = await request("DELETE", `/api/v1/stages/${pipeline.stage("Research")}`, { cookie });
    expect(busyDelete.status).toBe(409);
    expect(busyDelete.body.error.message).toBe(
      "This stage has 1 active deal. Move them to another stage first.",
    );
    const busyKind = await request("PATCH", `/api/v1/stages/${pipeline.stage("Research")}`, {
      cookie,
      body: { kind: "lost" },
    });
    expect(busyKind.status).toBe(409);
    const busyPipeline = await request("DELETE", `/api/v1/pipelines/${pipeline.id}`, { cookie });
    expect(busyPipeline.status).toBe(409);
    expect(busyPipeline.body.error.message).toBe(
      "This pipeline has 1 deal. Deactivate it instead of deleting it.",
    );

    // A deleted deal moves to the first open stage, so it can still be restored.
    expect((await request("DELETE", `/api/v1/deals/${deal.body.id}`, { cookie })).status).toBe(200);
    const deleted = await request("DELETE", `/api/v1/stages/${pipeline.stage("Research")}`, { cookie });
    expect(deleted.status).toBe(200);
    expect(deleted.body.stages.map((stage: { name: string }) => stage.name)).toEqual([
      "Proposal",
      "Won",
      "Lost",
    ]);
    const [moved] = await getDb().select().from(deals).where(eq(deals.id, deal.body.id));
    expect(moved!.stageId).toBe(pipeline.stage("Proposal"));
    const restored = await request("POST", `/api/v1/deals/${deal.body.id}/restore`, { cookie });
    expect(restored.body.stage.name).toBe("Proposal");
    const history = await request("GET", `/api/v1/deals/${deal.body.id}/history/stages`, { cookie });
    expect(history.body.items[0].to).toMatchObject({ id: null, name: "Research", kind: null });

    await request("DELETE", `/api/v1/deals/${deal.body.id}`, { cookie });
    const withDeleted = await request("DELETE", `/api/v1/pipelines/${pipeline.id}`, { cookie });
    expect(withDeleted.status).toBe(409);
    expect(withDeleted.body.error.message).toContain("deleted deals");

    const empty = await pipelineFixture("Empty");
    expect((await request("DELETE", `/api/v1/pipelines/${empty.id}`, { cookie })).status).toBe(200);
    const left = await getDb().select().from(pipelineStages).where(eq(pipelineStages.pipelineId, empty.id));
    expect(left).toHaveLength(0);
  });

  it("reopens a deleted won deal when its stage is deleted", async () => {
    const { cookie } = await session({ role: "admin" });
    const pipeline = await pipelineFixture("Major gifts");
    const deal = await request("POST", "/api/v1/deals", {
      cookie,
      body: { title: "Library roof", pipelineId: pipeline.id, stageId: pipeline.stage("Won") },
    });
    expect(deal.body.closedAt).not.toBeNull();
    await request("DELETE", `/api/v1/deals/${deal.body.id}`, { cookie });
    expect((await request("DELETE", `/api/v1/stages/${pipeline.stage("Won")}`, { cookie })).status).toBe(200);

    const restored = await request("POST", `/api/v1/deals/${deal.body.id}/restore`, { cookie });
    expect(restored.body).toMatchObject({ stage: { name: "Research", kind: "open" }, closedAt: null });
    const edited = await request("PATCH", `/api/v1/deals/${deal.body.id}`, {
      cookie,
      body: { version: restored.body.version, title: "Library roof repair" },
    });
    expect(edited.status).toBe(200);
  });

  it("takes no new deals in an inactive pipeline but keeps its deals movable", async () => {
    const admin = await createUser({ role: "admin" });
    const pipeline = await pipelineFixture("Old campaign", undefined, admin);
    const other = await pipelineFixture("Current", undefined, admin);
    const { cookie } = await session();
    const deal = await request("POST", "/api/v1/deals", {
      cookie,
      body: { title: "Bench donation", pipelineId: pipeline.id, stageId: pipeline.stage("Research") },
    });
    const elsewhere = await request("POST", "/api/v1/deals", {
      cookie,
      body: { title: "Garden tools", pipelineId: other.id, stageId: other.stage("Research") },
    });
    const adminSession = await session({ role: "admin" });
    await request("PATCH", `/api/v1/pipelines/${pipeline.id}`, {
      cookie: adminSession.cookie,
      body: { isActive: false },
    });

    const refused = await request("POST", "/api/v1/deals", {
      cookie,
      body: { title: "New", pipelineId: pipeline.id, stageId: pipeline.stage("Research") },
    });
    expect(refused.status).toBe(422);
    expect(refused.body.error.fields.pipelineId).toBeDefined();
    const moveIn = await request("POST", `/api/v1/deals/${elsewhere.body.id}/move`, {
      cookie,
      body: { pipelineId: pipeline.id, stageId: pipeline.stage("Proposal") },
    });
    expect(moveIn.status).toBe(422);
    const within = await request("POST", `/api/v1/deals/${deal.body.id}/move`, {
      cookie,
      body: { stageId: pipeline.stage("Proposal") },
    });
    expect(within.status).toBe(200);
    expect(within.body.stage.name).toBe("Proposal");
  });
});
