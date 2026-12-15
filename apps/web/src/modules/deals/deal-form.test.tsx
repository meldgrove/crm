import { afterEach, expect, it, vi } from "vitest";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Deal, Pipeline } from "@crm/shared/api/deals";
import { field, renderWithApp, stubApi, unfinishedDate } from "@/components/records/test-utils";
import { DealForm } from "./deal-form";

afterEach(() => vi.unstubAllGlobals());

const pipeline = {
  id: "00000000-0000-4000-8000-0000000000b1",
  name: "Grants",
  isActive: true,
  stages: [
    {
      id: "00000000-0000-4000-8000-0000000000c1",
      name: "Lead",
      kind: "open",
      color: "gray",
      probability: 10,
    },
  ],
} as unknown as Pipeline;

const dealId = "00000000-0000-4000-8000-0000000000d1";
const visit = field({ key: "custom.visit", kind: "date", label: "Visit" });

function setUp(deal?: Deal) {
  const calls = stubApi({
    "GET /metadata/deal/fields": () => ({ fields: [visit], groups: [] }),
    "POST /deals": () => ({ id: dealId }),
    [`PATCH /deals/${dealId}`]: () => deal,
  });
  renderWithApp(<DealForm deal={deal} pipelines={[pipeline]} />, {
    preferences: { numberFormat: "1.234,56" },
  });
  return () => calls.filter((call) => call.method !== "GET").map((call) => call.body);
}

it("saves the amount a person with a German number format typed", async () => {
  const posted = setUp();
  await userEvent.type(await screen.findByLabelText(/^Title/), "Garden grant");
  await userEvent.type(screen.getByLabelText("Amount"), "1.500,00");
  await userEvent.type(screen.getByLabelText(/^Probability/), "40");
  await userEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(posted()).toEqual([expect.objectContaining({ amount: 1500, probability: 40 })]));
});

it("refuses an unclear amount and a probability that is not a whole percentage", async () => {
  const posted = setUp();
  await userEvent.type(await screen.findByLabelText(/^Title/), "Garden grant");
  await userEvent.type(screen.getByLabelText("Amount"), "1,500.00");
  await userEvent.type(screen.getByLabelText(/^Probability/), "40,5");
  await userEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(await screen.findByText("Enter the amount in your number format")).toBeInTheDocument();
  expect(screen.getByText("Enter a whole number from 0 to 100")).toBeInTheDocument();
  expect(posted()).toEqual([]);
});

it("keeps an unfinished date and a two-digit year out of a deal", async () => {
  const saved = setUp();
  await userEvent.type(await screen.findByLabelText(/^Title/), "Garden grant");
  unfinishedDate(screen.getByLabelText("Expected close date"));
  fireEvent.change(await screen.findByLabelText("Visit"), { target: { value: "0026-12-31" } });
  await userEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(await screen.findByText("Complete the date or clear it")).toBeInTheDocument();
  expect(screen.getByText("Enter the year with four digits")).toBeInTheDocument();
  expect(saved()).toEqual([]);
});

it("saves other fields of a deal that holds an old wrong date", async () => {
  const saved = setUp({
    id: dealId,
    title: "Garden grant",
    version: 3,
    access: "write",
    pipelineId: pipeline.id,
    stageId: pipeline.stages[0]!.id,
    amount: null,
    currency: "EUR",
    probability: null,
    expectedCloseDate: "0026-12-31",
    tags: [],
    customFields: { visit: "0026-12-30" },
  } as unknown as Deal);
  await userEvent.type(await screen.findByLabelText(/^Title/), " 2027");
  await screen.findByLabelText("Visit");
  await userEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(saved()).toEqual([{ title: "Garden grant 2027", version: 3 }]));
});
