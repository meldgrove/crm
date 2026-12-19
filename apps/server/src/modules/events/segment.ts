import { and, asc, isNotNull } from "drizzle-orm";
import { requireAccess, visibleWhere } from "../../access/records";
import { requireRole, requireUser, type ServiceContext } from "../../core/context";
import { contacts } from "../../db/schema";
import { fieldError } from "../../http/errors";
import { evaluating, loadSegmentRow, segmentCondition } from "../segments/evaluate";

// Resolve again at confirmation, with current record permissions. This works
// even when the separate Mailings module is disabled.
export async function segmentEmails(ctx: ServiceContext, id: string) {
  requireUser(ctx);
  requireRole(ctx, "manager");
  await requireAccess(ctx, "segment", id, "read");
  const segment = await loadSegmentRow(ctx.db, id);
  const matches = await segmentCondition(ctx, segment);
  const rows = await evaluating(
    () =>
      ctx.db
        .select({ email: contacts.email })
        .from(contacts)
        .where(and(visibleWhere(ctx, "contact", "read"), matches, isNotNull(contacts.email)))
        .orderBy(asc(contacts.email))
        .limit(501),
    (reason) => fieldError("segmentId", reason),
  );
  if (rows.length > 500) throw fieldError("segmentId", "Choose a segment with at most 500 recipients.");
  if (!rows.length) throw fieldError("segmentId", "No readable contacts with email addresses.");
  return rows.map(({ email }) => email!);
}
