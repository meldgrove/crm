import type { Field, Answers } from "@crm/shared/api/events";

// Reject unknown keys, forged choices and fields of the wrong shape, even
// when the browser's required and maxlength checks have been bypassed.
export function validAnswers(fields: Field[], answers: Answers) {
  if (Object.keys(answers).some((id) => !fields.some((f) => f.id === id))) return false;
  return fields.every((f) => {
    const value = answers[f.id];
    if (value === undefined) return !f.required;
    if (f.type === "multiple") {
      return (
        Array.isArray(value) &&
        (!f.required || value.length > 0) &&
        new Set(value).size === value.length &&
        value.every((option) => f.options?.includes(option))
      );
    }
    if (typeof value !== "string") return false;
    if (!value) return !f.required;
    switch (f.type) {
      case "checkbox":
        return value === "yes";
      case "single":
        return f.options?.includes(value);
      case "text":
        return value.length <= 200 && !/[\r\n]/.test(value);
      case "textarea":
        return true;
    }
  });
}
