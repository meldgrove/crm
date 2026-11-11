import { z } from "zod";
import { LOCALES } from "./locales";

export const DATE_FORMATS = ["iso", "day-first", "month-first"] as const;
export type DateFormat = (typeof DATE_FORMATS)[number];
export const NUMBER_FORMATS = ["1,234.56", "1.234,56", "1 234,56"] as const;
export type NumberFormat = (typeof NUMBER_FORMATS)[number];
export const THEMES = ["system", "light", "dark"] as const;
export type Theme = (typeof THEMES)[number];

/** Personal preferences. Every key falls back to its default on its own. */
export const preferencesSchema = z.object({
  locale: z.enum(LOCALES).optional(),
  timeZone: z.string().min(1).max(100).optional(),
  dateFormat: z.enum(DATE_FORMATS).optional(),
  numberFormat: z.enum(NUMBER_FORMATS).optional(),
  theme: z.enum(THEMES).optional(),
});
export type Preferences = z.infer<typeof preferencesSchema>;
export type ResolvedPreferences = Required<Preferences>;

export function resolvePreferences(
  stored: unknown,
  defaults: { locale: ResolvedPreferences["locale"]; timeZone: string },
): ResolvedPreferences {
  const parsed = preferencesSchema.safeParse(stored);
  const value = parsed.success ? parsed.data : {};
  return {
    locale: value.locale ?? defaults.locale,
    timeZone: value.timeZone ?? defaults.timeZone,
    dateFormat: value.dateFormat ?? "iso",
    numberFormat: value.numberFormat ?? "1,234.56",
    theme: value.theme ?? "system",
  };
}
