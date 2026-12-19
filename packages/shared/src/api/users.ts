import { z } from "zod";
import { ROLES, TEAM_ROLES } from "../roles";

/** `invited`: active, never signed in, with an open invitation. */
export const USER_STATUSES = ["active", "inactive", "invited"] as const;
export type UserStatus = (typeof USER_STATUSES)[number];

/** How long an invitation link stays valid. */
export const INVITATION_TTL_DAYS = 7;

export const userListQuerySchema = z.object({
  q: z.string().trim().max(200).optional(),
  role: z.enum(ROLES).optional(),
  status: z.enum(USER_STATUSES).optional(),
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
});
export type UserListQuery = z.infer<typeof userListQuerySchema>;

export const userTeamSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  role: z.enum(TEAM_ROLES),
  archived: z.boolean(),
});

/** A person as administrators see them. */
export const userSchema = z
  .object({
    id: z.uuid(),
    name: z.string(),
    email: z.string(),
    role: z.enum(ROLES),
    isActive: z.boolean(),
    status: z.enum(USER_STATUSES),
    teams: z.array(userTeamSchema),
    lastLoginAt: z.string().nullable(),
    createdAt: z.string(),
    twoFactorEnabled: z.boolean(),
    hasPassword: z.boolean(),
    /** Signed in through single sign-on at least once (linked account). */
    hasSso: z.boolean(),
    passkeyCount: z.number().int(),
    activeSessions: z.number().int(),
    /** The newest invitation that is neither accepted nor revoked. */
    invitation: z
      .object({
        sentAt: z.string(),
        expiresAt: z.string(),
        expired: z.boolean(),
      })
      .nullable(),
  })
  .meta({ id: "User" });
export type User = z.infer<typeof userSchema>;

export const userListSchema = z.object({
  items: z.array(userSchema),
  total: z.number().int(),
  page: z.number().int(),
  pageSize: z.number().int(),
});
export type UserList = z.infer<typeof userListSchema>;

export const membershipInputSchema = z.object({
  id: z.uuid(),
  /** Team lead (manages the team's records). */
  lead: z.boolean().default(false),
});
export type MembershipInput = z.input<typeof membershipInputSchema>;

export const onboardingSchema = z.object({
  branding: z.boolean(),
  email: z.boolean(),
  teams: z.boolean(),
  staff: z.boolean(),
  imports: z.boolean(),
  provider: z.object({ revision: z.uuid(), issuer: z.string(), clientId: z.string() }).nullable(),
});
export type Onboarding = z.infer<typeof onboardingSchema>;

export const inviteUserSchema = z.object({
  identity: z
    .strictObject({ revision: z.uuid(), subject: z.string().regex(/^[\x21-\x7e]{1,255}$/) })
    .optional(),
  name: z.string().trim().min(1).max(200),
  email: z.email().max(320),
  role: z.enum(ROLES),
  teams: z.array(membershipInputSchema).max(100).default([]),
});
export type InviteUser = z.input<typeof inviteUserSchema>;

export const updateUserSchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  role: z.enum(ROLES).optional(),
  isActive: z.boolean().optional(),
  /** Replaces the memberships in active teams. Archived teams keep theirs. */
  teams: z.array(membershipInputSchema).max(100).optional(),
});
export type UpdateUser = z.input<typeof updateUserSchema>;

/** The invited person and the link (also emailed), for sharing it another way. */
export const invitationResultSchema = z.object({
  user: userSchema,
  invitationUrl: z.string(),
  expiresAt: z.string(),
});
export type InvitationResult = z.infer<typeof invitationResultSchema>;

export const revokeSessionsResultSchema = z.object({ revoked: z.number().int() });

/** Public: what the invitation page shows. */
export const invitationInfoSchema = z
  .object({
    name: z.string(),
    email: z.string(),
    organizationName: z.string(),
    /** Password sign-in is available (else single sign-on only). */
    passwordLogin: z.boolean(),
    sso: z.object({ enabled: z.boolean(), name: z.string() }),
    expiresAt: z.string(),
  })
  .meta({ id: "InvitationInfo" });
export type InvitationInfo = z.infer<typeof invitationInfoSchema>;

export const invitationTokenParamSchema = z.object({ token: z.string().min(10).max(200) });

export const acceptInvitationSchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  password: z.string().min(10).max(256),
});
export type AcceptInvitation = z.infer<typeof acceptInvitationSchema>;

export const acceptInvitationResultSchema = z.object({
  ok: z.literal(true),
  /** The account already uses two-factor: continue on the sign-in page's second step. */
  twoFactorRedirect: z.boolean(),
});
export type AcceptInvitationResult = z.infer<typeof acceptInvitationResultSchema>;
