import { retentionDays } from "@crm/shared/api/settings";
import { inArray } from "drizzle-orm";
import { z } from "zod";
import { LOCALES } from "@crm/shared/locales";
import type { DbOrTx } from "../db/client";
import { settings } from "../db/schema";
import { config } from "../config";

/**
 * Organization settings: one typed entry per key with a default. Read them
 * through `getSettings`; administrators change them in Admin → Settings.
 */
export const SETTINGS = {
  deletedContactDays: { schema: retentionDays, default: () => 0 },
  submissionDays: { schema: retentionDays, default: () => 0 },
  loggedEmailDays: { schema: retentionDays, default: () => 0 },
  organizationName: { schema: z.string().trim().min(1).max(200), default: () => config().APP_NAME },
  defaultCurrency: { schema: z.string().regex(/^[A-Z]{3}$/), default: () => "EUR" },
  defaultTimeZone: { schema: z.string().min(1).max(100), default: () => config().DEFAULT_TIME_ZONE },
  defaultLocale: { schema: z.enum(LOCALES), default: () => config().DEFAULT_LOCALE },
  /** HTML signature appended to emails sent from the CRM. */
  emailSignatureHtml: { schema: z.string().max(20_000), default: () => "" },
  /** Brand colour of public pages and emails, as #rrggbb. */
  brandColor: { schema: z.string().regex(/^#[0-9a-fA-F]{6}$/), default: () => "#2563eb" },
  logoUrl: { schema: z.url().or(z.literal("")), default: () => "" },
  privacyPolicyUrl: { schema: z.url().or(z.literal("")), default: () => "" },
  /** Create contacts for unknown recipients of logged emails. */
  createContactsFromEmail: { schema: z.boolean(), default: () => true },
  /** People who sign in with a password must set up two-factor authentication. */
  requireTwoFactor: { schema: z.boolean(), default: () => false },
} as const;

export type SettingKey = keyof typeof SETTINGS;
export type Settings = { [K in SettingKey]: z.infer<(typeof SETTINGS)[K]["schema"]> };

export async function getSettings(db: DbOrTx): Promise<Settings> {
  const rows = await db.select().from(settings);
  const stored = new Map(rows.map((row) => [row.key, row.value]));
  const result: Record<string, unknown> = {};
  for (const [key, definition] of Object.entries(SETTINGS)) {
    const parsed = definition.schema.safeParse(stored.get(key));
    result[key] = parsed.success ? parsed.data : definition.default();
  }
  return result as Settings;
}

export async function getSetting<K extends SettingKey>(db: DbOrTx, key: K): Promise<Settings[K]> {
  const [row] = await db
    .select()
    .from(settings)
    .where(inArray(settings.key, [key]));
  const parsed = SETTINGS[key].schema.safeParse(row?.value);
  return (parsed.success ? parsed.data : SETTINGS[key].default()) as Settings[K];
}
