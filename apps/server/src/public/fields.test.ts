import { describe, expect, it } from "vitest";
import { parsePublicFields, PublicField, type PublicFieldDescriptor } from "./fields";

const FIELDS: PublicFieldDescriptor[] = [
  { name: "name", type: "text", label: "Name", required: true, maxLength: 20 },
  { name: "email", type: "email", label: "Email", required: true },
  { name: "phone", type: "phone", label: "Phone", required: false },
  { name: "guests", type: "number", label: "Guests", required: false, min: 0, max: 4 },
  { name: "day", type: "date", label: "Day", required: false },
  {
    name: "diet",
    type: "select",
    label: "Diet",
    required: true,
    options: [
      { value: "any", label: "Anything" },
      { value: "veg", label: "Vegetarian" },
    ],
  },
  {
    name: "size",
    type: "radio",
    label: "Size",
    required: false,
    options: [
      { value: "s", label: "S" },
      { value: "m", label: "M" },
    ],
  },
  {
    name: "topics",
    type: "checkboxes",
    label: "Topics",
    required: true,
    options: [
      { value: "a", label: "A" },
      { value: "b", label: "B" },
    ],
  },
  { name: "message", type: "textarea", label: "Message", required: false },
  { name: "newsletter", type: "checkbox", label: "Newsletter", required: false },
  { name: "consent", type: "consent", label: "I agree", required: true },
];

function body(entries: [string, string][]) {
  const params = new URLSearchParams();
  for (const [key, value] of entries) params.append(key, value);
  return params;
}

describe("parsePublicFields", () => {
  it("parses valid answers into typed values", () => {
    const result = parsePublicFields(
      FIELDS,
      body([
        ["name", "  Ada   Example "],
        ["email", "ada@example.org"],
        ["phone", "+49 (30) 123-456"],
        ["guests", "2,5"],
        ["day", "2026-02-28"],
        ["diet", "veg"],
        ["size", "m"],
        ["topics", "b"],
        ["topics", "a"],
        ["topics", "b"],
        ["message", "Line one\r\nLine two\u0000"],
        ["newsletter", "yes"],
        ["consent", "yes"],
        ["unknown", "ignored"],
      ]),
    );
    expect(result.errors).toEqual({});
    expect(result.values).toEqual({
      name: "Ada   Example",
      email: "ada@example.org",
      phone: "+49 (30) 123-456",
      guests: 2.5,
      day: "2026-02-28",
      diet: "veg",
      size: "m",
      topics: ["b", "a"],
      message: "Line one\nLine two",
      newsletter: true,
      consent: true,
    });
  });

  it("reports required fields, formats, ranges, options, lengths and consent", () => {
    const result = parsePublicFields(
      FIELDS,
      {
        name: "x".repeat(21),
        email: "not-an-address",
        phone: "call me",
        guests: "9",
        day: "2026-02-30",
        diet: "meat",
        size: "",
        topics: ["a", "c"],
        consent: "",
      },
      "en",
    );
    expect(result.errors).toEqual({
      name: "Use at most 20 characters.",
      email: "Enter a valid email address.",
      phone: "Enter a valid phone number.",
      guests: "Enter a number of at most 4.",
      day: "Enter a valid date (YYYY-MM-DD).",
      diet: "Choose one of the options.",
      topics: "Choose one of the options.",
      consent: "Please confirm to continue.",
    });
    expect(result.values.newsletter).toBe(false);
    expect(result.values.size).toBeNull();
    // What was typed comes back for the form, except unknown options.
    expect(result.submitted).toMatchObject({ email: "not-an-address", guests: "9", diet: "", topics: ["a"] });
  });

  it("requires answers and translates messages", () => {
    const result = parsePublicFields(FIELDS, new FormData(), "de");
    expect(Object.keys(result.errors).sort()).toEqual(["consent", "diet", "email", "name", "topics"]);
    expect(result.errors.name).toBe("Dieses Feld ist ein Pflichtfeld.");
    expect(result.errors.consent).toBe("Bitte bestätige, um fortzufahren.");
    expect(parsePublicFields(FIELDS, { guests: "-1" }).errors.guests).toBe("Enter a number of at least 0.");
    expect(parsePublicFields(FIELDS, { guests: "1e5" }).errors.guests).toBe(
      "Enter a number, for example 1,234.56.",
    );
    expect(parsePublicFields(FIELDS, { phone: "12" }).errors.phone).toBe("Enter a valid phone number.");
    expect(parsePublicFields(FIELDS, { phone: "+1+2 345" }).errors.phone).toBe("Enter a valid phone number.");
  });

  it("ignores files and treats unchecked boxes as false", () => {
    const form = new FormData();
    form.append("name", new File(["x"], "x.txt"));
    form.append("newsletter", "off");
    const result = parsePublicFields(FIELDS, form);
    expect(result.errors.name).toBe("This field is required.");
    expect(result.values.newsletter).toBe(false);
  });

  it("reads numbers as the page language writes them and refuses unclear ones", () => {
    const amount: PublicFieldDescriptor = { name: "amount", type: "number", label: "Amount", required: true };
    const parse = (text: string, locale: "en" | "de") => {
      const { values, errors } = parsePublicFields([amount], { amount: text }, locale);
      return errors.amount ?? values.amount;
    };
    expect(parse("1.500", "de")).toBe(1500);
    expect(parse("1.500,00", "de")).toBe(1500);
    expect(parse("12.5", "de")).toBe(12.5);
    expect(parse("1,500.00", "de")).toBe("Gib eine Zahl ein, zum Beispiel 1.234,56.");
    expect(parse("1,500", "en")).toBe(1500);
    expect(parse("1.500,00", "en")).toBe("Enter a number, for example 1,234.56.");
    expect(parse("1".repeat(16), "en")).toBe("Enter a number, for example 1,234.56.");
  });

  it("asks when a number can mean a thousand times as much", () => {
    const amount: PublicFieldDescriptor = { name: "amount", type: "number", label: "Amount", required: true };
    const parse = (text: string, locale: "en" | "de") => {
      const { values, errors } = parsePublicFields([amount], { amount: text }, locale);
      return errors.amount ?? values.amount;
    };
    expect(parse("1.500", "en")).toBe("Write 1500 or 1.5, so it is clear which number you mean.");
    expect(parse("-12.250", "en")).toBe("Write -12250 or -12.25, so it is clear which number you mean.");
    expect(parse("1,500", "de")).toBe("Schreib 1500 oder 1,5, damit klar ist, welche Zahl du meinst.");
    expect(parse("1500", "en")).toBe(1500);
    expect(parse("1.5", "en")).toBe(1.5);
    // Here the third decimal is meant, or no thousands are possible.
    expect(parse("1.125", "en")).toBe(1.125);
    expect(parse("0.500", "en")).toBe(0.5);
  });

  it("shows numbers in a text field, so the browser hands over what was typed", () => {
    const field: PublicFieldDescriptor = { name: "amount", type: "number", label: "Amount", required: false };
    const html = String(PublicField({ field, locale: "de", value: 1.125 }));
    expect(html).toMatch(/<input type="text"[^>]*value="1,125"[^>]*inputmode="decimal"/);
    expect(html).not.toContain('type="number"');
  });
});
