import { z } from "zod";

export const MODULE_NAMES = ["events", "mailings", "automation", "deals"] as const;
export type ModuleName = (typeof MODULE_NAMES)[number];

export const moduleSettingsSchema = z.record(z.enum(MODULE_NAMES), z.boolean());
export type ModuleSettings = z.infer<typeof moduleSettingsSchema>;
export const moduleParams = z.object({ name: z.enum(MODULE_NAMES) });
export const moduleChange = z.strictObject({ enabled: z.boolean() });
