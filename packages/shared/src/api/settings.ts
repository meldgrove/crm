import { z } from "zod";
import { LOCALES } from "../locales";

/** Zero disables cleanup. No duration is chosen for the organization. */
export const retentionDays = z.number().int().min(0).max(36500);
export const retentionFields = {
  deletedContactDays: retentionDays,
  submissionDays: retentionDays,
  loggedEmailDays: retentionDays,
};
export const retentionKeys = Object.keys(retentionFields) as (keyof typeof retentionFields)[];

/**
 * Organization settings as the API returns them. The server's catalog
 * (apps/server/src/core/settings.ts) is authoritative; keys it adds later
 * appear here too (catch-all) until this contract names them.
 */
export const organizationSettingsSchema = z
  .object({
    organizationName: z.string(),
    defaultCurrency: z.string(),
    defaultTimeZone: z.string(),
    defaultLocale: z.enum(LOCALES),
    emailSignatureHtml: z.string(),
    brandColor: z.string(),
    logoUrl: z.string(),
    privacyPolicyUrl: z.string(),
    createContactsFromEmail: z.boolean(),
    /** People who sign in with a password must set up two-factor authentication. */
    requireTwoFactor: z.boolean(),
    ...retentionFields,
  })
  .catchall(z.unknown())
  .meta({ id: "OrganizationSettings" });
export type OrganizationSettings = z.infer<typeof organizationSettingsSchema>;

export const settingsResponseSchema = z.object({
  values: organizationSettingsSchema,
  /** The default of every key, for "reset to default". */
  defaults: z.record(z.string(), z.unknown()),
});
export type SettingsResponse = z.infer<typeof settingsResponseSchema>;

/** Partial update: only the given keys change. Each value is validated by the catalog. */
export const updateSettingsSchema = z
  .record(z.string().max(100), z.unknown())
  .refine((value) => Object.keys(value).length <= 100, "Too many keys");
export type UpdateSettings = Partial<OrganizationSettings>;

/** Client-side checks that mirror the catalog for the fields of the settings form. */
export const settingsFormSchema = z.object({
  organizationName: z.string().trim().min(1).max(200),
  defaultCurrency: z.string().regex(/^[A-Z]{3}$/, "Use a three-letter currency code, e.g. EUR"),
  defaultTimeZone: z.string().min(1).max(100),
  defaultLocale: z.enum(LOCALES),
  emailSignatureHtml: z.string().max(20_000),
  brandColor: z.string().regex(/^#[0-9a-fA-F]{6}$/, "Use a colour like #2563eb"),
  logoUrl: z.url().or(z.literal("")),
  privacyPolicyUrl: z.url().or(z.literal("")),
  createContactsFromEmail: z.boolean(),
  requireTwoFactor: z.boolean(),
  ...retentionFields,
});
