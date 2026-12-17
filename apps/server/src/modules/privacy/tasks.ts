import { sql } from "drizzle-orm";
import { z } from "zod";
import { getDb, type Db } from "../../db/client";
import { contacts } from "../../db/schema";
import { systemPrincipal } from "../../auth/principal";
import { audit } from "../../core/audit";
import { getSettings } from "../../core/settings";
import { defineTask, type CronDefinition } from "../../jobs/define";
import { expireContact, removeMessages, removeSubmissions } from "./service";

const BATCH = 100;

/** Separate clocks. Re-read settings before each batch and recheck eligibility under lock. */
export async function applyRetention(db: Db) {
  const ctx = { db, principal: systemPrincipal("Retention") };
  for (;;) {
    const more = await db.transaction(async (tx) => {
      const { deletedContactDays, submissionDays, loggedEmailDays } = await getSettings(tx);
      let full = false;
      if (deletedContactDays) {
        const rows = await tx
          .select()
          .from(contacts)
          .where(
            sql`deleted_at < now() - make_interval(days=>${deletedContactDays})
        and not exists(select 1 from mailing_recipients r where r.contact_id=contacts.id and r.status in ('pending','sending'))
        and not exists(select 1 from outbound_messages o where o.status in ('pending','sending') and
        (o.contact_id=contacts.id or o.contact_links @> jsonb_build_array(jsonb_build_object('contactId',contacts.id))))`,
          )
          .orderBy(contacts.deletedAt)
          .limit(BATCH)
          .for("update", { skipLocked: true });
        for (const row of rows) await expireContact(ctx, tx, row);
        full = rows.length === BATCH;
      }
      let submissions = 0,
        emails = 0;
      if (submissionDays) {
        const expired = await tx.execute<{
          id: string;
        }>(sql`select id from form_submissions where created_at < now()-make_interval(days=>${submissionDays})
         order by created_at limit ${BATCH} for update skip locked`);
        submissions = expired.rows.length;
        await removeSubmissions(
          tx,
          expired.rows.map((r) => r.id),
        );
      }
      if (loggedEmailDays) {
        const expired = await tx.execute<{
          id: string;
        }>(sql`select id from emails e where origin='logged' and occurred_at < now()-make_interval(days=>${loggedEmailDays})
         and jsonb_array_length("to")<=1 and jsonb_array_length(cc)=0
         and (select count(*) from email_contacts ec where ec.email_id=e.id)<=1
         order by occurred_at limit ${BATCH} for update skip locked`);
        emails = expired.rows.length;
        await removeMessages(
          tx,
          expired.rows.map((r) => r.id),
        );
      }
      if (submissions || emails)
        await audit(tx, ctx, {
          category: "security",
          action: "privacy.retention",
          entityType: "system",
          changes: { submissions, emails },
        });
      return full || submissions === BATCH || emails === BATCH;
    });
    if (!more) return;
  }
}
export const privacyTasks = [
  defineTask("privacy.retention", z.object({}).passthrough(), () => applyRetention(getDb())),
] as const;
export const privacyCron: CronDefinition[] = [{ task: "privacy.retention", match: "17 3 * * *" }];
