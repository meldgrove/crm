import { drizzle } from "drizzle-orm/node-postgres";
import type { PoolClient } from "pg";
import { schema } from "../../db/client";
import { isSuppressed } from "../../email/suppression";
import { intakeContact } from "../contacts/intake";

export async function inviteAllowed(tx: PoolClient, email: string) {
  return !(await isSuppressed(drizzle(tx, { schema }), email));
}

// Reuse form intake inside the seat transaction. A match never changes a
// contact or grants the event owner permission to read the profile.
export async function linkGuest(tx: PoolClient, participantId: string) {
  const {
    rows: [guest],
  } = await tx.query<{ email: string; name: string; owner: string; state: string }>(
    `select p.email,p.name,e.owner,p.state from event_participants p
   join event_occurrences o on o.id=p.occurrence_id join crm_events e on e.id=o.event_id
   where p.id=$1 and p.contact_id is null and p.email is not null
   and p.state in ('invited','registered','waitlisted') for update of p`,
    [participantId],
  );
  if (!guest) return;
  const { contactId } = await intakeContact(
    drizzle(tx, { schema }),
    {
      email: guest.email,
      firstName: guest.name,
      ownerId: guest.owner,
      source: "event",
      autoCreated: true,
    },
    { kind: guest.state === "invited" ? "system" : "public_registration", id: null, label: "Event" },
  );
  await tx.query("update event_participants set contact_id=$1 where id=$2", [contactId, participantId]);
}
