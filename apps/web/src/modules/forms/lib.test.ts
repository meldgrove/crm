import { describe, expect, it } from "vitest";
import type { FormField } from "@crm/shared/api/forms";
import { translate } from "@/i18n";
import { field } from "@/components/records/test-utils";
import { messages } from "./messages";
import {
  answerText,
  contactTargets,
  draftFromForm,
  embedSnippet,
  fieldProblems,
  newField,
  newOption,
  pruneMapping,
  publicBase,
  toInputs,
  withType,
} from "./lib";
import { newFormBody } from "./new-form-page";
import { settingsPatch } from "./components/settings-tab";

const t = translate(messages, "en");

const CHOICE: FormField = {
  id: "topic",
  type: "single_choice",
  label: "Topic",
  description: null,
  required: true,
  options: [
    { value: "garden", label: "Garden", removed: false },
    { value: "old", label: "Old option", removed: true },
  ],
};

describe("form builder helpers", () => {
  it("round-trips questions, dropping removed options and keeping values", () => {
    const draft = draftFromForm([CHOICE]);
    expect(draft[0]!.options.map((option) => option.label)).toEqual(["Garden"]);
    draft[0]!.options.push(newOption("  Repair  "));
    expect(toInputs(draft)).toEqual([
      {
        id: "topic",
        type: "single_choice",
        label: "Topic",
        description: null,
        required: true,
        options: [{ value: "garden", label: "Garden" }, { label: "Repair" }],
      },
    ]);
  });

  it("starts choice questions with two options and keeps them between choice types", () => {
    const dropdown = newField("dropdown", t);
    expect(dropdown.options.map((option) => option.label)).toEqual(["Option 1", "Option 2"]);
    expect(dropdown.id).toMatch(/^[a-f0-9]{12}$/);
    const radio = withType(dropdown, "single_choice", t);
    expect(radio.options).toBe(dropdown.options);
    expect(withType(radio, "short_text", t).options).toEqual([]);
    expect(toInputs([withType(radio, "short_text", t)])[0]).not.toHaveProperty("options");
  });

  it("finds questions that can't be saved", () => {
    const question = newField("multiple_choice", t, "Days");
    expect(fieldProblems(question, t)).toEqual({});
    expect(fieldProblems({ ...question, label: " " }, t).label).toBe("Enter a question");
    expect(fieldProblems({ ...question, options: [] }, t).options).toBe("Add at least one option");
    const repeated = [newOption("Sat"), newOption("sat ")];
    expect(fieldProblems({ ...question, options: repeated }, t)).toEqual({
      options: "Each option needs a different label",
      optionKeys: repeated.map((option) => option.key),
    });
    expect(fieldProblems({ ...question, options: [newOption("")] }, t).options).toBe(
      "Every option needs a label",
    );
  });

  it("formats answers", () => {
    expect(answerText(CHOICE, "old", t)).toBe("Old option");
    expect(answerText(CHOICE, "unknown", t)).toBe("unknown");
    expect(answerText({ ...CHOICE, type: "multiple_choice" }, ["garden", "old"], t)).toBe(
      "Garden, Old option",
    );
    expect(answerText(undefined, true, t)).toBe("Yes");
    expect(answerText(undefined, 1234.5, t, (value) => value.toFixed(2))).toBe("1234.50");
    expect(answerText(undefined, undefined, t)).toBe("");
  });

  it("lists contact targets and prunes mappings of removed questions", () => {
    const targets = contactTargets(
      [
        field({ key: "custom.size", kind: "number", label: "Household" }),
        field({ key: "custom.region", kind: "select", label: "Region" }),
        field({ key: "custom.gone", kind: "text", label: "Gone", archived: true }),
      ],
      t,
    );
    expect(targets.map((target) => target.label)).toEqual([
      "Email",
      "First name",
      "Last name",
      "Phone",
      "Job title",
      "Household",
    ]);
    expect(pruneMapping({ a: "email", b: "firstName" }, [{ id: "a" }])).toEqual({ a: "email" });
  });

  it("builds the embed snippet and the public base", () => {
    expect(embedSnippet("https://crm.example.org/public/forms/survey", 'Say "hi" & <go>')).toBe(
      '<iframe src="https://crm.example.org/public/forms/survey?embed=1" title="Say &quot;hi&quot; &amp; &lt;go>" width="100%" height="760" style="border:0;max-width:760px" loading="lazy"></iframe>',
    );
    expect(publicBase("https://crm.example.org/public/forms/survey", "survey")).toBe(
      "https://crm.example.org/public/forms/",
    );
  });

  it("starts contact forms with mapped name and email questions", () => {
    const body = newFormBody(
      { title: " Sign-up ", description: "", locale: "de", contactMode: "contact" },
      t,
    );
    expect(body).toMatchObject({ title: "Sign-up", description: null, locale: "de", contactMode: "contact" });
    const [first, last, email] = body.fields!;
    expect(body.contactMapping).toEqual({
      [email!.id!]: "email",
      [first!.id!]: "firstName",
      [last!.id!]: "lastName",
    });
    expect(email).toMatchObject({ type: "email", required: true });
    expect(
      newFormBody({ title: "X", description: "", locale: "en", contactMode: "none" }, t).fields,
    ).toBeUndefined();
  });

  it("sends only changed settings", () => {
    const before = {
      title: "Survey",
      description: "",
      slug: "survey",
      locale: "en" as const,
      successMessage: "",
      captcha: true,
      contactMode: "none" as const,
      contactMapping: {},
      contactTags: [],
      owner: { id: "u1", label: "Olga" },
      team: null,
    };
    expect(settingsPatch(before, before)).toEqual({});
    expect(
      settingsPatch(before, {
        ...before,
        title: " Survey 2 ",
        successMessage: "  ",
        captcha: false,
        owner: null,
        team: { id: "t1", label: "Garden" },
      }),
    ).toEqual({ title: "Survey 2", captcha: false, ownerId: null, teamId: "t1" });
  });
});
