import { z } from "zod";

export const SEARCH_TYPES = ["contact", "organization", "deal", "event", "meeting", "segment"] as const;
export type SearchType = (typeof SEARCH_TYPES)[number];

export const searchResultSchema = z
  .object({
    type: z.enum(SEARCH_TYPES),
    id: z.uuid(),
    title: z.string(),
    subtitle: z.string().nullable(),
  })
  .meta({ id: "SearchResult" });
export type SearchResult = z.infer<typeof searchResultSchema>;

export const searchQuerySchema = z.object({
  q: z.string().trim().min(1).max(200),
  /** Comma-separated types; default: all. */
  types: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(30),
});

export const searchResponseSchema = z.object({ results: z.array(searchResultSchema) });
