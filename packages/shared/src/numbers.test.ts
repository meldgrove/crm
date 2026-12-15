import { describe, expect, it } from "vitest";
import { numberText, parseNumber, understoodNumber } from "./numbers";

describe("parseNumber", () => {
  it.each([
    ["1.500", 1500],
    ["1.500,00", 1500],
    ["1.234.567,89", 1234567.89],
    ["1 500,5", 1500.5],
    ["1500", 1500],
    ["1500,5", 1500.5],
    ["1,500", 1.5],
    ["1.5", 1.5],
    ["1.50", 1.5],
    ["0.50", 0.5],
    [".5", 0.5],
    [" -12.500 ", -12500],
    ["−3,5", -3.5],
  ])("reads %j with a decimal comma", (text, value) => {
    expect(parseNumber(text, "1.234,56")).toBe(value);
  });

  it.each([
    "1.5000",
    "1,500.00",
    "0.500",
    "1.50.000",
    "1500.000",
    "1.500.00",
    "1 50",
    "1,5,0",
    "1e5",
    "-",
    ",",
    "12 €",
    "x",
  ])("refuses %j with a decimal comma", (text) => {
    expect(parseNumber(text, "1.234,56")).toBeNaN();
  });

  it.each([
    ["1,500", 1500],
    ["1,500.00", 1500],
    ["1,234,567.89", 1234567.89],
    ["1.500", 1.5],
    ["1,5", 1.5],
    ["1,50", 1.5],
  ])("reads %j with a decimal point", (text, value) => {
    expect(parseNumber(text, "1,234.56")).toBe(value);
  });

  it.each(["1,5000", "1.500,00", "0,500", "1,50,000"])("refuses %j with a decimal point", (text) => {
    expect(parseNumber(text, "1,234.56")).toBeNaN();
  });

  it("groups with spaces, also the narrow ones of copied amounts", () => {
    expect(parseNumber("1 234,56", "1 234,56")).toBe(1234.56);
    expect(parseNumber("1 234,56", "1 234,56")).toBe(1234.56);
    expect(parseNumber("1 234", "1 234,56")).toBe(1234);
    expect(parseNumber("1.5", "1 234,56")).toBe(1.5);
    expect(parseNumber("1.500", "1 234,56")).toBeNaN();
  });

  it("tells empty from unclear", () => {
    expect(parseNumber("  ", "1.234,56")).toBeNull();
    expect(parseNumber("9".repeat(400), "1.234,56")).toBeNaN();
  });
});

it("repeats a number only when it was written in an unusual way", () => {
  for (const text of ["1500", "1.500", "1.500,00", "1 500", "12,5", "12,50", "−3,5", "", "1.5000"])
    expect(understoodNumber(text, "1.234,56")).toBeNull();
  expect(understoodNumber("1,500", "1.234,56")).toBe("1,5");
  expect(understoodNumber("1.5", "1.234,56")).toBe("1,5");
  expect(understoodNumber("1500.5", "1.234,56")).toBe("1.500,5");
  expect(understoodNumber("1.500", "1,234.56")).toBe("1.5");
  expect(understoodNumber("0,12345000", "1.234,56")).toBe("0,12345");
});

it("writes a number so that it is read back as the same number", () => {
  expect(numberText(1.125, "1.234,56")).toBe("1,125");
  expect(numberText(12500.5, "1,234.56")).toBe("12500.5");
  expect(numberText(null, "1,234.56")).toBe("");
  for (const format of ["1,234.56", "1.234,56", "1 234,56"] as const)
    for (const value of [0, -0.001, 1.125, 1500, 1234567.891, 0.0000001])
      expect(parseNumber(numberText(value, format), format)).toBe(value);
});
