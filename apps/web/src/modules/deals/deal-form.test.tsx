import { afterEach, expect, it, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Pipeline } from "@crm/shared/api/deals";
import { renderWithApp, stubApi } from "@/components/records/test-utils";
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

function setUp() {
  const calls = stubApi({
    "GET /metadata/deal/fields": () => ({ fields: [], groups: [] }),
    "POST /deals": () => ({ id: "00000000-0000-4000-8000-0000000000d1" }),
  });
  renderWithApp(<DealForm pipelines={[pipeline]} />, { preferences: { numberFormat: "1.234,56" } });
  return () => calls.filter((call) => call.method === "POST").map((call) => call.body);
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
