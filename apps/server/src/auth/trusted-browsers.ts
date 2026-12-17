import { and, eq, like } from "drizzle-orm";
import type { DbOrTx } from "../db/client";
import { verifications } from "../db/schema";

/**
 * Ends "trust this browser" on every browser of a person: the next sign-in
 * asks for the second factor again. The authentication library keeps each
 * trusted browser as a verification and checks nothing else, so ending
 * sessions or resetting two-factor alone would leave a lost laptop trusted
 * for up to 30 days.
 */
export async function forgetTrustedBrowsers(db: DbOrTx, userId: string): Promise<void> {
  await db
    .delete(verifications)
    .where(and(eq(verifications.value, userId), like(verifications.identifier, "trust-device-%")));
}
