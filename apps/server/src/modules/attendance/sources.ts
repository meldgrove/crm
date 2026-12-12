import { z } from "zod";
import { and, eq, sql } from "drizzle-orm";
import { decryptSecret } from "../../core/crypto";
import type { Db } from "../../db/client";
import { attendanceSources as sources, attendanceOccurrences as occurrences } from "../../db/schema";
import { postToTarget, resolveTarget } from "../webhooks/network";
import { observe } from "./evidence";
import { policy } from "./service";

export type Installation = typeof sources.$inferSelect;
export type Issue = NonNullable<Installation["issue"]>;
export class ImportFailure extends Error {
  constructor(readonly issue: Issue) {
    super("Attendance import incomplete");
  }
}
export const failure = (error: unknown): Issue =>
  error instanceof ImportFailure ? error.issue : "unavailable";

// Fixed Zoom hosts and a validated Event origin. Reuse the webhook client's
// DNS pinning, private-network exclusion, timeout and redirect refusal.
export async function readJson(url: URL, authorization: string, post = false): Promise<unknown> {
  const target = await resolveTarget(url.href, policy);
  const { body, status } = await postToTarget(
    target,
    { authorization, accept: "application/json" },
    post ? "" : null,
    { maxResponseBytes: 2 * 1024 * 1024 },
  );
  if (status === 401 || status === 403) throw new ImportFailure("credentials");
  if (status === 404) throw new ImportFailure("report");
  if (status !== 200) throw new ImportFailure("unavailable");
  return JSON.parse(body);
}
export type ReadJson = typeof readJson;
const changeSchema = z.object({
  cursor: z.string().regex(/^[0-9]{1,18}$/),
  revision: z.int().positive(),
  confirmed: z.boolean(),
  eventId: z.uuid(),
  occurrenceId: z.uuid(),
  participantRef: z.uuid(),
  occurredAt: z.iso.datetime({ offset: true }),
  email: z.email().max(320).nullish(),
});
const feed = z.object({ changes: z.array(changeSchema).max(100) });
export const retained = (date: Date) => date.getTime() >= Date.now() - 730 * 86400000;

export async function syncEvent(db: Db, read: ReadJson = readJson) {
  // Continue in the next worker tick if many pages accumulated during an outage.
  for (let page = 0; page < 20; page++) {
    const [source] = await db.select().from(sources).where(eq(sources.provider, "event"));
    if (!source) return;
    const current = and(
      eq(sources.id, source.id),
      eq(sources.version, source.version),
      eq(sources.cursor, source.cursor),
    );
    try {
      const url = new URL("/api/v1/attendance", source.account);
      url.searchParams.set("after", source.cursor);
      const { changes } = feed.parse(await read(url, "Bearer " + decryptSecret(source.secret)));
      const more = changes.length === 100;
      const applied = await db.transaction(async (tx) => {
        const [locked] = await tx.select().from(sources).where(current).for("update");
        if (!locked) return false;
        let cursor = source.cursor;
        for (const row of changes) {
          if (BigInt(row.cursor) <= BigInt(cursor)) throw new ImportFailure("report");
          cursor = row.cursor;
          const occurredAt = new Date(row.occurredAt);
          if (!retained(occurredAt)) continue;
          const sourceUrl = source.account + "/?event=" + row.eventId;
          const [o] = await tx
            .insert(occurrences)
            .values({ sourceId: source.id, ref: row.occurrenceId, occurredAt, sourceUrl })
            .onConflictDoUpdate({
              target: [occurrences.sourceId, occurrences.ref],
              set: { ref: row.occurrenceId },
            })
            .returning();
          if (o!.sourceUrl !== sourceUrl || o!.occurredAt.getTime() !== occurredAt.getTime())
            throw new ImportFailure("report");
          await observe(tx, o!, { ...row, email: row.email ?? null });
        }
        // During catch-up, hide the feed until all missed revocations are applied.
        await tx
          .update(sources)
          .set({
            cursor,
            checkedAt: more ? null : new Date(),
            issue: null,
            version: sql`${sources.version}+1`,
          })
          .where(current);
        return true;
      });
      if (!applied || !more) return;
    } catch (error) {
      await db
        .update(sources)
        .set({ issue: failure(error) })
        .where(current);
      return;
    }
  }
}
