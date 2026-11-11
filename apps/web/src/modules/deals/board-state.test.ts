import { describe, expect, it } from "vitest";
import type { BoardColumn, DealBoard, DealCard, Stage } from "@crm/shared/api/deals";
import { appendPage, applyMove, dropTarget, findCard } from "./board-state";

const PIPELINE = "00000000-0000-4000-8000-000000000001";

function stage(
  id: string,
  name: string,
  kind: Stage["kind"],
  probability: number | null,
  order: number,
): Stage {
  return { id, pipelineId: PIPELINE, name, kind, probability, color: "gray", displayOrder: order };
}

function card(
  id: string,
  stageId: string,
  amount: number | null,
  probability: number | null,
  currency = "EUR",
): DealCard {
  return {
    id,
    version: 1,
    access: "manage",
    title: `Deal ${id}`,
    amount,
    currency,
    probability,
    expectedCloseDate: null,
    closedAt: null,
    stageId,
    stageChangedAt: "2026-01-01T00:00:00.000Z",
    organization: null,
    owner: null,
  };
}

function column(stageValue: Stage, deals: DealCard[]): BoardColumn {
  const totals = new Map<string, { amount: number; weighted: number }>();
  for (const deal of deals) {
    const entry = totals.get(deal.currency) ?? { amount: 0, weighted: 0 };
    entry.amount += deal.amount ?? 0;
    entry.weighted += ((deal.amount ?? 0) * (deal.probability ?? 0)) / 100;
    totals.set(deal.currency, entry);
  }
  return {
    stage: stageValue,
    count: deals.length,
    totals: [...totals]
      .filter(([, entry]) => entry.amount)
      .map(([currency, entry]) => ({ currency, amount: entry.amount })),
    weightedTotals: [...totals]
      .filter(([, entry]) => entry.weighted)
      .map(([currency, entry]) => ({ currency, amount: entry.weighted })),
    deals,
    nextCursor: null,
  };
}

const research = stage("s1", "Research", "open", 10, 0);
const proposal = stage("s2", "Proposal", "open", 50, 1);
const won = stage("s3", "Won", "won", 100, 2);

function board(): DealBoard {
  return {
    pipeline: {
      id: PIPELINE,
      name: "Major gifts",
      description: null,
      displayOrder: 0,
      isActive: true,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    },
    columns: [
      column(research, [card("a", "s1", 100, 10), card("b", "s1", 200, 70), card("c", "s1", 50, 10, "USD")]),
      column(proposal, [card("d", "s2", 1000, 50)]),
      column(won, [card("e", "s3", 300, 100)]),
    ],
  };
}

const titles = (value: DealBoard, index: number) => value.columns[index]!.deals.map((entry) => entry.id);

describe("applyMove", () => {
  it("moves a card after another one and keeps counts and totals in step", () => {
    const next = applyMove(board(), "a", "s2", "d");
    expect(titles(next, 0)).toEqual(["b", "c"]);
    expect(titles(next, 1)).toEqual(["d", "a"]);
    expect(next.columns[0]).toMatchObject({
      count: 2,
      totals: [
        { currency: "EUR", amount: 200 },
        { currency: "USD", amount: 50 },
      ],
      weightedTotals: [
        { currency: "EUR", amount: 140 },
        { currency: "USD", amount: 5 },
      ],
    });
    // The probability was the stage default (10), so it follows the new stage (50).
    expect(findCard(next, "a")).toMatchObject({ stageId: "s2", probability: 50 });
    expect(next.columns[1]).toMatchObject({
      count: 2,
      totals: [{ currency: "EUR", amount: 1100 }],
      weightedTotals: [{ currency: "EUR", amount: 550 }],
    });
  });

  it("keeps a probability set by hand and puts cards first without a card before them", () => {
    const next = applyMove(board(), "b", "s2", null);
    expect(titles(next, 1)).toEqual(["b", "d"]);
    expect(findCard(next, "b")!.probability).toBe(70);
  });

  it("shows newly closed deals first in won and lost stages", () => {
    const next = applyMove(board(), "a", "s3", "e");
    expect(titles(next, 2)).toEqual(["a", "e"]);
    expect(findCard(next, "a")!.probability).toBe(100);
  });

  it("reorders within a stage without changing totals", () => {
    const before = board();
    const next = applyMove(before, "a", "s1", "c");
    expect(titles(next, 0)).toEqual(["b", "c", "a"]);
    expect(next.columns[0]!.count).toBe(3);
    expect(next.columns[0]!.totals).toEqual(before.columns[0]!.totals);
    expect(findCard(next, "a")!.probability).toBe(10);
  });

  it("leaves the board alone for unknown cards or stages", () => {
    const before = board();
    expect(applyMove(before, "zzz", "s2", null)).toBe(before);
    expect(applyMove(before, "a", "nope", null)).toBe(before);
  });
});

describe("appendPage and dropTarget", () => {
  it("appends the next page once and takes its cursor", () => {
    const next = appendPage(board(), "s1", {
      deals: [card("c", "s1", 50, 10), card("f", "s1", 1, 10)],
      nextCursor: "x",
    });
    expect(titles(next, 0)).toEqual(["a", "b", "c", "f"]);
    expect(next.columns[0]!.nextCursor).toBe("x");
  });

  it("finds the stage and the card before a dropped card", () => {
    const ids = { s1: ["a", "b"], s2: ["c", "d"] };
    expect(dropTarget(ids, "a")).toEqual({ stageId: "s1", afterId: null });
    expect(dropTarget(ids, "d")).toEqual({ stageId: "s2", afterId: "c" });
    expect(dropTarget(ids, "x")).toBeNull();
  });
});
