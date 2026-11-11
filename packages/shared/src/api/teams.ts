import { z } from "zod";
import { ROLES, TEAM_ROLES } from "../roles";

export const teamListQuerySchema = z.object({
  /** `false` lists only active teams, `true` only archived ones. Default: both. */
  archived: z.enum(["true", "false"]).optional(),
});

export const teamSchema = z
  .object({
    id: z.uuid(),
    name: z.string(),
    description: z.string().nullable(),
    color: z.string().nullable(),
    archived: z.boolean(),
    archivedAt: z.string().nullable(),
    memberCount: z.number().int(),
  })
  .meta({ id: "Team" });
export type Team = z.infer<typeof teamSchema>;

export const teamMemberSchema = z.object({
  userId: z.uuid(),
  name: z.string(),
  email: z.string(),
  /** Role in the team. */
  role: z.enum(TEAM_ROLES),
  /** Role in the organization. */
  userRole: z.enum(ROLES),
  isActive: z.boolean(),
  joinedAt: z.string(),
});
export type TeamMember = z.infer<typeof teamMemberSchema>;

export const teamDetailSchema = teamSchema
  .extend({ members: z.array(teamMemberSchema), createdAt: z.string(), updatedAt: z.string() })
  .meta({ id: "TeamDetail" });
export type TeamDetail = z.infer<typeof teamDetailSchema>;

export const teamListSchema = z.object({ items: z.array(teamSchema) });

export const TEAM_COLORS = ["gray", "blue", "green", "amber", "red", "purple", "pink", "teal"] as const;

const colorSchema = z.enum(TEAM_COLORS).nullable();

export const createTeamSchema = z.object({
  name: z.string().trim().min(1).max(100),
  description: z.string().trim().max(2000).nullable().optional(),
  color: colorSchema.optional(),
});
export type CreateTeam = z.infer<typeof createTeamSchema>;

export const updateTeamSchema = createTeamSchema.partial();
export type UpdateTeam = z.infer<typeof updateTeamSchema>;

export const teamMemberParamSchema = z.object({ id: z.uuid(), userId: z.uuid() });

export const setTeamMemberSchema = z.object({ role: z.enum(TEAM_ROLES).default("member") });
export type SetTeamMember = z.input<typeof setTeamMemberSchema>;
