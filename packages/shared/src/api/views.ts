import { z } from "zod";
import { filterStateSchema } from "../filters";
import { RECORD_TYPES } from "../entities";

export const viewColumnSchema = z.object({
  key: z.string().max(200),
  width: z.number().int().min(60).max(1000).optional(),
});
export const viewSortSchema = z.object({ field: z.string().max(200), direction: z.enum(["asc", "desc"]) });

/** A saved list configuration. Shared views are visible to everyone who can see the list. */
export const savedViewSchema = z
  .object({
    id: z.uuid(),
    entityType: z.enum(RECORD_TYPES),
    name: z.string(),
    filters: filterStateSchema,
    columns: z.array(viewColumnSchema),
    sort: viewSortSchema.nullable(),
    settings: z.record(z.string(), z.unknown()),
    isShared: z.boolean(),
    owner: z.object({ id: z.uuid(), label: z.string() }),
    /** The current person's default view for this list. */
    isDefault: z.boolean(),
    /** The current person may change or delete it (owner or administrator). */
    canEdit: z.boolean(),
    updatedAt: z.iso.datetime(),
  })
  .meta({ id: "SavedView" });
export type SavedView = z.infer<typeof savedViewSchema>;

const MAX_VIEW_SETTINGS = 10_000;

export const savedViewInputSchema = z.object({
  entityType: z.enum(RECORD_TYPES),
  name: z.string().trim().min(1).max(200),
  filters: filterStateSchema,
  columns: z.array(viewColumnSchema).max(100),
  sort: viewSortSchema.nullable(),
  // Everyone who opens the list loads every shared view.
  settings: z
    .record(z.string(), z.unknown())
    .refine((settings) => JSON.stringify(settings).length <= MAX_VIEW_SETTINGS, "The settings are too long")
    .optional(),
  isShared: z.boolean().optional(),
});
export type SavedViewInput = z.infer<typeof savedViewInputSchema>;
export const savedViewPatchSchema = savedViewInputSchema.omit({ entityType: true }).partial();

/** `GET /views?entityType=`: the person's own views and every shared view of the list. */
export const savedViewsQuerySchema = z.object({ entityType: z.enum(RECORD_TYPES) });
