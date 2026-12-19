import { beforeEach, expect, it } from "vitest";
import { getPool, getDb } from "../../db/client";
import { resetDatabase, createUser, setSystemEmail, runTask, contextFor } from "../../test/helpers";
import { mailTo, mailpitMessage, uniqueAddress } from "../../email/test-support";
import { suppress } from "../../email/suppression";
import { changeModule } from "../../core/modules";
import { deliverNext, enqueue, rescheduleReminders } from "./queue";
import { transaction } from "./events";

beforeEach(resetDatabase);
async function setup() {
  const staff = await createUser({ role: "superadmin" });
  const pool = getPool();
  await setSystemEmail();
  const {
    rows: [event],
  } = await pool.query<{ id: string }>(
    `insert into crm_events(owner,title,status,visibility,rsvp_hours)
  values($1,'Partner workshop','published','public',48) returning id`,
    [staff.id],
  );
  const {
    rows: [session],
  } = await pool.query<{ id: string }>(
    `insert into event_occurrences(event_id,title,starts,ends,capacity)
  values($1,'Meet',now()+ interval '7 days',now()+interval '8 days',10) returning id`,
    [event!.id],
  );
  async function guest(state: string) {
    const address = uniqueAddress();
    await transaction(pool, async (tx) => {
      const {
        rows: [person],
      } = await tx.query<{ id: string }>(
        "insert into event_participants(occurrence_id,email,state) values ($1,$2,$3) returning id",
        [session!.id, address, state],
      );
      await enqueue(tx, [person!.id]);
    });
    return address;
  }
  return { ctx: contextFor(staff), pool, guest, id: event!.id };
}
it("sends a private invitation once and rechecks opt-outs for RSVP nudges, separately from booking notices", async () => {
  const { ctx, pool, guest } = await setup();
  await changeModule(ctx, "mailings", false);
  const a = await guest("invited"),
    b = await guest("registered"),
    c = await guest("invited");
  const optOut = async (email: string) =>
    getDb().transaction((tx) => suppress(tx, { email, reason: "unsubscribed", source: "test" }));
  await optOut(c);
  await optOut(b);
  await runTask("events.deliver", {});
  const [first] = await mailTo(a);
  const invitation = await mailpitMessage(first!.ID);
  expect(invitation.Text).toContain("/e/");
  expect(invitation.Text).toContain("/public/unsubscribe");
  expect(invitation.headers["List-Unsubscribe"]).toBeDefined();
  await optOut(a);
  await pool.query("update event_deliveries set due=now() where kind in ('reminder','rsvp')");
  await Promise.all([deliverNext(), deliverNext()]);
  await runTask("events.deliver", {});
  expect(await mailTo(a)).toHaveLength(1);
  const received = await mailTo(b, 2);
  expect(received.map((m) => m.Subject).sort()).toEqual([
    "Registration confirmed · Partner workshop",
    "Reminder · Partner workshop",
  ]);
  const confirmation = received.find((m) => m.Subject.startsWith("Registration"))!;
  const raw = await fetch(
    (process.env.MAILPIT_API ?? "http://localhost:8025/api/v1") + "/message/" + confirmation.ID + "/raw",
  );
  expect(await raw.text()).toContain("text/calendar");
  expect((await pool.query("select kind from event_deliveries where skipped order by kind")).rows).toEqual([
    { kind: "invited" },
    { kind: "rsvp" },
    { kind: "rsvp" },
  ]);
});
it("changes the reminder time without resending the booking or replaying disabled automation", async () => {
  const { ctx, pool, guest, id } = await setup();
  const address = await guest("registered");
  await pool.query("update event_deliveries set attempts=1 where kind='reminder'");
  await pool.query("update crm_events set reminder_hours=8");
  await transaction(pool, (tx) => rescheduleReminders(tx, id));
  expect(
    (
      await pool.query(
        `select kind from event_deliveries d join event_participants p on p.id=d.participant_id join event_occurrences o on o.id=p.occurrence_id where due=starts-interval '8 hours'`,
      )
    ).rows,
  ).toEqual([{ kind: "reminder" }]);
  await changeModule(ctx, "automation", false);
  await guest("invited");
  await pool.query("update event_deliveries set due=now()");
  await changeModule(ctx, "automation", true);
  await runTask("events.deliver", {});
  expect(await mailTo(address)).toHaveLength(1);
  expect(
    (await pool.query("select kind from event_deliveries where kind in ('reminder','rsvp') and not skipped"))
      .rows,
  ).toEqual([]);
});
