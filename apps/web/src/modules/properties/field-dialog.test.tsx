import { afterEach, expect, it, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { CustomFieldDefinition } from "@crm/shared/custom-fields";
import { renderWithApp, stubApi } from "@/components/records/test-utils";
import { FieldDialog } from "./field-dialog";

afterEach(() => vi.unstubAllGlobals());

const budget = {
  id: "00000000-0000-4000-8000-0000000000b1",
  entityType: "contact",
  key: "budget",
  label: "Budget",
  description: null,
  type: "number",
  options: [],
  validation: {},
  isRequired: false,
  isFilterable: true,
  isSearchable: false,
  isVisibleInTable: false,
  isArchived: false,
  groupId: null,
  displayOrder: 0,
  writable: true,
} satisfies CustomFieldDefinition;

it("reads limits in the person's number format and refuses unclear ones", async () => {
  const calls = stubApi({ [`PATCH /metadata/custom-fields/${budget.id}`]: () => budget });
  const patches = () => calls.filter((call) => call.method === "PATCH").map((call) => call.body);
  renderWithApp(
    <FieldDialog entityType="contact" field={budget} groups={[]} open onOpenChange={() => undefined} />,
    { preferences: { numberFormat: "1.234,56" } },
  );
  await userEvent.type(await screen.findByLabelText("Minimum"), "1,500.00");
  await userEvent.type(screen.getByLabelText("Maximum"), "10.000");
  await userEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(await screen.findByText("Enter a number in your number format")).toBeInTheDocument();
  expect(patches()).toEqual([]);

  await userEvent.clear(screen.getByLabelText("Minimum"));
  await userEvent.type(screen.getByLabelText("Minimum"), "1.500");
  await userEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() =>
    expect(patches()).toEqual([expect.objectContaining({ validation: { min: 1500, max: 10000 } })]),
  );
});
