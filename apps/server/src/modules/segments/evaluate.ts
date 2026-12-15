import { and, eq, inArray, sql, type SQL } from "drizzle-orm";
import { EMPTY_FILTER, type FilterState } from "@crm/shared/filters";
import { readableContact } from "../../access/contacts";
import type { Principal } from "../../auth/principal";
import type { DbOrTx } from "../../db/client";
import { contacts, segmentMembers, segments } from "../../db/schema";
import { filterCondition } from "../../records/listing";
import { AppError, fieldError, notFound } from "../../http/errors";

/**
 * How a segment selects contacts, as a SQL condition on the (unaliased)
 * `contacts` table: membership for static segments, the saved filter for
 * dynamic ones. Combine it with `visibleWhere(ctx, "contact", "read")` so
 * only contacts the principal can read count. Mailings use it for segment
 * audiences.
 *
 * A stored filter can stop working (a custom field was removed or changed
 * its type): evaluation then answers a readable 422, never a crash.
 */
export type SegmentRow = typeof segments.$inferSelect;

/** Inside a transaction `db` is the transaction: a second connection may never come free. */
export type EvaluationContext = { db: DbOrTx; principal: Principal };

/** A 422 that says what is wrong with a stored or submitted filter. */
export function segmentFilterError(reason: string) {
  return fieldError("filters", `This segment's filter can't be used: ${reason}`);
}

/**
 * The SQL condition of a contact filter (dynamic segments, filter audiences).
 * Undefined rules (an empty filter) match every contact. Throws a readable
 * 422 (field `filters`) for rules that don't fit their fields.
 */
export async function contactFilterCondition(
  ctx: EvaluationContext,
  filters: FilterState | null | undefined,
  describe: (reason: string) => AppError = (reason) => fieldError("filters", reason),
): Promise<SQL> {
  try {
    return (await filterCondition(ctx, "contact", filters ?? EMPTY_FILTER)) ?? sql`true`;
  } catch (error) {
    if (error instanceof AppError && error.status === 422) throw describe(error.message);
    throw error;
  }
}

/** The condition selecting a segment's contacts (on the unaliased `contacts` table). */
export async function segmentCondition(
  ctx: EvaluationContext,
  segment: Pick<SegmentRow, "id" | "type" | "filters">,
): Promise<SQL> {
  if (segment.type === "dynamic") {
    return contactFilterCondition(ctx, segment.filters, (reason) => segmentFilterError(reason));
  }
  return sql`exists (select 1 from ${segmentMembers} where ${segmentMembers.segmentId} = ${segment.id} and ${segmentMembers.contactId} = ${contacts.id})`;
}

/** Loads an active segment row (no access check), or throws 404. */
export async function loadSegmentRow(db: DbOrTx, id: string): Promise<SegmentRow> {
  const [row] = await db.select().from(segments).where(eq(segments.id, id));
  if (!row || row.deletedAt) throw notFound();
  return row;
}

const DATA_ERROR_CODES = new Set(["42804", "42883", "42846"]);

function databaseCode(error: unknown): string | undefined {
  for (let current: unknown = error, depth = 0; current && depth < 4; depth++) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === "string" && /^[0-9A-Z]{5}$/.test(code)) return code;
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}

/**
 * Runs a query that evaluates a filter. Stored values that don't fit a rule
 * any more (a field changed its type) make PostgreSQL raise a data error;
 * that becomes a readable 422 instead of a server error.
 */
export async function evaluating<T>(run: () => Promise<T>, describe = segmentFilterError): Promise<T> {
  try {
    return await run();
  } catch (error) {
    const code = databaseCode(error);
    if (code && (code.startsWith("22") || DATA_ERROR_CODES.has(code))) {
      throw describe("some contacts hold values that don't fit its rules any more");
    }
    throw error;
  }
}

/** Active contacts in a segment, counted without access limits (the stored member count). */
export async function countAllMembers(
  ctx: EvaluationContext,
  segment: Pick<SegmentRow, "id" | "type" | "filters">,
): Promise<number> {
  const condition = await segmentCondition(ctx, segment);
  const [row] = await evaluating(() =>
    ctx.db
      .select({ count: sql<number>`count(*)::int` })
      .from(contacts)
      .where(and(sql`${contacts.deletedAt} is null`, condition)),
  );
  return Number(row?.count ?? 0);
}

/** Dynamic segments counted at the same time: a list stays fast and leaves connections to others. */
const COUNTED_AT_ONCE = 4;

/**
 * The contacts of each segment the principal can read, by segment id. Dynamic
 * segments whose filter can't be evaluated are missing. A total of all
 * contacts would tell people about contacts they can't read: whoever chooses
 * the conditions could rebuild hidden fields from it.
 */
export async function countReadableMembers(
  ctx: EvaluationContext,
  rows: readonly Pick<SegmentRow, "id" | "type" | "filters">[],
): Promise<Map<string, number>> {
  const readable = readableContact(ctx.principal);
  const fixed = rows.filter((row) => row.type === "static").map((row) => row.id);
  const counts = new Map(fixed.map((id) => [id, 0]));
  if (fixed.length > 0) {
    const members = await ctx.db
      .select({ id: segmentMembers.segmentId, count: sql<number>`count(*)::int` })
      .from(segmentMembers)
      .innerJoin(contacts, eq(contacts.id, segmentMembers.contactId))
      .where(and(inArray(segmentMembers.segmentId, fixed), readable))
      .groupBy(segmentMembers.segmentId);
    for (const { id, count } of members) counts.set(id, count);
  }
  const dynamic = rows.filter((row) => row.type === "dynamic");
  const countNext = async () => {
    for (let row = dynamic.shift(); row; row = dynamic.shift()) {
      try {
        const condition = await segmentCondition(ctx, row);
        const [result] = await evaluating(() =>
          ctx.db
            .select({ count: sql<number>`count(*)::int` })
            .from(contacts)
            .where(and(readable, condition)),
        );
        counts.set(row.id, result?.count ?? 0);
      } catch (error) {
        if (!(error instanceof AppError && error.status === 422)) throw error;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(COUNTED_AT_ONCE, dynamic.length) }, countNext));
  return counts;
}
