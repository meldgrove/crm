import type { AnswerValue, RegistrationFieldType } from "@crm/shared/api/events";
import type { eventRegistrationFields } from "../../db/schema";
import type { PublicFieldDescriptor, PublicFieldType, PublicFieldValues } from "../../public/fields";
import { validationError } from "../../http/errors";

/**
 * Registration questions: how they appear on the public form, how answers
 * are checked when staff or integrations write them, and how they read in
 * exports. Answers are stored by the question's permanent key.
 */

export type QuestionRow = typeof eventRegistrationFields.$inferSelect;
export type Answers = Record<string, AnswerValue>;

const PUBLIC_TYPES: Record<RegistrationFieldType, PublicFieldType> = {
  text: "text",
  textarea: "textarea",
  select: "select",
  multi_select: "checkboxes",
  checkbox: "checkbox",
  number: "number",
  phone: "phone",
};

/** Form names of questions; prefixed so they never collide with the built-in fields. */
export const questionName = (key: string) => `q_${key}`;

export function publicQuestionFields(questions: readonly QuestionRow[]): PublicFieldDescriptor[] {
  return questions.map((question) => ({
    name: questionName(question.key),
    type: PUBLIC_TYPES[question.type],
    label: question.label,
    required: question.isRequired,
    options:
      question.type === "select" || question.type === "multi_select"
        ? question.options.map((option) => ({ value: option.value, label: option.label }))
        : undefined,
  }));
}

/**
 * Parsed public values → answers. Empty answers are left out, or with
 * `clearEmpty` set to null (an edit that removes an earlier answer).
 */
export function answersFromPublic(
  questions: readonly QuestionRow[],
  values: PublicFieldValues,
  options: { clearEmpty?: boolean } = {},
): Answers {
  const answers: Answers = {};
  for (const question of questions) {
    const value = values[questionName(question.key)];
    const empty =
      value === undefined ||
      value === null ||
      value === "" ||
      (Array.isArray(value) && value.length === 0) ||
      (question.type === "checkbox" && value === false);
    if (empty) {
      if (options.clearEmpty) answers[question.key] = null;
      continue;
    }
    answers[question.key] = value;
  }
  return answers;
}

/** Stored answers → form values, to show a registrant what they answered. */
export function publicValuesFromAnswers(
  questions: readonly QuestionRow[],
  answers: Answers,
): PublicFieldValues {
  const values: PublicFieldValues = {};
  for (const question of questions) {
    const value = answers[question.key];
    values[questionName(question.key)] = typeof value === "number" ? String(value) : (value ?? null);
  }
  return values;
}

function checkValue(question: QuestionRow, value: AnswerValue): string | null {
  if (value === null) return null;
  const options = new Set(question.options.map((option) => option.value));
  switch (question.type) {
    case "text":
    case "phone":
      return typeof value === "string" && value.length <= 500 ? null : "Enter text of at most 500 characters";
    case "textarea":
      return typeof value === "string" && value.length <= 10_000
        ? null
        : "Enter text of at most 10,000 characters";
    case "number":
      return typeof value === "number" && Number.isFinite(value) ? null : "Enter a number";
    case "checkbox":
      return typeof value === "boolean" ? null : "Choose yes or no";
    case "select":
      return typeof value === "string" && options.has(value) ? null : "Choose one of the options";
    case "multi_select":
      return Array.isArray(value) && value.every((item) => options.has(item))
        ? null
        : "Choose from the options";
  }
}

/**
 * Staff and API answers: known questions only, values of the question's
 * type. Merges into `previous`; null removes an answer. Required questions
 * are not enforced here (staff may know less than the form asks).
 */
export function mergeAnswers(questions: readonly QuestionRow[], previous: Answers, input: Answers): Answers {
  const byKey = new Map(questions.map((question) => [question.key, question]));
  const errors: Record<string, string[]> = {};
  const merged: Answers = { ...previous };
  for (const [key, value] of Object.entries(input)) {
    const question = byKey.get(key);
    if (!question) {
      errors[`answers.${key}`] = ["Unknown question"];
      continue;
    }
    const problem = checkValue(question, value);
    if (problem) {
      errors[`answers.${key}`] = [problem];
      continue;
    }
    if (value === null || value === "" || (Array.isArray(value) && value.length === 0)) delete merged[key];
    else merged[key] = value;
  }
  if (Object.keys(errors).length > 0) throw validationError(errors);
  return merged;
}

/** An answer as text (exports): option labels, Yes/No, lists joined with "; ". */
export function answerText(question: QuestionRow, value: AnswerValue | undefined): string {
  if (value === undefined || value === null) return "";
  const label = (option: string) => question.options.find((item) => item.value === option)?.label ?? option;
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (Array.isArray(value)) return value.map(label).join("; ");
  if (question.type === "select" && typeof value === "string") return label(value);
  return String(value);
}
