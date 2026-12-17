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
  reason: z.enum(["ambiguous", "invalid", "missingCompany", "deleted"]),
  candidates: z.array(z.uuid()),
  fields: z.array(z.string()),
});
export type HubSpotIssue = z.infer<typeof hubSpotIssueSchema>;
export const hubSpotStage = ["companies", "contacts", "completed", "failed", "stopped"] as const;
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
});
export type HubSpotRun = z.infer<typeof hubSpotRunSchema>;
export const hubSpotPageSize = 25;
export const hubSpotPageSchema = z.object({ page: z.coerce.number().int().min(1).max(1_000_000).default(1) });
