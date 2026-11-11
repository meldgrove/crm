import { z } from "zod";
import { ACCESS_LEVELS } from "../roles";

/** `organization` is everyone in the organization (a team grant without team). */
export const SHARE_PRINCIPAL_TYPES = ["user", "team", "api_key", "organization"] as const;

export const shareGrantSchema = z
  .object({
    principalType: z.enum(SHARE_PRINCIPAL_TYPES),
    principalId: z.uuid().nullable(),
    label: z.string(),
    level: z.enum(ACCESS_LEVELS),
  })
  .meta({ id: "ShareGrant" });
export type ShareGrant = z.infer<typeof shareGrantSchema>;

export const sharingSchema = z
  .object({
    owner: z.object({ id: z.uuid(), label: z.string() }).nullable(),
    team: z.object({ id: z.uuid(), label: z.string() }).nullable(),
    grants: z.array(shareGrantSchema),
    /** The current principal may change the sharing (manage access). */
    canManage: z.boolean(),
  })
  .meta({ id: "Sharing" });
export type Sharing = z.infer<typeof sharingSchema>;

/** Replaces every grant of the record. */
export const sharingInputSchema = z.object({
  grants: z
    .array(
      z.object({
        principalType: z.enum(SHARE_PRINCIPAL_TYPES),
        principalId: z.uuid().nullable(),
        level: z.enum(ACCESS_LEVELS),
      }),
    )
    .max(200),
});
export type SharingInput = z.infer<typeof sharingInputSchema>;

/** People, teams and API keys to share with. */
export const sharePrincipalSchema = z.object({
  principalType: z.enum(["user", "team", "api_key"]),
  id: z.uuid(),
  label: z.string(),
  detail: z.string().nullable(),
});
export type SharePrincipal = z.infer<typeof sharePrincipalSchema>;

export const SHARE_PICKER_TYPES = ["user", "team", "api_key"] as const;

/** `GET /sharing/principals`: `types` is comma-separated (default: user,team). */
export const sharePrincipalsQuerySchema = z.object({
  q: z.string().trim().max(200).optional(),
  types: z.string().max(100).optional(),
});

/** Adds grants to each selected record the principal manages. */
export const bulkSharingInputSchema = z.object({
  ids: z.array(z.uuid()).min(1).max(1000),
  grants: sharingInputSchema.shape.grants.min(1),
});
export type BulkSharingInput = z.infer<typeof bulkSharingInputSchema>;
