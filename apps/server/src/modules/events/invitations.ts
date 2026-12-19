import { drizzle } from "drizzle-orm/node-postgres";
import { email, type BulkRequest, type InvitationRow } from "@crm/shared/api/events";
import { requireUser, type ServiceContext } from "../../core/context";
import { getPool, schema } from "../../db/client";
import { conflict } from "../../http/errors";
import { lockSession, recordChange, transaction } from "./events";
import * as participants from "./participants";
import { suppressionsFor } from "../../email/suppression";
import { segmentEmails } from "./segment";

export async function bulkInvite(ctx: ServiceContext, id: string, input: BulkRequest) {
  const staff = requireUser(ctx);
  return transaction(getPool(), async (tx) => {
    const session = await lockSession(tx, id, staff);
    if (session.status !== "published" || session.starts <= new Date()) throw conflict("Registration closed");
    if (session.revision !== input.revision)
      throw conflict("The event changed. Refresh and review the invitations again.");

    const db = drizzle(tx, { schema });
    let emails: string[];
    if ("segmentId" in input) {
      emails = await segmentEmails({ ...ctx, db }, input.segmentId);
      if (input.action === "send") {
        // Re-evaluate the segment with the sender's current access. Never silently
        // add a recipient who was not in the preview.
        const seen = new Set(input.emails.map((address) => address.toLowerCase()));
        emails = emails.filter((address) => seen.has(address.toLowerCase()));
      }
    } else {
      emails = input.emails;
    }
    const seen = new Set<string>();
    const rows = emails.map((address): InvitationRow => {
      const parsed = email.safeParse(address);
      if (!parsed.success) return { email: address, status: "invalid" };
      const duplicate = seen.has(parsed.data);
      seen.add(parsed.data);
      return { email: parsed.data, status: duplicate ? "duplicate" : "ready" };
    });
    const existing = new Set(
      (
        await tx.query<{ email: string }>(
          "SELECT email FROM event_participants WHERE occurrence_id=$1 AND email=ANY($2::text[])",
          [id, [...seen]],
        )
      ).rows.map((row) => row.email),
    );
    const blocked = await suppressionsFor(db, [...seen]);
    for (const row of rows) {
      if (row.status !== "ready") continue;
      if (existing.has(row.email)) row.status = "existing";
      else if (blocked.has(row.email)) row.status = "suppressed";
    }

    const ready = rows.filter((row) => row.status === "ready").map((row) => row.email);
    if (input.action === "preview" || !ready.length) return { rows, queued: 0 };
    // Only new invitations. In particular, never resume a cancelled registration in a batch.
    const queued = await participants.invite(tx, id, ready.sort(), false);
    if (queued) await recordChange(tx, staff, session.event_id, "event.invite");
    return { rows, queued };
  });
}
