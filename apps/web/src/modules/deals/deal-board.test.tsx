import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import type { DealBoard, DealCard, Pipeline } from "@crm/shared/api/deals";
import { renderWithApp, stubApi } from "@/components/records/test-utils";
import { DealBoardView } from "./deal-board";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), loading: vi.fn() } }));

const PIPELINE = "10000000-0000-4000-8000-000000000001";
const RESEARCH = "20000000-0000-4000-8000-000000000001";
const PROPOSAL = "20000000-0000-4000-8000-000000000002";
const ROOF = "30000000-0000-4000-8000-000000000001";
const BENCH = "30000000-0000-4000-8000-000000000002";

const pipeline: Pipeline = {
  id: PIPELINE,
  name: "Major gifts",
  description: null,
  displayOrder: 0,
  isActive: true,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  stages: [
    {
      id: RESEARCH,
      pipelineId: PIPELINE,
      name: "Research",
      displayOrder: 0,
      probability: 10,
      color: "blue",
      kind: "open",
    },
    {
      id: PROPOSAL,
      pipelineId: PIPELINE,
      name: "Proposal",
      displayOrder: 1,
      probability: 50,
      color: "amber",
      kind: "open",
    },
  ],
};

function card(id: string, title: string, extra: Partial<DealCard> = {}): DealCard {
  return {
    id,
    version: 3,
    access: "manage",
    title,
    amount: 1000,
    currency: "EUR",
    probability: 10,
    expectedCloseDate: "2030-05-01",
    closedAt: null,
    stageId: RESEARCH,
    stageChangedAt: "2026-01-01T00:00:00.000Z",
    organization: { id: "40000000-0000-4000-8000-000000000001", label: "Example Garden Trust" },
    owner: { id: "50000000-0000-4000-8000-000000000001", label: "Mia Member" },
    ...extra,
  };
}

function board(cards: DealCard[]): DealBoard {
  const { stages: _stages, ...rest } = pipeline;
  return {
    pipeline: rest,
    columns: pipeline.stages.map((stage) => {
      const deals = cards.filter((entry) => entry.stageId === stage.id);
      const amount = deals.reduce((sum, entry) => sum + (entry.amount ?? 0), 0);
      return {
        stage,
        count: deals.length,
        totals: amount ? [{ currency: "EUR", amount }] : [],
        weightedTotals: amount ? [{ currency: "EUR", amount: amount * 0.1 }] : [],
        deals,
        nextCursor: null,
      };
    }),
  };
}

const column = (name: string) => screen.getByRole("region", { name });

