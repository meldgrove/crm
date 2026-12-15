import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { field, renderWithApp } from "./test-utils";
import { customFieldErrors, customFieldPatch, NumberInput } from "./field-input";

afterEach(() => cleanup());

function Controlled({ initial = null }: { initial?: number | null }) {
  const [value, setValue] = useState<number | null>(initial);
  return (
    <>
      <NumberInput aria-label="Amount" value={value} onChange={setValue} />
      <output data-testid="value">{String(value)}</output>
    </>
  );
}
const german = { preferences: { numberFormat: "1.234,56" as const } };

describe("NumberInput", () => {
  it.each(["-5", ".5", "1,5"])("keeps the text while typing %s", async (typed) => {
    renderWithApp(<Controlled />);
    const input = await screen.findByRole("textbox", { name: "Amount" });
    await userEvent.type(input, typed);
    expect(input).toHaveValue(typed);
  });

  it("reads a number in the person's number format and shows what it understood", async () => {
    renderWithApp(<Controlled />, german);
    const input = await screen.findByRole("textbox", { name: "Amount" });
    await userEvent.type(input, "12.500");
    expect(screen.getByTestId("value")).toHaveTextContent("12500");
    expect(screen.queryByText(/Read as/)).not.toBeInTheDocument();

    await userEvent.clear(input);
    await userEvent.type(input, "1,500");
    expect(screen.getByTestId("value")).toHaveTextContent("1.5");
    expect(screen.getByText("Read as 1,5")).toBeInTheDocument();

    await userEvent.clear(input);
    await userEvent.type(input, "1,500.00");
    expect(screen.getByTestId("value")).toHaveTextContent("NaN");
  });

  it("writes a saved number in the same format", async () => {
    renderWithApp(<Controlled initial={1.125} />, german);
    const input = await screen.findByRole("textbox", { name: "Amount" });
    expect(input).toHaveValue("1,125");
    await userEvent.type(input, "5");
    expect(screen.getByTestId("value")).toHaveTextContent("1.1255");
  });
});

it("reports invalid custom values without confusing empty text or zero with an error", () => {
  const fields = [
    field({ key: "custom.budget", kind: "number" }),
    field({ key: "custom.visit", kind: "datetime" }),
    field({ key: "custom.note", kind: "text" }),
  ];
  expect(customFieldErrors({ budget: NaN, visit: "", note: "" }, fields, (key) => key)).toEqual({
    "customFields.budget": "invalidNumber",
    "customFields.visit": "invalidTime",
  });
  expect(customFieldErrors({ budget: 0, visit: null }, fields, (key) => key)).toEqual({});
});

it("keeps explicit clears, zero and false and leaves untouched fields out", () => {
  expect(
    customFieldPatch(
      { note: "  ", topics: [], score: 0, active: false, unchanged: " same " },
      { note: "yes", topics: ["one"], score: 1, active: true, unchanged: "same", omitted: 1 },
    ),
  ).toEqual({ note: null, topics: [], score: 0, active: false });
});
