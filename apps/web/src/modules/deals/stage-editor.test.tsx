import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import type { Pipeline, Stage } from "@crm/shared/api/deals";
import { renderWithApp, stubApi } from "@/components/records/test-utils";
import { StageEditor, stagePatch } from "./stage-editor";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), loading: vi.fn() } }));

const PIPELINE = "10000000-0000-4000-8000-000000000001";
const IDEA = "20000000-0000-4000-8000-000000000001";
const ASK = "20000000-0000-4000-8000-000000000002";
const WON = "20000000-0000-4000-8000-000000000003";

function stage(id: string, name: string, extra: Partial<Stage> = {}): Stage {
  return {
    id,
    pipelineId: PIPELINE,
    name,
    displayOrder: 0,
    probability: 10,
    color: "gray",
    kind: "open",
    dealCount: 0,
    ...extra,
  };
}

function pipeline(stages: Stage[]): Pipeline {
  return {
    id: PIPELINE,
    name: "Major gifts",
    description: null,
    displayOrder: 0,
    isActive: true,
    dealCount: stages.reduce((sum, entry) => sum + (entry.dealCount ?? 0), 0),
    stages,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

/** The router renders on the next tick. */
const ready = () => screen.findByLabelText("Name of the new stage");
const row = (name: string) => screen.getByRole("button", { name: `Reorder ${name}` }).closest("li")!;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("StageEditor", () => {
  it("saves only the changed fields of a stage", async () => {
    const user = userEvent.setup();
    const initial = pipeline([
      stage(IDEA, "Idea"),
      stage(ASK, "Ask", { probability: 40 }),
      stage(WON, "Won", { kind: "won" }),
    ]);
    const calls = stubApi({
      [`PATCH /stages/${ASK}`]: (call) =>
        pipeline([
          stage(IDEA, "Idea"),
          stage(ASK, "Ask in person", { probability: (call.body as { probability: number }).probability }),
          stage(WON, "Won", { kind: "won" }),
        ]),
    });
    renderWithApp(<StageEditor pipeline={initial} />);
    await ready();
    const ask = row("Ask");
    const save = within(ask).getByRole("button", { name: "Save Ask" });
    expect(save).toBeDisabled();

    const name = within(ask).getByLabelText("Stage name");
    await user.clear(name);
    await user.type(name, "Ask in person");
    const probability = within(ask).getByLabelText("Probability (%)");
    await user.clear(probability);
    await user.type(probability, "55");
    expect(save).toBeEnabled();
    await user.click(save);

    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Stage saved"));
    const patch = calls.find((call) => call.method === "PATCH");
    expect(patch?.body).toEqual({ name: "Ask in person", probability: 55 });
  });

  it("explains why stages with deals and the last open stage can't be deleted or change kind", async () => {
    renderWithApp(
      <StageEditor
        pipeline={pipeline([
          stage(IDEA, "Idea", { dealCount: 3 }),
          stage(WON, "Won", { kind: "won", dealCount: 0 }),
        ])}
      />,
    );
    await ready();
    const idea = row("Idea");
    expect(within(idea).getByRole("button", { name: "Delete Idea" })).toBeDisabled();
    expect(within(idea).getByText("Move its 3 deals to another stage first.")).toBeInTheDocument();
    expect(within(idea).getByLabelText("Kind")).toBeDisabled();
    expect(within(row("Won")).getByRole("button", { name: "Delete Won" })).toBeEnabled();
    cleanup();

    renderWithApp(
      <StageEditor pipeline={pipeline([stage(IDEA, "Idea"), stage(WON, "Won", { kind: "won" })])} />,
    );
    await ready();
    expect(within(row("Idea")).getByText("A pipeline needs at least one open stage.")).toBeInTheDocument();
    expect(within(row("Idea")).getByRole("button", { name: "Delete Idea" })).toBeDisabled();
  });

  it("deletes a stage after confirmation and adds new ones", async () => {
    const user = userEvent.setup();
    const calls = stubApi({
      [`DELETE /stages/${ASK}`]: () => pipeline([stage(IDEA, "Idea"), stage(WON, "Won", { kind: "won" })]),
      [`POST /pipelines/${PIPELINE}/stages`]: () =>
        pipeline([stage(IDEA, "Idea"), stage(WON, "Won", { kind: "won" }), stage(ASK, "Thank you")]),
    });
    renderWithApp(
      <StageEditor
        pipeline={pipeline([stage(IDEA, "Idea"), stage(ASK, "Ask"), stage(WON, "Won", { kind: "won" })])}
      />,
    );
    await ready();
    await user.click(within(row("Ask")).getByRole("button", { name: "Delete Ask" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("Delete the stage Ask?");
    await user.click(within(dialog).getByRole("button", { name: "Delete Ask" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Stage deleted"));
    expect(calls.some((call) => call.method === "DELETE" && call.path === `/stages/${ASK}`)).toBe(true);

    await user.type(screen.getByLabelText("Name of the new stage"), "Thank you");
    await user.click(screen.getByRole("button", { name: "Add stage" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Stage added"));
    expect(calls.find((call) => call.method === "POST")?.body).toEqual({ name: "Thank you" });
    expect(screen.getByLabelText("Name of the new stage")).toHaveValue("");
  });

  it("keeps the input and shows the server's message when saving fails", async () => {
    const user = userEvent.setup();
    stubApi({
      [`PATCH /stages/${IDEA}`]: () =>
        new Response(
          JSON.stringify({ error: { code: "conflict", message: "This stage has 2 active deals." } }),
          { status: 409 },
        ),
    });
    renderWithApp(<StageEditor pipeline={pipeline([stage(IDEA, "Idea"), stage(ASK, "Ask")])} />);
    await ready();
    const name = within(row("Idea")).getByLabelText("Stage name");
    await user.clear(name);
    await user.type(name, "First call");
    await user.click(within(row("Idea")).getByRole("button", { name: "Save Idea" }));
    expect(await within(row("Idea")).findByRole("alert")).toHaveTextContent("This stage has 2 active deals.");
    expect(name).toHaveValue("First call");
  });
});

describe("stagePatch", () => {
  it("treats an empty probability as none", () => {
    const value = stage(IDEA, "Idea", { probability: 10 });
    expect(stagePatch(value, { name: " Idea ", kind: "open", probability: "", color: "blue" })).toEqual({
      probability: null,
      color: "blue",
    });
  });
});
