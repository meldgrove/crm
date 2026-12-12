import { activePolicy, signInOptions } from "../../auth/staff";
import { count, sql } from "drizzle-orm";
import type { SetupInput } from "@crm/shared/api/setup";
import type { Db } from "../../db/client";
import { settings, users } from "../../db/schema";
import { auth } from "../../auth/auth";
import { conflict, fieldError } from "../../http/errors";
import { safeEqual } from "../../core/crypto";
import { config } from "../../config";
import { getSettings } from "../../core/settings";

export async function needsSetup(db: Db): Promise<boolean> {
  if ((await activePolicy(db))?.policy.mode !== "migration") return false;
  const [row] = await db.select({ count: count() }).from(users);
  return (row?.count ?? 0) === 0;
}

export async function authConfig(db: Db) {
  const org = await getSettings(db);
  return {
    appName: config().APP_NAME,
    organizationName: org.organizationName,
    needsSetup: await needsSetup(db),
    ...(await signInOptions(db)),
    setupTokenRequired: Boolean(config().SETUP_TOKEN),
  };
}

/**
 * Creates the first administrator and the organization name. Only possible
 * while no user exists; an advisory lock makes concurrent attempts wait.
 */
export async function createFirstAdmin(db: Db, input: SetupInput): Promise<void> {
  if ((await activePolicy(db))?.policy.mode !== "migration")
    throw conflict("Staff sign-in requires an operator mapping.");
  const token = config().SETUP_TOKEN;
  if (token && !safeEqual(input.setupToken ?? "", token)) {
    throw fieldError("setupToken", "The setup token is wrong");
  }
  const context = await auth().$context;
  await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('crm.setup'))`);
    if ((await activePolicy(tx))?.policy.mode !== "migration")
      throw conflict("Staff sign-in requires an operator mapping.");
    const [row] = await tx.select({ count: count() }).from(users);
    if ((row?.count ?? 0) > 0) throw conflict("Setup is already complete");
    const [user] = await tx
      .insert(users)
      .values({ name: input.name, email: input.email.toLowerCase(), emailVerified: true, role: "admin" })
      .returning({ id: users.id });
    const hash = await context.password.hash(input.password);
    await tx.execute(sql`insert into accounts (account_id, provider_id, user_id, password)
      values (${user!.id}, 'credential', ${user!.id}, ${hash})`);
    await tx
      .insert(settings)
      .values({ key: "organizationName", value: input.organizationName })
      .onConflictDoUpdate({ target: settings.key, set: { value: input.organizationName } });
  });
}
