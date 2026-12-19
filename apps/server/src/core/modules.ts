import { eq, sql } from "drizzle-orm";
import { moduleSettingsSchema, type ModuleName, type ModuleSettings } from "@crm/shared/api/modules";
import { getDb, type DbOrTx, type Tx } from "../db/client";
import { settings } from "../db/schema";
import { conflict, notFound } from "../http/errors";
import { audit } from "./audit";
import { type AdminContext, requireSuperadminOrOperator } from "./context";

const defaults: ModuleSettings = { events: true, mailings: true, automation: true, deals: true };

export async function readModules(db: DbOrTx): Promise<ModuleSettings> {
  const [row] = await db.select({ value: settings.value }).from(settings).where(eq(settings.key, "modules"));
  return row ? moduleSettingsSchema.parse(row.value) : defaults;
}

export async function moduleEnabled(name: ModuleName, db: DbOrTx = getDb()) {
  return (await readModules(db))[name];
}

// Mixed lists (search, timelines, Hub follow-ups) check on the same connection
// and snapshot as the record lookup. Existing installations start with all modules on.
export function moduleVisible(name: ModuleName) {
  return sql`coalesce((select (value ->> ${name}::text)::boolean from settings where key = 'modules'), true)`;
}

export async function requireMailingsForSend(tx: Tx) {
  await tx.execute(sql`select pg_advisory_xact_lock_shared(hashtext('crm.modules'))`);
  if (!(await moduleEnabled("mailings", tx))) throw notFound();
}

async function beforeDisable(tx: Tx, name: ModuleName) {
  if (name === "mailings") {
    const { rows } = await tx.execute(
      sql`select 1 from mailings where status in ('scheduled','sending') limit 1`,
    );
    if (rows.length) throw conflict("Cancel scheduled mailings and let active sends finish first.");
  }
  if (name === "events") {
    const { rows } = await tx.execute(sql`
      select 1 from crm_events e join event_occurrences o on e.id=o.event_id
      where e.status='published' and o.ends>now() limit 1`);
    const { hasPendingEventMail } = await import("../modules/events/queue");
    if (rows.length || (await hasPendingEventMail(tx)))
      throw conflict("Finish or cancel upcoming events and let outstanding notices finish first.");
  }
  if (name === "automation") {
    // Switching the module on again must never catch up missed reminders.
    await tx.execute(sql`update event_deliveries set skipped=true
      where kind in ('reminder','rsvp') and sent is null and not skipped`);
  }
}

export async function changeModule(ctx: AdminContext, name: ModuleName, enabled: boolean) {
  const actor = requireSuperadminOrOperator(ctx);
  return ctx.db.transaction(async (tx) => {
    // Serialize the read-modify-write with other switches, event publication
    // and mailing launches. An activation in progress must finish before the check.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('crm.modules'))`);
    const current = await readModules(tx);
    if (current[name] === enabled) return current;
    if (!enabled) await beforeDisable(tx, name);
    const value = { ...current, [name]: enabled };
    const set = { value, updatedBy: actor.id, updatedAt: new Date() };
    await tx
      .insert(settings)
      .values({ key: "modules", ...set })
      .onConflictDoUpdate({ target: settings.key, set });
    await audit(tx, ctx, {
      category: "security",
      action: "module.updated",
      entityType: "settings",
      changes: { [name]: [current[name], enabled] },
    });
    return value;
  });
}
