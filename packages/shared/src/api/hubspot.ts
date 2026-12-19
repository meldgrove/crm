import { z } from "zod";

export const hubSpotObjects = ["companies", "contacts"] as const;
export type HubSpotObject = (typeof hubSpotObjects)[number];
export const hubSpotScopes = [
  "crm.objects.contacts.read",
  "crm.objects.companies.read",
  "crm.objects.owners.read",
  "crm.schemas.contacts.read",
  "crm.schemas.companies.read",
];
export const hubSpotConnectSchema = z.object({ token: z.string().trim().min(1).max(2048).regex(/^\S+$/) });
const property = z.object({ name: z.string(), label: z.string() });
export const hubSpotCatalogSchema = z.object({
  hubId: z.string(),
  companies: z.array(property),
  contacts: z.array(property),
});
export type HubSpotCatalog = z.infer<typeof hubSpotCatalogSchema>;

export const extraLimit = 100;
const selection = z.array(z.string().min(1).max(256)).max(extraLimit);
export const hubSpotStartSchema = hubSpotConnectSchema.extend({
  hubId: z.string().regex(/^\d+$/),
  companies: selection,
  contacts: selection,
});
export type HubSpotStart = z.infer<typeof hubSpotStartSchema>;

export const hubSpotIssueSchema = z.object({
  object: z.enum(hubSpotObjects),
  sourceId: z.string(),
  reason: z.enum(["ambiguous", "duplicate", "invalid", "missingCompany", "deleted"]),
  candidates: z.array(z.uuid()),
  fields: z.array(z.string()),
});
export type HubSpotIssue = z.infer<typeof hubSpotIssueSchema>;
export const hubSpotStage = ["companies", "contacts", "completed", "failed", "stopped"] as const;
const totals = z.object({
  created: z.int(),
  matched: z.int(),
  skipped: z.int(),
  duplicates: z.int(),
  suppressed: z.int(),
});
export const reconciliationSchema = z.object({ companies: totals, contacts: totals });
export type Reconciliation = z.infer<typeof reconciliationSchema>;

const preferenceSchema = z.object({
  property: z.string(),
  label: z.string(),
  optedOut: z.boolean().nullable(),
  history: z.array(z.object({ at: z.string(), optedOut: z.boolean().nullable() })),
});
export const hubSpotReceiptSchema = z.object({
  object: z.enum(hubSpotObjects),
  sourceId: z.string(),
  recordId: z.uuid().nullable(),
  outcome: z.enum(["created", "matched", "skipped"]),
  issue: hubSpotIssueSchema.nullable(),
  suppression: z.enum(["bounced", "unsubscribed"]).nullable(),
  preferences: z.array(preferenceSchema),
});
export type HubSpotReceipt = z.infer<typeof hubSpotReceiptSchema>;
export const hubSpotReportSchema = z.object({ rows: z.array(hubSpotReceiptSchema), more: z.boolean() });
export type HubSpotReport = z.infer<typeof hubSpotReportSchema>;
export const hubSpotRunSchema = z.object({
  id: z.uuid(),
  hubId: z.string(),
  started: z.iso.datetime(),
  stage: z.enum(hubSpotStage),
  /** The import is paused: the administrator's access can't be confirmed right now. */
  waitingSince: z.iso.datetime().nullable(),
  created: z.number(),
  matched: z.number(),
  review: z.number(),
  issues: z.array(hubSpotIssueSchema),
  reconciliation: reconciliationSchema.nullable(),
});
export type HubSpotRun = z.infer<typeof hubSpotRunSchema>;
export const hubSpotPageSize = 25;
export const hubSpotPageSchema = z.object({ page: z.coerce.number().int().min(1).max(1_000_000).default(1) });