async function moveByMenu(title: string, stage: string) {
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: `Move ${title} to another stage` }));
  await user.click(await screen.findByRole("menuitem", { name: stage }));
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("DealBoardView", () => {
  it("shows columns with counts, totals and cards", async () => {
    stubApi({
      "GET /deals/board": () => board([card(ROOF, "New roof"), card(BENCH, "Garden bench", { amount: 250 })]),
    });
    renderWithApp(<DealBoardView pipeline={pipeline} q="" filter="" />);
    const research = await screen.findByRole("region", { name: "Research" });
    expect(within(research).getByText("2 deals")).toBeInTheDocument();
    expect(within(research).getByText("€1,250.00")).toBeInTheDocument();
    expect(within(research).getByText("Weighted: €125.00")).toBeInTheDocument();
    expect(within(research).getAllByText("Example Garden Trust")).toHaveLength(2);
    expect(within(research).getByRole("button", { name: "Move New roof" })).toBeInTheDocument();
    expect(within(column("Proposal")).getByText("No deals")).toBeInTheDocument();
  });

  it("moves a card at once and puts it back with a message when the server refuses", async () => {
    let answer: (response: Response) => void = () => undefined;
    const calls = stubApi({
      "GET /deals/board": () => board([card(ROOF, "New roof"), card(BENCH, "Garden bench")]),
      [`POST /deals/${ROOF}/move`]: () => new Promise<Response>((resolve) => (answer = resolve)),
    });
    renderWithApp(<DealBoardView pipeline={pipeline} q="" filter="" />);
    await screen.findByText("New roof");

    await moveByMenu("New roof", "Proposal");
    // Optimistic: the card is in its new column before the server answers.
    await waitFor(() => expect(within(column("Proposal")).getByText("New roof")).toBeInTheDocument());
    expect(within(column("Proposal")).getByText("1 deal")).toBeInTheDocument();
    expect(within(column("Research")).queryByText("New roof")).not.toBeInTheDocument();
    const move = calls.find((call) => call.method === "POST");
    expect(move?.body).toEqual({ stageId: PROPOSAL, afterId: null, version: 3 });

    answer(
      new Response(
        JSON.stringify({ error: { code: "conflict", message: "This deal was changed by someone else." } }),
        { status: 409 },
      ),
    );
    await waitFor(() => expect(within(column("Research")).getByText("New roof")).toBeInTheDocument());
    expect(within(column("Proposal")).queryByText("New roof")).not.toBeInTheDocument();
    expect(within(column("Research")).getByText("2 deals")).toBeInTheDocument();
    expect(toast.error).toHaveBeenCalledWith(
      "New roof couldn't be moved: This deal was changed by someone else.",
    );
  });

  it("loads the board again after a refused move, so the next move sends the current version", async () => {
    let loads = 0;
    const calls = stubApi({
      "GET /deals/board": () => board([card(ROOF, "New roof", { version: ++loads === 1 ? 3 : 5 })]),
      [`POST /deals/${ROOF}/move`]: (call) =>
        (call.body as { version: number }).version === 5
          ? { ...card(ROOF, "New roof", { stageId: PROPOSAL, version: 6 }) }
          : new Response(JSON.stringify({ error: { code: "conflict", message: "Changed." } }), {
              status: 409,
            }),
    });
    renderWithApp(<DealBoardView pipeline={pipeline} q="" filter="" />);
    await screen.findByText("New roof");

    await moveByMenu("New roof", "Proposal");
    await waitFor(() => expect(loads).toBe(2));
    await waitFor(() => expect(within(column("Research")).getByText("New roof")).toBeInTheDocument());
    await moveByMenu("New roof", "Proposal");
    await waitFor(() =>
      expect(calls.filter((call) => call.method === "POST").map((call) => call.body)).toEqual([
        { stageId: PROPOSAL, afterId: null, version: 3 },
        { stageId: PROPOSAL, afterId: null, version: 5 },
      ]),
    );
  });

  it("keeps a successful move and takes the new version from the server", async () => {
    const calls = stubApi({
      "GET /deals/board": () => board([card(ROOF, "New roof")]),
      [`POST /deals/${ROOF}/move`]: () => ({
        id: ROOF,
        version: 4,
        probability: 50,
        closedAt: null,
        stageChangedAt: "2026-02-01T00:00:00.000Z",
      }),
    });
    renderWithApp(<DealBoardView pipeline={pipeline} q="" filter="" />);
    await screen.findByText("New roof");
    await moveByMenu("New roof", "Proposal");
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("New roof moved to Proposal"));
    expect(within(column("Proposal")).getByText("New roof")).toBeInTheDocument();
    await moveByMenu("New roof", "Research");
    await waitFor(() => expect(calls.filter((call) => call.method === "POST")).toHaveLength(2));
    expect(calls.filter((call) => call.method === "POST")[1]!.body).toMatchObject({
      stageId: RESEARCH,
      version: 4,
    });
  });

  it("runs a second quick move after the first, with the version the first one returned", async () => {
    let answerFirst: (response: Response) => void = () => undefined;
    let moves = 0;
    const calls = stubApi({
      "GET /deals/board": () => board([card(ROOF, "New roof")]),
      [`POST /deals/${ROOF}/move`]: () => {
        moves += 1;
        if (moves === 1) return new Promise<Response>((resolve) => (answerFirst = resolve));
        return {
          id: ROOF,
          version: 5,
          probability: 10,
          closedAt: null,
          stageChangedAt: "2026-02-02T00:00:00.000Z",
        };
      },
    });
    renderWithApp(<DealBoardView pipeline={pipeline} q="" filter="" />);
    await screen.findByText("New roof");
    await moveByMenu("New roof", "Proposal");
    await waitFor(() => expect(within(column("Proposal")).getByText("New roof")).toBeInTheDocument());
    // The second move is started before the server answered the first.
    await moveByMenu("New roof", "Research");
    expect(calls.filter((call) => call.method === "POST")).toHaveLength(1);
    answerFirst(
      new Response(
        JSON.stringify({
          id: ROOF,
          version: 4,
          probability: 50,
          closedAt: null,
          stageChangedAt: "2026-02-01T00:00:00.000Z",
        }),
        { status: 200 },
      ),
    );
    await waitFor(() => expect(calls.filter((call) => call.method === "POST")).toHaveLength(2));
    expect(calls.filter((call) => call.method === "POST")[1]!.body).toMatchObject({
      stageId: RESEARCH,
      version: 4,
    });
    await waitFor(() => expect(within(column("Research")).getByText("New roof")).toBeInTheDocument());
  });

  it("offers no moving for read-only cards", async () => {
    stubApi({ "GET /deals/board": () => board([card(ROOF, "New roof", { access: "read" })]) });
    renderWithApp(<DealBoardView pipeline={pipeline} q="" filter="" />);
    await screen.findByText("New roof");
    expect(screen.queryByRole("button", { name: "Move New roof" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Move New roof to another stage" })).not.toBeInTheDocument();
  });
});
