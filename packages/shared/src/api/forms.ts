import { z } from "zod";
import { ACCESS_LEVELS } from "../roles";
import { LOCALES } from "../locales";
import type { CustomFieldType } from "../custom-fields";
import { listResponseSchema } from "./common";
import { refSchema } from "./records";

/**
 * Forms: questions people answer on a public page. Each answer is stored
 * with the submission, keyed by the question's field id. In contact mode a
 * submission also creates a contact, or links the contact that already has
 * the email address (an "unverified match": the contact is never changed).
 */

export const FORM_FIELD_TYPES = [
  "short_text",
  "long_text",
  "email",
  "phone",
  "number",
  "date",
  "single_choice",
  "multiple_choice",
  "dropdown",
  "checkbox",
] as const;
export type FormFieldType = (typeof FORM_FIELD_TYPES)[number];

/** Types whose answers are option values. */
export const CHOICE_FIELD_TYPES = ["single_choice", "multiple_choice", "dropdown"] as const;
export function isChoiceType(type: string): boolean {
  return (CHOICE_FIELD_TYPES as readonly string[]).includes(type);
}

export const FORM_STATUSES = ["draft", "published", "closed"] as const;
export type FormStatus = (typeof FORM_STATUSES)[number];

/** `none` stores answers only; `contact` also creates or links a contact. */
export const FORM_CONTACT_MODES = ["none", "contact"] as const;
export type FormContactMode = (typeof FORM_CONTACT_MODES)[number];

/** How a submission relates to its contact. `matched`: an existing contact, linked by an unproven address. */
export const CONTACT_OUTCOMES = ["created", "matched"] as const;
export type ContactOutcome = (typeof CONTACT_OUTCOMES)[number];

export const MAX_FORM_FIELDS = 100;
export const MAX_FIELD_OPTIONS = 100;

/** Field ids: stable keys of answers. Letters, digits, - and _; not starting with _ (reserved). */
export const formFieldIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/, "Use letters, digits, - and _ only (at most 64)");

/** Option values: permanent keys of choice answers. */
export const formOptionValueSchema = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .regex(/^[a-z0-9][a-z0-9_-]*$/i, "Use letters, digits, - and _ only");

/** Address of a form's public page: lowercase words joined by single hyphens. */
export const formSlugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(1, "Enter an address")
  .max(80)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "Use lowercase letters, digits and single hyphens");

export const formFieldOptionSchema = z
  .object({
    value: z.string(),
    label: z.string(),
    /** Removed from the question; kept so earlier answers keep their label. */
    removed: z.boolean(),
  })
  .meta({ id: "FormFieldOption" });
export type FormFieldOption = z.infer<typeof formFieldOptionSchema>;

export const formFieldSchema = z
  .object({
    id: z.string(),
    type: z.enum(FORM_FIELD_TYPES),
    label: z.string(),
    description: z.string().nullable(),
    required: z.boolean(),
    /** Choices of single_choice, multiple_choice and dropdown questions; empty for the others. */
    options: z.array(formFieldOptionSchema),
  })
  .meta({ id: "FormField" });
export type FormField = z.infer<typeof formFieldSchema>;

/** A question as clients send it. Without `id` (or option `value`) the server assigns one. */
export const formFieldInputSchema = z
  .object({
    id: formFieldIdSchema.optional(),
    type: z.enum(FORM_FIELD_TYPES),
    label: z.string().trim().min(1, "Enter a question").max(500),
    description: z.string().trim().max(2000).nullable().optional(),
    required: z.boolean().default(false),
    options: z
      .array(
        z.object({
          value: formOptionValueSchema.optional(),
          label: z.string().trim().min(1, "Enter a label").max(200),
        }),
      )
      .max(MAX_FIELD_OPTIONS)
      .optional(),
  })
  .meta({ id: "FormFieldInput" });
export type FormFieldInput = z.input<typeof formFieldInputSchema>;

// ── Contact mapping ──────────────────────────────────────────────────────

