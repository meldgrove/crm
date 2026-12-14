import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { invalidNumberErrors, NumberInput } from "./field-input";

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

describe("invalidNumberErrors", () => {
  it("names custom numbers that don't parse, which would otherwise clear the field", () => {
    expect(
      invalidNumberErrors({ budget: Number.NaN, size: 12, note: "500k", empty: null }, "Enter a number"),
    ).toEqual({ "customFields.budget": "Enter a number" });
    expect(invalidNumberErrors({ budget: 500 }, "Enter a number")).toEqual({});
  });
});
