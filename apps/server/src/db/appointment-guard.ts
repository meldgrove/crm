import type pg from "pg";
import { getPool } from "./client";

// A partial restore can leave the migration ledger newer than the actual
// tables. Fail before either a worker can send or a reader sees a legacy copy.
export async function assertAppointmentsArchived(pool: pg.Pool = getPool()) {
  const { rows } = await pool.query(`
 SELECT to_regclass('public.appointment_archive') IS NULL
 OR to_regclass('public.appointment_archive_records') IS NULL
 OR to_regclass('public.meeting_activity_receipts') IS NULL
 OR to_regclass('public.meetings') IS NOT NULL
 OR to_regclass('public.meeting_participants') IS NOT NULL
 OR to_regclass('public.meeting_organizations') IS NOT NULL
 OR EXISTS(SELECT FROM outbound_messages WHERE kind='meeting_invitation')
 OR EXISTS(SELECT FROM webhook_deliveries WHERE topic LIKE 'meeting.%'
    OR (topic='activity.created' AND (payload #>> '{data,entityType}'='meeting'
     OR payload #>> '{data,type}'='meeting' OR payload #>> '{data,related,type}'='meeting'
     OR (payload #> '{data,metadata}') ? 'meetingId')))
 OR EXISTS(SELECT FROM activities WHERE entity_type='meeting' OR related_type='meeting'
    OR metadata ? 'meetingId' OR (type='meeting' AND NOT (metadata ? 'source')))
 AS stale`);
  if (rows[0].stale)
    throw new Error(
      "Old appointment data found. Restore a consistent database and run migrations before starting CRM.",
    );
}