/** Contact columns a form can fill. Custom fields are `custom.<key>`. */
export const CONTACT_CORE_TARGETS = ["email", "firstName", "lastName", "phone", "jobTitle"] as const;
export type ContactCoreTarget = (typeof CONTACT_CORE_TARGETS)[number];

/** Question types that may fill each contact column. */
export const CORE_TARGET_FIELD_TYPES: Record<ContactCoreTarget, readonly FormFieldType[]> = {
  email: ["email"],
  firstName: ["short_text"],
  lastName: ["short_text"],
  phone: ["phone", "short_text"],
  jobTitle: ["short_text"],
};

/** Question types that may fill a contact custom field of each type (others can't be filled). */
export const CUSTOM_TARGET_FIELD_TYPES: Partial<Record<CustomFieldType, readonly FormFieldType[]>> = {
  text: ["short_text", "email", "phone"],
  textarea: ["short_text", "long_text"],
  email: ["email"],
  phone: ["phone"],
  number: ["number"],
  currency: ["number"],
  date: ["date"],
  boolean: ["checkbox"],
};

export const CUSTOM_TARGET_PREFIX = "custom.";

function isCoreTarget(target: string): target is ContactCoreTarget {
  return (CONTACT_CORE_TARGETS as readonly string[]).includes(target);
}

/**
 * Whether a question of `fieldType` may fill `target`. `customTypes` maps
 * the keys of active contact custom fields to their types.
 */
export function canFillTarget(
  fieldType: FormFieldType,
  target: string,
  customTypes: ReadonlyMap<string, CustomFieldType>,
): boolean {
  if (isCoreTarget(target)) return CORE_TARGET_FIELD_TYPES[target].includes(fieldType);
  if (!target.startsWith(CUSTOM_TARGET_PREFIX)) return false;
  const type = customTypes.get(target.slice(CUSTOM_TARGET_PREFIX.length));
  return type !== undefined && (CUSTOM_TARGET_FIELD_TYPES[type] ?? []).includes(fieldType);
}

export type MappingIssueCode =
  | "unknown_field"
  | "unknown_target"
  | "incompatible"
  | "duplicate_target"
  | "email_missing"
  | "email_optional";

/** A problem with the contact mapping. `fieldId` is null for problems of the whole mapping. */
export type MappingIssue = { fieldId: string | null; code: MappingIssueCode };

/**
 * Problems of a contact mapping, shared by the server (which refuses them)
 * and the web app (which shows them while editing). In contact mode a
 * required email question must fill the contact's email; each target is
 * filled by at most one question of a compatible type.
 */
export function contactMappingIssues(
  input: {
    contactMode: FormContactMode;
    fields: readonly Pick<FormField, "id" | "type" | "required">[];
    mapping: Readonly<Record<string, string>>;
  },
  customTypes: ReadonlyMap<string, CustomFieldType>,
): MappingIssue[] {
  const issues: MappingIssue[] = [];
  const byId = new Map(input.fields.map((field) => [field.id, field]));
  const used = new Set<string>();
  for (const [fieldId, target] of Object.entries(input.mapping)) {
    const field = byId.get(fieldId);
    if (!field) {
      issues.push({ fieldId, code: "unknown_field" });
      continue;
    }
    if (!isCoreTarget(target) && !customTypes.has(target.slice(CUSTOM_TARGET_PREFIX.length))) {
      issues.push({ fieldId, code: "unknown_target" });
      continue;
    }
    if (!canFillTarget(field.type, target, customTypes)) {
      issues.push({ fieldId, code: "incompatible" });
      continue;
    }
    if (used.has(target)) issues.push({ fieldId, code: "duplicate_target" });
    used.add(target);
  }
  if (input.contactMode === "contact") {
    const emailField = Object.entries(input.mapping).find(([, target]) => target === "email")?.[0];
    const field = emailField ? byId.get(emailField) : undefined;
    if (!field) issues.push({ fieldId: null, code: "email_missing" });
    else if (!field.required) issues.push({ fieldId: field.id, code: "email_optional" });
  }
  return issues;
}

