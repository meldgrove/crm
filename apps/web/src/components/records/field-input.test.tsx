import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { field } from "./test-utils";
import { customFieldErrors, customFieldPatch, NumberInput } from "./field-input";

afterEach(() => cleanup());

function Controlled() {
  const [value, setValue] = useState<number | null>(null);
  return <NumberInput aria-label="Amount" value={value} onChange={setValue} />;
}

describe("NumberInput", () => {
  it.each(["-5", ".5", "1,5"])("keeps the text while typing %s", async (typed) => {
    render(<Controlled />);
    const input = screen.getByRole("textbox", { name: "Amount" });
    await userEvent.type(input, typed);
    expect(input).toHaveValue(typed);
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
