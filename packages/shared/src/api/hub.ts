import { z } from "zod";

export const hubLookupSchema = z.strictObject({
  query: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .refine((value) => !value.includes("\0")),
});
export const hubResultsSchema = z.object({
  contacts: z.array(z.object({ id: z.uuid(), name: z.string() })).max(10),
});
export const hubConsentSchema = z.object({
  hubOrigin: z.url(),
  followUps: z.boolean(),
  crmOrigin: z.url(),
  account: z.object({ name: z.string(), email: z.string() }),
  proof: z.string(),
});
export const hubDecisionSchema = z.strictObject({
  proof: z.string().min(1).max(200),
  approve: z.boolean(),
  followUps: z.boolean().optional(),
});
export const hubRedirectSchema = z.object({ redirect: z.url() });
export const hubConnectionsSchema = z.object({
  items: z.array(
    z.object({
      id: z.uuid(),
      hubOrigin: z.url(),
      followUps: z.boolean(),
      createdAt: z.iso.datetime(),
      expiresAt: z.iso.datetime(),
    }),
  ),
});

export type HubConsent = z.infer<typeof hubConsentSchema>;
export type HubDecision = z.infer<typeof hubDecisionSchema>;
export type HubRedirect = z.infer<typeof hubRedirectSchema>;
export type HubConnections = z.infer<typeof hubConnectionsSchema>;