/** English messages of mapping problems (the API's field errors). */
export const MAPPING_ISSUE_MESSAGES: Record<MappingIssueCode, string> = {
  unknown_field: "This question doesn't exist",
  unknown_target: "Choose a contact field",
  incompatible: "This question can't fill that contact field",
  duplicate_target: "Another question already fills that contact field",
  email_missing: "Choose the question that fills the contact's email",
  email_optional: "The question that fills the contact's email must be required",
};

// ── Forms ────────────────────────────────────────────────────────────────

const formBaseSchema = z.object({
  id: z.uuid(),
  title: z.string(),
  description: z.string().nullable(),
  slug: z.string(),
  status: z.enum(FORM_STATUSES),
  /** Language of the public page when neither the link nor the browser decides. */
  locale: z.enum(LOCALES),
  contactMode: z.enum(FORM_CONTACT_MODES),
  captcha: z.boolean(),
  owner: refSchema.nullable(),
  team: refSchema.nullable(),
  access: z.enum(ACCESS_LEVELS),
  submissionCount: z.number().int(),
  lastSubmissionAt: z.iso.datetime().nullable(),
  /** The public page (also for drafts, where it answers "not found" until published). */
  publicUrl: z.string(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});

export const formSummarySchema = formBaseSchema.meta({ id: "FormSummary" });
export type FormSummary = z.infer<typeof formSummarySchema>;

export const formSchema = formBaseSchema
  .extend({
    /** The questions, in order. */
    fields: z.array(formFieldSchema),
    /** Questions removed after people answered them: their answers stay readable. */
    removedFields: z.array(formFieldSchema),
    /** Contact field per field id: `email`, `firstName`, `lastName`, `phone`, `jobTitle` or `custom.<key>`. */
    contactMapping: z.record(z.string(), z.string()),
    /** Tags added to contacts created by this form. */
    contactTags: z.array(z.string()),
    /** Shown after sending; a default thank-you when null. */
    successMessage: z.string().nullable(),
  })
  .meta({ id: "Form" });
export type Form = z.infer<typeof formSchema>;

export const formListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
  /** Searches title and address. */
  q: z.string().trim().max(200).optional(),
  status: z.enum(FORM_STATUSES).optional(),
});
export type FormListQuery = z.infer<typeof formListQuerySchema>;

export const formListSchema = listResponseSchema(formSummarySchema).meta({ id: "FormList" });
export type FormList = z.infer<typeof formListSchema>;

export const formCreateSchema = z
  .object({
    title: z.string().trim().min(1, "Enter a title").max(200),
    description: z.string().trim().max(5000).nullable().optional(),
    /** Derived from the title when omitted. Unique among forms that are not deleted. */
    slug: formSlugSchema.optional(),
    locale: z.enum(LOCALES).optional(),
    fields: z.array(formFieldInputSchema).max(MAX_FORM_FIELDS).optional(),
    contactMode: z.enum(FORM_CONTACT_MODES).optional(),
    contactMapping: z.record(z.string().max(64), z.string().max(100)).optional(),
    contactTags: z.array(z.string().trim().min(1).max(100)).max(50).optional(),
    captcha: z.boolean().optional(),
    successMessage: z.string().trim().max(2000).nullable().optional(),
    /** Default: the person creating the form. */
    ownerId: z.uuid().nullable().optional(),
    teamId: z.uuid().nullable().optional(),
  })
  .meta({ id: "FormCreate" });
export type FormCreate = z.input<typeof formCreateSchema>;

/**
 * Changes to a form. `fields` replaces the questions: send every question
 * that stays, with its id. Questions left out are removed; their earlier
 * answers stay readable (`removedFields`). A question with answers keeps its type.
 */
export const formPatchSchema = formCreateSchema.partial().meta({ id: "FormPatch" });
export type FormPatch = z.input<typeof formPatchSchema>;

// ── Submissions ──────────────────────────────────────────────────────────

