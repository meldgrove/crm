import { isDeepStrictEqual } from "node:util";
import type { Pool, PoolClient } from "pg";
import { addSession, isAdmin, one, recordChange, transaction, type Staff } from "./events";
import { sessionChanged } from "./participants";
import { seatStates, type Edit, type Field, type SessionInput } from "@crm/shared/api/events";
import { badRequest, conflict } from "../../http/errors";
import { rescheduleReminders } from "./queue";

type SavedSession = {
  id: string;
  title: string;
  starts: Date;
  ends: Date;
  capacity: number;
  location: string;
  meeting_url: string;
  taken: number;
  checked_in: boolean;
};

async function lockEvent(tx: PoolClient, staff: Staff, id: string, revision: number) {
  const event = await one<{
    status: string;
    title: string;
    reminder_hours: number;
    rsvp_hours: number;
    visibility: string;
    fields: Field[];
    revision: number;
  }>(
    tx,
    "SELECT status,title,visibility,fields,revision,reminder_hours,rsvp_hours FROM crm_events WHERE id=$1 AND (owner=$2 OR $3) FOR UPDATE",
    [id, staff.id, isAdmin(staff)],
  );
  if (revision !== event.revision) throw conflict("The event changed. Reload before continuing.");
  return event;
}

export async function deleteDraft(db: Pool, staff: Staff, id: string, revision: number) {
  return transaction(db, async (tx) => {
    const event = await lockEvent(tx, staff, id, revision);
    if (event.status !== "draft") throw conflict("Only drafts can be deleted.");
    await tx.query("DELETE FROM event_occurrences WHERE event_id=$1", [id]);
    await tx.query("DELETE FROM crm_events WHERE id=$1", [id]);
    await recordChange(tx, staff, id, "event.delete");
  });
}

async function updateSession(
  tx: PoolClient,
  old: SavedSession,
  s: SessionInput,
  live: boolean,
  renamed: boolean,
) {
  const starts = new Date(s.starts);
  const changed =
    old.title !== s.title ||
    old.location !== s.location ||
    old.starts.getTime() !== starts.getTime() ||
    old.ends.getTime() !== Date.parse(s.ends);
  const meetingChanged = old.meeting_url !== s.meetingUrl;
  const capacityChanged = old.capacity !== s.capacity;
  if (!changed && !meetingChanged && !capacityChanged && !renamed) return;
  if (live) {
    if (old.checked_in || old.starts <= new Date() || starts <= new Date())
      throw conflict("Sessions that have started or have check-ins cannot be changed.");
    if (s.capacity < old.taken) throw conflict("Capacity cannot be lower than the number of seats taken.");
  }
  await tx.query(
    `UPDATE event_occurrences SET title=$2,starts=$3,ends=$4,capacity=$5,location=$6,meeting_url=$7
    WHERE id=$1`,
    [old.id, s.title, s.starts, s.ends, s.capacity, s.location, s.meetingUrl],
  );
  if (!live) return;
  const notify = changed || renamed ? "everyone" : meetingChanged ? "confirmed" : "nobody";
  await sessionChanged(tx, old.id, notify, s.capacity > old.capacity);
}

export async function editEvent(db: Pool, staff: Staff, id: string, data: Edit) {
  return transaction(db, async (tx) => {
    const event = await lockEvent(tx, staff, id, data.revision);
    const live = event.status === "published";
    if (!live && event.status !== "draft") throw conflict("This event is closed.");
    if (live && (data.visibility !== event.visibility || !isDeepStrictEqual(event.fields, data.fields)))
      throw conflict("Visibility and registration questions are fixed after publishing.");

    const { rows } = await tx.query<SavedSession>(
      `SELECT o.*,
      count(p.id)::int AS taken,coalesce(bool_or(p.state='attended'),false) AS checked_in
      FROM event_occurrences o LEFT JOIN event_participants p
        ON p.occurrence_id=o.id AND p.state = ANY($2::text[])
      WHERE o.event_id=$1 GROUP BY o.id`,
      [id, seatStates],
    );
    const remaining = new Map(rows.map((s) => [s.id, s]));
    for (const session of data.sessions) {
      if (!session.id) {
        if (live && Date.parse(session.starts) <= Date.now())
          throw badRequest("New sessions must start in the future.");
        await addSession(tx, id, session);
        continue;
      }
      const old = remaining.get(session.id);
      if (!old) throw badRequest("Unknown or duplicate session.");
      remaining.delete(session.id);
      await updateSession(tx, old, session, live, event.title !== data.title);
    }
    if (remaining.size) {
      if (live) throw conflict("Published sessions cannot be removed.");
      await tx.query("DELETE FROM event_occurrences WHERE event_id=$1 AND id=ANY($2::uuid[])", [
        id,
        [...remaining.keys()],
      ]);
    }
    const reminder = data.reminderHours ?? event.reminder_hours;
    const rsvp = data.rsvpHours ?? event.rsvp_hours;
    await tx.query(
      `UPDATE crm_events SET reminder_hours=$6,rsvp_hours=$7,title=$2,description=$3,visibility=$4,fields=$5,
      question=CASE WHEN fields=$5::jsonb THEN question ELSE '' END, revision=revision+1 WHERE id=$1`,
      [id, data.title, data.description, data.visibility, JSON.stringify(data.fields), reminder, rsvp],
    );
    if (live && (reminder !== event.reminder_hours || rsvp !== event.rsvp_hours))
      await rescheduleReminders(tx, id);
    await recordChange(tx, staff, id, "event.edit");
    return { id };
  });
}
