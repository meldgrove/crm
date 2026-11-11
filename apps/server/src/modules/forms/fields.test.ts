import { describe, expect, it } from "vitest";
import { answersByLabel, mergeFields, publicDescriptors, slugify, uniqueName } from "./fields";
import { withFrameAncestors } from "./embed";

describe("form question rules", () => {
  it("derives addresses and option values", () => {
    expect(slugify("Tag der offenen Tür – Straßenfest 2027!")).toBe("tag-der-offenen-tur-strassenfest-2027");
    expect(slugify("¿¿??")).toBe("");
    const taken = new Set(["survey", "survey-2"]);
    expect(uniqueName("survey", (name) => taken.has(name))).toBe("survey-3");
    expect(uniqueName("a".repeat(80), () => false)).toHaveLength(80);
  });

  it("keeps ids, values of known labels, and answered questions and options", () => {
    const first = mergeFields(
      [],
      [
        {
          type: "dropdown",
          label: "Size",
          required: true,
          options: [{ label: "Small" }, { label: "Large" }],
        },
        { id: "note", type: "long_text", label: "Note", required: false },
      ],
      new Set(),
    );
    expect(first.errors).toEqual({});
    const size = first.fields[0]!;
    expect(size.options).toEqual([
      { value: "small", label: "Small" },
      { value: "large", label: "Large" },
    ]);

    // A question without answers disappears; an answered one stays, flagged.
    const second = mergeFields(
      first.fields,
      [
        {
          id: size.id,
          type: "dropdown",
          label: "Size",
          required: true,
          options: [{ label: "Large" }, { label: "Small " }],
        },
      ],
      new Set([size.id]),
    );
    expect(second.fields).toHaveLength(1);
    expect(second.fields[0]!.options).toEqual([
      { value: "large", label: "Large" },
      { value: "small", label: "Small" },
    ]);
    const third = mergeFields(
      second.fields,
      [{ type: "short_text", label: "Name", required: false }],
      new Set([size.id]),
    );
    expect(third.fields.map((field) => [field.label, field.removed ?? false])).toEqual([
      ["Name", false],
      ["Size", true],
    ]);
    // New options never take the value of a removed one.
    const fourth = mergeFields(
      first.fields,
      [
        {
          id: size.id,
          type: "dropdown",
          label: "Size",
          required: true,
          options: [{ value: "medium", label: "Medium" }, { label: "Small!" }],
        },
      ],
      new Set([size.id]),
    );
    expect(fourth.fields[0]!.options).toEqual([
      { value: "medium", label: "Medium" },
      { value: "small-2", label: "Small!" },
      { value: "small", label: "Small", removed: true },
      { value: "large", label: "Large", removed: true },
    ]);
    expect(publicDescriptors(fourth.fields)[0]!.options).toEqual([
      { value: "medium", label: "Medium" },
      { value: "small-2", label: "Small!" },
    ]);
  });

  it("refuses type changes of answered questions", () => {
    const { fields } = mergeFields(
      [],
      [{ id: "n", type: "number", label: "Guests", required: false }],
      new Set(),
    );
    expect(
      mergeFields(fields, [{ id: "n", type: "short_text", label: "Guests", required: false }], new Set(["n"]))
        .errors,
    ).toEqual({
      "fields.0.type": [
        "People answered this question, so its type can't change. Add a new question instead.",
      ],
    });
    expect(
      mergeFields(fields, [{ id: "n", type: "short_text", label: "Guests", required: false }], new Set())
        .errors,
    ).toEqual({});
  });

  it("labels answers for webhooks, numbering repeated labels", () => {
    const { fields } = mergeFields(
      [],
      [
        { id: "a", type: "short_text", label: "Name", required: false },
        { id: "b", type: "short_text", label: "Name", required: false },
        {
          id: "c",
          type: "multiple_choice",
          label: "Days",
          required: false,
          options: [{ label: "Saturday" }],
        },
      ],
      new Set(),
    );
    expect(answersByLabel(fields, { a: "Ada", b: "Grace", c: ["saturday"] })).toEqual({
      Name: "Ada",
      "Name (2)": "Grace",
      Days: ["Saturday"],
    });
  });

  it("replaces the frame-ancestors directive of a policy", () => {
    expect(withFrameAncestors("default-src 'self'; frame-ancestors 'none'; base-uri 'self'", "*")).toBe(
      "default-src 'self'; base-uri 'self'; frame-ancestors *",
    );
    expect(withFrameAncestors("default-src 'self'", "*")).toBe("default-src 'self'; frame-ancestors *");
  });
});