/** One answer: text, a number, yes/no, or the chosen option values. */
export const formAnswerValueSchema = z.union([z.string(), z.number(), z.boolean(), z.array(z.string())]);
export type FormAnswerValue = z.infer<typeof formAnswerValueSchema>;

export const formSubmissionSchema = z
  .object({
    id: z.uuid(),
    formId: z.uuid(),
    /** Answers keyed by field id (questions left empty are missing). */
    answers: z.record(z.string(), formAnswerValueSchema),
    contactOutcome: z.enum(CONTACT_OUTCOMES).nullable(),
    /** The linked contact, when there is one and you can read it. */
    contact: refSchema.nullable(),
    /** Language the page was shown in. */
    locale: z.string(),
    createdAt: z.iso.datetime(),
  })
  .meta({ id: "FormSubmission" });
export type FormSubmission = z.infer<typeof formSubmissionSchema>;

export const formSubmissionDetailSchema = formSubmissionSchema
  .extend({
    form: refSchema,
    /** Every question the answers may refer to, removed ones included (flagged). */
    fields: z.array(formFieldSchema.extend({ removed: z.boolean() })),
  })
  .meta({ id: "FormSubmissionDetail" });
export type FormSubmissionDetail = z.infer<typeof formSubmissionDetailSchema>;

/** Filter by contact outcome; `none` = submissions without a contact. */
export const SUBMISSION_OUTCOME_FILTERS = ["created", "matched", "none"] as const;
export type SubmissionOutcomeFilter = (typeof SUBMISSION_OUTCOME_FILTERS)[number];

export const submissionListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(25),
  /** Searches the answers. */
  q: z.string().trim().max(200).optional(),
  outcome: z.enum(SUBMISSION_OUTCOME_FILTERS).optional(),
});
export type SubmissionListQuery = z.infer<typeof submissionListQuerySchema>;

export const submissionListSchema = listResponseSchema(formSubmissionSchema).meta({
  id: "FormSubmissionList",
});
export type SubmissionList = z.infer<typeof submissionListSchema>;

/** `GET /submissions?contactId=`: a contact's submissions across the forms you can read. */
export const contactSubmissionsQuerySchema = z.object({
  contactId: z.uuid(),
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});
export type ContactSubmissionsQuery = z.infer<typeof contactSubmissionsQuerySchema>;

export const contactSubmissionSchema = formSubmissionSchema
  .extend({ form: refSchema })
  .meta({ id: "ContactFormSubmission" });
export type ContactSubmission = z.infer<typeof contactSubmissionSchema>;

export const contactSubmissionListSchema = listResponseSchema(contactSubmissionSchema).meta({
  id: "ContactFormSubmissionList",
});
export type ContactSubmissionList = z.infer<typeof contactSubmissionListSchema>;

/** `POST /forms/{id}/submissions/export`: the same search and filter as the list. */
export const submissionExportSchema = z
  .object({
    q: z.string().trim().max(200).optional(),
    outcome: z.enum(SUBMISSION_OUTCOME_FILTERS).optional(),
  })
  .meta({ id: "FormSubmissionExport" });
export type SubmissionExport = z.infer<typeof submissionExportSchema>;

/** The `data` of `form.submission_created` webhook deliveries. */
export const formSubmissionEventSchema = z
  .object({
    id: z.uuid(),
    form: z.object({ id: z.uuid(), title: z.string(), slug: z.string() }),
    /** Answers keyed by field id. */
    answers: z.record(z.string(), formAnswerValueSchema),
    /** The same answers keyed by question label (repeated labels get " (2)", " (3)"…); choices as labels. */
    answersByLabel: z.record(z.string(), formAnswerValueSchema),
    contactId: z.uuid().nullable(),
    contactOutcome: z.enum(CONTACT_OUTCOMES).nullable(),
    locale: z.string(),
    createdAt: z.iso.datetime(),
  })
  .meta({ id: "FormSubmissionEvent" });
export type FormSubmissionEvent = z.infer<typeof formSubmissionEventSchema>;
