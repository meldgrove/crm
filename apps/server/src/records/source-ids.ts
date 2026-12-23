import { and, eq } from "drizzle-orm";
import type { DbOrTx } from "../db/client";
import { hubSpotLinks, importIdentities } from "../db/schema";

const HUBSPOT_OBJECTS = { contact: "contacts", organization: "companies" } as const;

/**
 * The IDs a record has in other systems (CSV sources, HubSpot) follow a merge
 * to the kept record, so later imports update that one. Several IDs of one
 * source can then lead to the same record. Restoring the merged record does
 * not bring them back.
 */
export async function moveSourceIds(
  tx: DbOrTx,
  type: keyof typeof HUBSPOT_OBJECTS,
  mergedId: string,
  keptId: string,
) {
  await tx
    .update(importIdentities)
    .set({ recordId: keptId })
    .where(and(eq(importIdentities.entityType, type), eq(importIdentities.recordId, mergedId)));
  await tx
    .update(hubSpotLinks)
    .set({ recordId: keptId })
    .where(and(eq(hubSpotLinks.object, HUBSPOT_OBJECTS[type]), eq(hubSpotLinks.recordId, mergedId)));
}
