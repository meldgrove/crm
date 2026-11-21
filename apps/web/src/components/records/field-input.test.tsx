import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NumberInput } from "./field-input";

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
