import { moduleSettingsSchema } from "./modules";
import { z } from "zod";
import { ROLES, TEAM_ROLES } from "../roles";
import { LOCALES } from "../locales";
import { preferencesSchema, DATE_FORMATS, NUMBER_FORMATS, THEMES } from "../preferences";

export const signOutEverywhereResultSchema = z.object({
  revoked: z.number().int(),
  url: z.string().optional(),
});
export type SignOutEverywhereResult = z.infer<typeof signOutEverywhereResultSchema>;

export const resolvedPreferencesSchema = z.object({
  locale: z.enum(LOCALES),
  timeZone: z.string(),
  dateFormat: z.enum(DATE_FORMATS),
  numberFormat: z.enum(NUMBER_FORMATS),
  theme: z.enum(THEMES),
});

/** The signed-in person, their teams and preferences, and organization basics. */
export const meSchema = z
  .object({
    user: z.object({
      id: z.uuid(),
      name: z.string(),
      email: z.string(),
      role: z.enum(ROLES),
      image: z.string().nullable(),
      twoFactorEnabled: z.boolean(),
    }),
    teams: z.array(z.object({ id: z.uuid(), name: z.string(), role: z.enum(TEAM_ROLES) })),
    preferences: resolvedPreferencesSchema,
    modules: moduleSettingsSchema.optional(),
    organization: z.object({
      name: z.string(),
      defaultCurrency: z.string(),
      defaultTimeZone: z.string(),
      defaultLocale: z.enum(LOCALES),
      brandColor: z.string(),
      logoUrl: z.string(),
    }),
    /** How the person signs in, and what the organization requires of them. */
    security: z.object({
      hasPassword: z.boolean(),
      hasSso: z.boolean(),
      oidc: z.enum(["local", "groups"]).optional(),
      /** The organization requires two-factor authentication and this person has not set it up yet. */
      twoFactorRequired: z.boolean(),
    }),
  })
  .meta({ id: "Me" });
export type Me = z.infer<typeof meSchema>;

export const updateMeSchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  preferences: preferencesSchema.optional(),
});
export type UpdateMe = z.infer<typeof updateMeSchema>;

/** One of the signed-in person's sessions (browsers and devices). */
export const sessionSchema = z.object({
  id: z.uuid(),
  userAgent: z.string().nullable(),
  ipAddress: z.string().nullable(),
  createdAt: z.string(),
  /** Last time the session was refreshed. */
  updatedAt: z.string(),
  expiresAt: z.string(),
  /** The session of this request. */
  current: z.boolean(),
});
export type AccountSession = z.infer<typeof sessionSchema>;

export const sessionListSchema = z.object({ items: z.array(sessionSchema) });
