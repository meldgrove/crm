import { beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { BOARD_PAGE_SIZE } from "@crm/shared/api/deals";
import { getDb } from "../../db/client";
import { deals, objectGrants } from "../../db/schema";
import { createApiKey, request, resetDatabase } from "../../test/helpers";
import { organizationFixture, pipelineFixture, session, type PipelineFixture } from "./test-support";

type Column = {
  stage: { id: string; name: string };
  count: number;
  totals: { currency: string; amount: number }[];
  weightedTotals: { currency: string; amount: number }[];
  deals: {
    id: string;
    title: string;
    organization: { label: string } | null;
    owner: { label: string } | null;
  }[];
  nextCursor: string | null;
};

async function create(
  cookie: string,
  pipeline: PipelineFixture,
  title: string,
  extra: Record<string, unknown> = {},
) {
  const response = await request("POST", "/api/v1/deals", {
    cookie,
    body: { title, pipelineId: pipeline.id, stageId: extra.stageId ?? pipeline.stage("Research"), ...extra },
  });
  expect(response.status, JSON.stringify(response.body)).toBe(200);
  return response.body as { id: string; version: number };
}

async function board(cookie: string, pipeline: PipelineFixture, query = "") {
  const response = await request("GET", `/api/v1/deals/board?pipelineId=${pipeline.id}${query}`, { cookie });
  expect(response.status, JSON.stringify(response.body)).toBe(200);
  return response.body as { pipeline: { name: string }; columns: Column[] };
}

const column = (columns: Column[], name: string) => columns.find((entry) => entry.stage.name === name)!;

describe("deal board", () => {
  beforeEach(resetDatabase);

  it("shows every stage with counts, totals per currency and weighted totals", async () => {
    const pipeline = await pipelineFixture();
    const { user, cookie } = await session({ name: "Mia Member" });
    const organization = await organizationFixture("Example Garden Trust", user.id);
    await create(cookie, pipeline, "Roof", {
      amount: 1000,
      currency: "EUR",
      organizationId: organization.id,
    });
    await create(cookie, pipeline, "Bench", { amount: 500, currency: "EUR", probability: 40 });
    await create(cookie, pipeline, "Fence", { amount: 300, currency: "USD" });
    await create(cookie, pipeline, "Idea");
    await create(cookie, pipeline, "Grant", { stageId: pipeline.stage("Won"), amount: 2000 });

    const result = await board(cookie, pipeline);
    expect(result.pipeline.name).toBe("Major gifts");
    expect(result.columns.map((entry) => entry.stage.name)).toEqual(["Research", "Proposal", "Won", "Lost"]);
    const research = column(result.columns, "Research");
    expect(research.count).toBe(4);
    expect(research.totals).toEqual([
      { currency: "EUR", amount: 1500 },
      { currency: "USD", amount: 300 },
    ]);
    // Roof 10 % of 1000 + Bench 40 % of 500; Fence 10 % of 300.
    expect(research.weightedTotals).toEqual([
      { currency: "EUR", amount: 300 },
      { currency: "USD", amount: 30 },
    ]);
    // New deals go first.
    expect(research.deals.map((card) => card.title)).toEqual(["Idea", "Fence", "Bench", "Roof"]);
    expect(research.deals[3]).toMatchObject({
      organization: { label: "Example Garden Trust" },
      owner: { label: "Mia Member" },
      amount: 1000,
      currency: "EUR",
      probability: 10,
    });
    expect(column(result.columns, "Won")).toMatchObject({
      count: 1,
      totals: [{ currency: "EUR", amount: 2000 }],
      weightedTotals: [{ currency: "EUR", amount: 2000 }],
    });
    expect(column(result.columns, "Lost")).toMatchObject({
      count: 0,
      totals: [],
      deals: [],
      nextCursor: null,
    });

    const searched = await board(cookie, pipeline, "&q=ben");
    expect(column(searched.columns, "Research").deals.map((card) => card.title)).toEqual(["Bench"]);
    const filter = JSON.stringify({
      connector: "and",
      groups: [{ connector: "and", rules: [{ field: "amount", operator: "gte", value: 500 }] }],
    });
    const filtered = await board(cookie, pipeline, `&filter=${encodeURIComponent(filter)}`);
    expect(column(filtered.columns, "Research").count).toBe(2);
    expect(column(filtered.columns, "Won").count).toBe(1);
  });

  it("orders cards by board position and places moved cards after another card", async () => {
    const pipeline = await pipelineFixture();
    const { cookie } = await session();
    const a = await create(cookie, pipeline, "A");
    const b = await create(cookie, pipeline, "B");
    const c = await create(cookie, pipeline, "C");
    const titles = async (stage = "Research") =>
      column((await board(cookie, pipeline)).columns, stage).deals.map((card) => card.title);
    expect(await titles()).toEqual(["C", "B", "A"]);

    // Within the stage: put C after A (only the order changes).
    const reordered = await request("POST", `/api/v1/deals/${c.id}/move`, {
      cookie,
      body: { stageId: pipeline.stage("Research"), afterId: a.id },
    });
    expect(reordered.body.version).toBe(1);
    expect(await titles()).toEqual(["B", "A", "C"]);
    await request("POST", `/api/v1/deals/${a.id}/move`, {
      cookie,
      body: { stageId: pipeline.stage("Research"), afterId: null },
    });
    expect(await titles()).toEqual(["A", "B", "C"]);

    // Into another stage after a card there.
    await request("POST", `/api/v1/deals/${a.id}/move`, {
      cookie,
      body: { stageId: pipeline.stage("Proposal") },
    });
    await request("POST", `/api/v1/deals/${b.id}/move`, {
      cookie,
      body: { stageId: pipeline.stage("Proposal"), afterId: a.id },
    });
    expect(await titles("Proposal")).toEqual(["A", "B"]);
    expect(await titles()).toEqual(["C"]);

    // Repeated halving eventually renumbers the stage and keeps the order.
    for (let index = 0; index < 60; index++) {
      await request("POST", `/api/v1/deals/${c.id}/move`, {
        cookie,
        body: { stageId: pipeline.stage("Proposal"), afterId: a.id },
      });
      const target = index % 2 === 0 ? c : b;
      await request("POST", `/api/v1/deals/${target.id}/move`, {
        cookie,
        body: { stageId: pipeline.stage("Proposal"), afterId: a.id },
      });
    }
    expect(await titles("Proposal")).toEqual(["A", "B", "C"]);
  });

  it("pages long columns: open stages in board order, closed stages most recently closed first", async () => {
    const pipeline = await pipelineFixture();
    const { cookie } = await session();
    const total = BOARD_PAGE_SIZE + 5;
    for (let index = 0; index < total; index++) await create(cookie, pipeline, `Open ${index}`);
    for (let index = 0; index < total; index++) {
      const deal = await create(cookie, pipeline, `Won ${index}`, { stageId: pipeline.stage("Won") });
      await getDb()
        .update(deals)
        .set({ stageChangedAt: sql`now() - make_interval(days => ${total - index})` })
        .where(eq(deals.id, deal.id));
    }
    const first = await board(cookie, pipeline);
    const research = column(first.columns, "Research");
    expect(research.count).toBe(total);
    expect(research.deals).toHaveLength(BOARD_PAGE_SIZE);
    expect(research.deals[0]!.title).toBe(`Open ${total - 1}`);
    expect(research.nextCursor).not.toBeNull();
    const more = await request(
      "GET",
      `/api/v1/deals/board/stage/${pipeline.stage("Research")}?cursor=${research.nextCursor}`,
      { cookie },
    );
    expect(more.status).toBe(200);
    expect(more.body.deals.map((card: { title: string }) => card.title)).toEqual([
      "Open 4",
      "Open 3",
      "Open 2",
      "Open 1",
      "Open 0",
    ]);
    expect(more.body.nextCursor).toBeNull();

    const won = column(first.columns, "Won");
    expect(won.deals[0]!.title).toBe(`Won ${total - 1}`);
    const moreWon = await request(
      "GET",
      `/api/v1/deals/board/stage/${pipeline.stage("Won")}?cursor=${won.nextCursor}`,
      { cookie },
    );
    expect(moreWon.body.deals.map((card: { title: string }) => card.title)).toEqual([
      "Won 4",
      "Won 3",
      "Won 2",
      "Won 1",
      "Won 0",
    ]);

    const wrongKind = await request(
      "GET",
      `/api/v1/deals/board/stage/${pipeline.stage("Won")}?cursor=${research.nextCursor}`,
      { cookie },
    );
    expect(wrongKind.status).toBe(400);
    expect(
      (await request("GET", `/api/v1/deals/board/stage/${pipeline.stage("Won")}?cursor=garbage`, { cookie }))
        .status,
    ).toBe(400);
  });

  it("counts and shows only deals the principal can read", async () => {
    const pipeline = await pipelineFixture();
    const owner = await session();
    const colleague = await session();
    const hiddenOrganization = await organizationFixture("Private Trust", owner.user.id);
    await create(owner.cookie, pipeline, "Private", { amount: 999 });
    await create(colleague.cookie, pipeline, "Shared", { amount: 10 });
    const visible = await create(owner.cookie, pipeline, "Visible", {
      organizationId: hiddenOrganization.id,
    });
    await getDb().insert(objectGrants).values({
      entityType: "deal",
      entityId: visible.id,
      principalType: "user",
      principalId: colleague.user.id,
      level: "read",
    });

    const theirs = await board(colleague.cookie, pipeline);
    const research = column(theirs.columns, "Research");
    expect(research.count).toBe(2);
    expect(research.totals).toEqual([{ currency: "EUR", amount: 10 }]);
    const shown = research.deals.find((card) => card.title === "Visible")!;
    // The organization is private to its owner.
    expect(shown.organization).toBeNull();
    expect(research.deals.map((card) => card.title).sort()).toEqual(["Shared", "Visible"]);

    const admin = await createApiKey({ role: "admin", scopes: ["deals:read"] });
    const all = await request("GET", `/api/v1/deals/board?pipelineId=${pipeline.id}`, { token: admin.token });
    expect(column(all.body.columns, "Research").count).toBe(3);
    expect(
      (
        await request("GET", `/api/v1/deals/board?pipelineId=00000000-0000-4000-8000-000000000000`, {
          cookie: owner.cookie,
        })
      ).status,
    ).toBe(404);
  });

  it("shows a pipeline with a single stage, and takes a long filter with many stages", async () => {
    const { cookie } = await session();
    const single = await pipelineFixture("Single", [{ name: "Only" }]);
    await create(cookie, single, "First", { stageId: single.stage("Only") });
    await create(cookie, single, "Second", { stageId: single.stage("Only") });
    const { columns } = await board(cookie, single);
    expect(columns.map((entry) => entry.deals.map((card) => card.title))).toEqual([["Second", "First"]]);

    const many = await pipelineFixture(
      "Many",
      Array.from({ length: 50 }, (_, i) => ({ name: `Stage ${i}` })),
    );
    await create(cookie, many, "Found", { stageId: many.stage("Stage 7") });
    const values = Array.from({ length: 440 }, () => "user");
    const rule = { field: "createdBy", operator: "in", value: values };
    const filter = { connector: "and", groups: [{ connector: "and", rules: [rule, rule, rule] }] };
    const filtered = await board(cookie, many, `&filter=${encodeURIComponent(JSON.stringify(filter))}`);
    expect(column(filtered.columns, "Stage 7").deals.map((card) => card.title)).toEqual(["Found"]);
  });

  it("gives every stage its first page in its own order", async () => {
    const pipeline = await pipelineFixture();
    const { user, cookie } = await session();
    const row = (stage: string, i: number) => ({
      title: `${stage} ${String(i).padStart(3, "0")}`,
      pipelineId: pipeline.id,
      stageId: pipeline.stage(stage),
      ownerId: user.id,
      currency: "EUR",
      // Positions and dates run against each other, so a mixed-up order shows.
      position: i,
      stageChangedAt: new Date(Date.UTC(2026, 0, 1, 0, i)),
    });
    const size = BOARD_PAGE_SIZE + 5;
    await getDb()
      .insert(deals)
      .values(["Research", "Won"].flatMap((stage) => Array.from({ length: size }, (_, i) => row(stage, i))));

    const { columns } = await board(cookie, pipeline);
    const titles = (name: string) => column(columns, name).deals.map((card) => card.title);
    const numbered = (name: string, from: number, step: number) =>
      Array.from({ length: BOARD_PAGE_SIZE }, (_, i) => row(name, from + i * step).title);
    expect(titles("Research")).toEqual(numbered("Research", 0, 1));
    expect(titles("Won")).toEqual(numbered("Won", size - 1, -1));
    expect(titles("Proposal")).toEqual([]);
    for (const name of ["Research", "Won"]) {
      expect(column(columns, name).count).toBe(size);
      expect(column(columns, name).nextCursor).not.toBeNull();
    }
    expect(column(columns, "Lost").nextCursor).toBeNull();
  });
});
