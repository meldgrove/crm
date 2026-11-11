import type { BoardColumn, BoardStagePage, Deal, DealBoard, DealCard, Money } from "@crm/shared/api/deals";

/**
 * Pure helpers behind the deal board: the optimistic move (cards, counts
 * and totals change before the server answers) and appending "Show more"
 * pages. The server repeats the same rules, so the board matches after a
 * refresh.
 */

const round = (value: number) => Math.round(value * 100) / 100;

function adjust(totals: Money[], currency: string, delta: number): Money[] {
  if (delta === 0) return totals;
  const existing = totals.find((entry) => entry.currency === currency);
  const next = existing
    ? totals.map((entry) =>
        entry.currency === currency ? { ...entry, amount: round(entry.amount + delta) } : entry,
      )
    : [...totals, { currency, amount: round(delta) }];
  return next.filter((entry) => entry.amount !== 0).sort((a, b) => a.currency.localeCompare(b.currency));
}

const weighted = (card: DealCard) => (card.amount ?? 0) * ((card.probability ?? 0) / 100);

function withoutCard(column: BoardColumn, card: DealCard): BoardColumn {
  return {
    ...column,
    count: Math.max(0, column.count - 1),
    totals: adjust(column.totals, card.currency, -(card.amount ?? 0)),
    weightedTotals: adjust(column.weightedTotals, card.currency, -weighted(card)),
    deals: column.deals.filter((entry) => entry.id !== card.id),
  };
}

function withCard(column: BoardColumn, card: DealCard, afterId: string | null): BoardColumn {
  const deals = [...column.deals];
  // Won and lost stages show the most recently closed first; like the
  // server, an unknown `afterId` places the card first.
  const index =
    column.stage.kind === "open" && afterId !== null
      ? deals.findIndex((entry) => entry.id === afterId) + 1
      : 0;
  deals.splice(index, 0, card);
  return {
    ...column,
    count: column.count + 1,
    totals: adjust(column.totals, card.currency, card.amount ?? 0),
    weightedTotals: adjust(column.weightedTotals, card.currency, weighted(card)),
    deals,
  };
}

export function findCard(board: DealBoard, id: string): DealCard | undefined {
  for (const column of board.columns) {
    const card = column.deals.find((entry) => entry.id === id);
    if (card) return card;
  }
  return undefined;
}

/**
 * The board after moving a card to `stageId`, after `afterId` (null: first).
 * The probability follows the new stage when it was the old stage's default;
 * an unknown card or stage leaves the board unchanged.
 */
export function applyMove(
  board: DealBoard,
  dealId: string,
  stageId: string,
  afterId: string | null,
): DealBoard {
  const card = findCard(board, dealId);
  const from = board.columns.find((column) => column.stage.id === card?.stageId);
  const to = board.columns.find((column) => column.stage.id === stageId);
  if (!card || !from || !to) return board;
  const followsStage = card.probability === from.stage.probability;
  const moved: DealCard = {
    ...card,
    stageId,
    probability: from === to || !followsStage ? card.probability : to.stage.probability,
  };
  return {
    ...board,
    columns: board.columns.map((column) => {
      let next = column;
      if (column.stage.id === from.stage.id) next = withoutCard(next, card);
      if (column.stage.id === to.stage.id) next = withCard(next, moved, afterId === dealId ? null : afterId);
      return next;
    }),
  };
}

/** Takes the server's answer to a move into the board (version, probability, dates). */
export function applyMovedDeal(board: DealBoard, deal: Deal): DealBoard {
  return {
    ...board,
    columns: board.columns.map((column) => ({
      ...column,
      deals: column.deals.map((card) =>
        card.id === deal.id
          ? {
              ...card,
              version: deal.version,
              probability: deal.probability,
              closedAt: deal.closedAt,
              stageChangedAt: deal.stageChangedAt,
            }
          : card,
      ),
    })),
  };
}

/** Appends the next page of a column; cards already shown are not repeated. */
export function appendPage(board: DealBoard, stageId: string, page: BoardStagePage): DealBoard {
  return {
    ...board,
    columns: board.columns.map((column) => {
      if (column.stage.id !== stageId) return column;
      const known = new Set(column.deals.map((card) => card.id));
      return {
        ...column,
        deals: [...column.deals, ...page.deals.filter((card) => !known.has(card.id))],
        nextCursor: page.nextCursor,
      };
    }),
  };
}

/**
 * Where a drop lands: the column and the card before it. `ids` are the card
 * ids per stage as shown at the end of the drag.
 */
export function dropTarget(
  ids: Record<string, string[]>,
  dealId: string,
): { stageId: string; afterId: string | null } | null {
  for (const [stageId, list] of Object.entries(ids)) {
    const index = list.indexOf(dealId);
    if (index >= 0) return { stageId, afterId: index > 0 ? list[index - 1]! : null };
  }
  return null;
}
