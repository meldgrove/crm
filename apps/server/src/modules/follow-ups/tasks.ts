import { and, between, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { RECORD_TYPES } from "@crm/shared/entities";
import { resolvePreferences } from "@crm/shared/preferences";
import { SHAREABLE_TABLES, visibleWhere } from "../../access/records";
import { loadUserPrincipal } from "../../auth/resolve";
import { notify } from "../../core/notify";
import { getSettings } from "../../core/settings";
import { getDb } from "../../db/client";
import { followUps, users } from "../../db/schema";
import { defineTask } from "../../jobs/define";
import { linked } from "./service";

const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);

// Use the current owner and zone, even after a bulk reassignment or time zone change.
// Repeat during the local due day so a worker restart after 09:00 catches up.
export async function remindDue(now: Date) {
  const db = getDb();
  const org = await getSettings(db);
  for (const type of RECORD_TYPES) {
    const table = SHAREABLE_TABLES[type];
    const pending = and(
      eq(followUps.remind, true),
      sql`${followUps.notifiedOwnerId} is distinct from ${table.ownerId}`,
    );
    const candidates = await db
      .select({
        revision: followUps.revision,
        dueDate: followUps.dueDate,
        preferences: users.preferences,
        owner: users.id,
      })
      .from(followUps)
      .innerJoin(table, linked(type))
      .innerJoin(users, eq(users.id, table.ownerId))
      .where(
        and(
          pending,
          eq(users.isActive, true),
          sql`${table.deletedAt} is null`,
          between(followUps.dueDate, day(now.getTime() - 86400000), day(now.getTime() + 86400000)),
        ),
      );
    for (const candidate of candidates) {
      const { timeZone } = resolvePreferences(candidate.preferences, {
        locale: org.defaultLocale,
        timeZone: org.defaultTimeZone,
      });
      const local = new Intl.DateTimeFormat("sv-SE", {
        timeZone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        hourCycle: "h23",
      }).format(now);
      if (local.slice(0, 10) !== candidate.dueDate || Number(local.slice(-2)) < 9) continue;
      await db.transaction(async (tx) => {
        const principal = await loadUserPrincipal(tx, candidate.owner);
        if (!principal) return;
        const [item] = await tx
          .select({ action: followUps.action })
          .from(table)
          .innerJoin(followUps, linked(type))
          .where(
            and(
              eq(followUps.revision, candidate.revision),
              pending,
              eq(table.ownerId, principal.id),
              visibleWhere({ db, principal }, type),
            ),
          )
          .for("update");
        if (!item) return;
        await notify(tx, {
          userId: principal.id,
          type: "follow_up_due",
          title: item.action,
          entity: { type: "follow_up", id: candidate.revision },
        });
        await tx
          .update(followUps)
          .set({ notifiedOwnerId: principal.id })
          .where(eq(followUps.revision, candidate.revision));
      });
    }
  }
}

export const reminderTask = defineTask("follow-ups.remind", z.object({}), async () => remindDue(new Date()));
