import { and, eq, sql } from "drizzle-orm";
import type { Db } from "../../db/client";
import { webhookDeliveries, webhookSubscriptions } from "../../db/schema";
import { decryptSecret, encryptSecret } from "../../core/crypto";
import { logger } from "../../logger";

/**
 * A webhook's URL is a secret (its path often holds a token): the column `url`
 * holds it encrypted, and only its server is shown. Up to 0.2.3 the column
 * held the URL itself. 0.2.3 refuses an encrypted one ("must start with
 * https://"), so it sends nothing anywhere after a rollback. Whatever is not
 * a URL is an encrypted one, in any format.
 */
const PLAIN = "^https?:";

/** The URL of a stored one, or null when it was encrypted with another ENCRYPTION_KEY. */
export function readUrl(stored: string): string | null {
  if (new RegExp(PLAIN, "i").test(stored)) return stored;
  try {
    return decryptSecret(stored);
  } catch {
    return null;
  }
}

/** All that is shown of a URL: its server, such as `https://hooks.example.org`. */
export function urlServer(url: string | null): string | null {
  const origin = URL.parse(url ?? "")?.origin ?? "null";
  return origin === "null" ? null : origin;
}

/**
 * How a receiver's answer can quote the secret part of its URL, longest first:
 * the path and the query, and a long segment or value on its own (`Cannot POST
 * /hooks/…`, `Unknown webhook …`, `Invalid token …`).
 */
export function quotedParts(url: string): string[] {
  const parsed = URL.parse(url);
  if (!parsed) return [];
  const { pathname, search, searchParams } = parsed;
  const values = [
    ...pathname.split("/"),
    ...search
      .slice(1)
      .split("&")
      .map((pair) => pair.slice(pair.indexOf("=") + 1)),
    ...searchParams.values(),
  ].filter((value) => value.length >= 8);
  const parts = [pathname + search, pathname, search, ...values];
  for (const part of [...parts]) {
    try {
      parts.push(decodeURIComponent(part));
    } catch {
      // Not encoded text: only as it is.
    }
  }
  // PostgreSQL takes no NUL (a URL with %00), and no stored answer holds one.
  return [...new Set(parts)]
    .filter((part) => part.length > 1 && !part.includes("\0"))
    .sort((a, b) => b.length - a.length);
}

/**
 * Encrypts the URLs that 0.2.3 and earlier stored, and removes them from the
 * answers it stored; the worker does it when it starts.
 */
export async function sealWebhookUrls(db: Db): Promise<void> {
  const count = await db.transaction(async (tx) => {
    const rows = await tx
      .select({ id: webhookSubscriptions.id, url: webhookSubscriptions.url })
      .from(webhookSubscriptions)
      .where(sql`${webhookSubscriptions.url} ~* ${PLAIN}`)
      .for("update");
    for (const { id, url } of rows) {
      await tx
        .update(webhookSubscriptions)
        .set({ url: encryptSecret(url) })
        .where(eq(webhookSubscriptions.id, id));
      for (const part of quotedParts(url)) {
        const { responseBody, subscriptionId } = webhookDeliveries;
        await tx
          .update(webhookDeliveries)
          .set({ responseBody: sql`replace(${responseBody}, ${part}, '***')` })
          .where(and(eq(subscriptionId, id), sql`position(${part} in ${responseBody}) > 0`));
      }
    }
    return rows.length;
  });
  if (count > 0) logger.info({ count }, "webhook URLs encrypted");
}
