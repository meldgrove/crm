import { z } from "zod";

export const privacyItemSchema = z.object({
  key: z.string(),
  kind: z.enum([
    "profile",
    "custom",
    "note",
    "call",
    "meeting",
    "submission",
    "unverified",
    "email",
    "mailing",
    "event",
    "affiliation",
  ]),
  at: z.string().nullable(),
  values: z.record(z.string(), z.unknown()),
});
export type PrivacyItem = z.infer<typeof privacyItemSchema>;

export const privacyPreviewSchema = z.object({
  revision: z.string(),
  items: z.array(privacyItemSchema),
  sharedEmails: z.number(),
  privateEmails: z.number(),
  activities: z.number(),
  links: z.number(),
  pendingMail: z.boolean(),
});
export type PrivacyPreview = z.infer<typeof privacyPreviewSchema>;

const reviewed = z.object({ revision: z.string().length(64) });
export const privacyExportSchema = reviewed.extend({ include: z.array(z.string().max(250)).min(1) });
export type PrivacyExport = z.infer<typeof privacyExportSchema>;
export const personalReportSchema = z.object({
  exportedAt: z.string(),
  entries: z.array(privacyItemSchema.omit({ key: true })),
});
export type PersonalReport = z.infer<typeof personalReportSchema>;
export const eraseSchema = reviewed.extend({
  action: z.enum(["delete", "anonymize"]),
  confirm: z.literal(true),
  verifiedSubmissions: z.array(z.uuid()).default([]),
});
export type EraseRequest = z.infer<typeof eraseSchema>;
export const totalsSchema = z.object({
  items: z.array(z.object({ year: z.number(), kind: z.string(), count: z.number() })),
});
export type AnonymousTotals = z.infer<typeof totalsSchema>;
