import { sql } from "drizzle-orm";
import type { ApiScope, Role, TeamRole } from "@crm/shared/roles";
import { API_SCOPES } from "@crm/shared/roles";
import { getDb } from "../db/client";
import { staffPolicies, apiKeys, teamMembers, teams, users } from "../db/schema";
import type { ServiceContext } from "../core/context";
import { systemPrincipal, type ApiKeyPrincipal, type UserPrincipal } from "../auth/principal";
import { loadUserPrincipal } from "../auth/resolve";
import { generateApiKey } from "../auth/api-keys";
import { auth } from "../auth/auth";
import { changeSystemEmail, sealSmtpUrl } from "../email/system-email";
import { createApp } from "../http/app";
import { TASKS, type TaskName, type TaskPayload } from "../jobs/tasks";

let sequence = 0;
const next = () => ++sequence;

/** Empties every application table and the job queue. Call in `beforeEach`. */
export async function resetDatabase() {
  const db = getDb();
  const result = await db.execute<{ tablename: string }>(
    sql`select tablename from pg_tables where schemaname = 'public'`,
  );
  const tables = result.rows.map((row) => `"public"."${row.tablename}"`);
  if (tables.length > 0) await db.execute(sql.raw(`truncate ${tables.join(", ")} restart identity cascade`));
  // Existing password tests exercise the supported upgrade path.
  await db.insert(staffPolicies).values({ policy: { mode: "migration" } });
  await db.execute(sql`delete from graphile_worker._private_jobs`);
  await db.execute(sql`delete from graphile_worker._private_job_queues`);
}

/** Saves a system email: by default Mailpit of compose.dev.yaml. */
export async function setSystemEmail(
  smtpUrl = "smtp://localhost:1025",
  from: string | null = "CRM Test <crm@example.org>",
) {
  await getDb().transaction((tx) =>
    changeSystemEmail(tx, null, (stored) => ({ ...stored, ...sealSmtpUrl(smtpUrl), from })),
  );
}

export async function createTeam(name = `Team ${next()}`) {
  const [team] = await getDb().insert(teams).values({ name }).returning();
  return team!;
}

/** Creates a user and returns its principal. */
export async function createUser(
  options: {
    role?: Role;
    name?: string;
    email?: string;
    teams?: { id: string; role?: TeamRole }[];
    password?: string;
  } = {},
): Promise<UserPrincipal> {
  const n = next();
  const db = getDb();
  const [user] = await db
    .insert(users)
    .values({
      name: options.name ?? `User ${n}`,
      email: options.email ?? `user${n}@example.org`,
      emailVerified: true,
      role: options.role ?? "member",
    })
    .returning();
  for (const team of options.teams ?? []) {
    await db.insert(teamMembers).values({ userId: user!.id, teamId: team.id, role: team.role ?? "member" });
  }
  if (options.password) {
    const context = await auth().$context;
    const hash = await context.password.hash(options.password);
    await db.execute(
      sql`insert into accounts (account_id, provider_id, user_id, password) values (${user!.id}, 'credential', ${user!.id}, ${hash})`,
    );
  }
  return (await loadUserPrincipal(db, user!.id))!;
}

/** Creates an API key; returns its principal and bearer token. */
export async function createApiKey(
  options: { role?: Role; scopes?: ApiScope[]; name?: string } = {},
): Promise<{ principal: ApiKeyPrincipal; token: string }> {
  const key = generateApiKey();
  const scopes = options.scopes ?? [...API_SCOPES];
  const [row] = await getDb()
    .insert(apiKeys)
    .values({
      name: options.name ?? `Key ${next()}`,
      keyHash: key.hash,
      prefix: key.prefix,
      role: options.role ?? "member",
      scopes,
    })
    .returning();
  return {
    principal: { kind: "api_key", id: row!.id, role: row!.role, name: row!.name, scopes },
    token: key.token,
  };
}

export function contextFor(principal: ServiceContext["principal"]): ServiceContext {
  return {
    db: getDb(),
    principal,
    request: { ip: "127.0.0.1", userAgent: "vitest", requestId: `test-${next()}` },
  };
}

export function systemContext(): ServiceContext {
  return contextFor(systemPrincipal("Test"));
}

/** Pending jobs of a task, oldest first. */
export async function pendingJobs<N extends TaskName>(task: N): Promise<TaskPayload<N>[]> {
  const result = await getDb().execute<{ payload: TaskPayload<N> }>(
    sql`select j.payload from graphile_worker._private_jobs j
        join graphile_worker._private_tasks t on t.id = j.task_id
        where t.identifier = ${task} order by j.id`,
  );
  return result.rows.map((row) => row.payload);
}

/** Runs a task handler directly with a payload (no queue). */
export async function runTask<N extends TaskName>(task: N, payload: TaskPayload<N>, attempt = 1) {
  const definition = TASKS.find((candidate) => candidate.name === task);
  if (!definition) throw new Error(`Unknown task ${task}`);
  const parsed = definition.schema.parse(payload);
  const helpers = { job: { id: "test", attempts: attempt, max_attempts: 10 }, logger: console } as never;
  await (definition.handler as (payload: unknown, helpers: never) => Promise<void>)(parsed, helpers);
}

/** Runs every pending job of the given tasks until none is left (at most `rounds` passes). */
export async function drainJobs(tasks: TaskName[], rounds = 5) {
  for (let round = 0; round < rounds; round++) {
    const result = await getDb().execute<{ id: string; identifier: TaskName; payload: unknown }>(
      sql`select j.id, t.identifier, j.payload from graphile_worker._private_jobs j
          join graphile_worker._private_tasks t on t.id = j.task_id
          where t.identifier = any(${`{${tasks.join(",")}}`}::text[]) order by j.id`,
    );
    if (result.rows.length === 0) return;
    for (const job of result.rows) {
      await getDb().execute(sql`delete from graphile_worker._private_jobs where id = ${job.id}`);
      await runTask(job.identifier, job.payload as never);
    }
  }
}

let app: ReturnType<typeof createApp> | undefined;

/**
 * Sends a request to the app. Authenticate with an API key token, or with a
 * session cookie from `signIn`.
 */
export async function request(
  method: string,
  path: string,
  options: { token?: string; cookie?: string; body?: unknown; headers?: Record<string, string> } = {},
) {
  app ??= createApp();
  const headers: Record<string, string> = { accept: "application/json", ...options.headers };
  if (options.token) headers.authorization = `Bearer ${options.token}`;
  if (options.cookie) {
    headers.cookie = options.cookie;
    headers.origin ??= "http://localhost:3000";
  }
  let body: string | undefined;
  if (options.body !== undefined) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(options.body);
  }
  const response = await app.request(path, { method, headers, body });
  const text = await response.text();
  let json: unknown;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  // Tests assert on response bodies freely.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { status: response.status, body: json as any, headers: response.headers };
}

/** Signs a user in (they need a password) and returns the session cookie header. */
export async function signIn(email: string, password: string): Promise<string> {
  const response = await auth().api.signInEmail({ body: { email, password }, asResponse: true });
  const cookies = response.headers.getSetCookie().map((cookie) => cookie.split(";")[0]);
  if (cookies.length === 0) throw new Error(`Sign-in failed for ${email}`);
  return cookies.join("; ");
}
