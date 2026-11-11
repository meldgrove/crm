import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { getDb } from "../db/client";
import { contacts, emailAccounts } from "../db/schema";
import { createApp } from "../http/app";
import { refreshSearchText } from "../core/search-text";
import { encryptSecret, sha256 } from "../core/crypto";
import { runTask } from "../test/helpers";
import type { TaskName, TaskPayload } from "../jobs/tasks";

/**
 * Helpers for the email integration tests: records, raw HTTP requests and
 * Mailpit (the development SMTP server; it is shared, so tests search for
 * their own unique addresses and never empty it).
 */
export async function insertContact(values: Partial<typeof contacts.$inferInsert> = {}) {
  const [row] = await getDb()
    .insert(contacts)
    .values({ firstName: "Ada", lastName: "Moreno", ...values })
    .returning();
  await refreshSearchText(getDb(), "contact", [row!.id]);
  return row!;
}

/** An SMTP account on Mailpit with an inbound secret. */
export async function insertAccount(values: Partial<typeof emailAccounts.$inferInsert> = {}) {
  const secret = `whs_${randomUUID()}`;
  const [row] = await getDb()
    .insert(emailAccounts)
    .values({
      name: "Office",
      fromName: "Example Association",
      fromEmail: "office@example.org",
      smtpHost: "localhost",
      smtpPort: 1025,
      smtpSecurity: "none",
      smtpUser: "office",
      smtpPasswordEncrypted: encryptSecret("smtp-password"),
      inboundSecretHash: sha256(secret),
      isDefault: true,
      ...values,
    })
    .returning();
  return { account: row!, secret };
}

let app: ReturnType<typeof createApp> | undefined;

/** A request with any body (raw MIME, forms). */
export async function rawRequest(
  method: string,
  path: string,
  options: { headers?: Record<string, string>; body?: string | Buffer } = {},
) {
  app ??= createApp();
  const response = await app.request(path, {
    method,
    headers: options.headers,
    body:
      typeof options.body === "string" || options.body === undefined
        ? options.body
        : new Uint8Array(options.body),
  });
  const text = await response.text();
  let json: unknown = null;
  try {
    json = JSON.parse(text);
  } catch {
    // HTML or empty.
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { status: response.status, text, json: json as any, headers: response.headers };
}

const MAILPIT = process.env.MAILPIT_API ?? "http://localhost:8025/api/v1";

export type MailpitMessage = {
  ID: string;
  Subject: string;
  From: { Address: string; Name: string };
  To: { Address: string; Name: string }[];
  Cc: { Address: string; Name: string }[] | null;
};

/** Messages Mailpit received for an address (waits up to 5 seconds for at least `count`). */
export async function mailTo(address: string, count = 1): Promise<MailpitMessage[]> {
  for (let attempt = 0; attempt < 50; attempt++) {
    const response = await fetch(`${MAILPIT}/search?query=${encodeURIComponent(`to:"${address}"`)}`);
    const body = (await response.json()) as { messages: MailpitMessage[] };
    if (body.messages.length >= count) return body.messages;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return [];
}

/** One message: headers, text and HTML. */
export async function mailpitMessage(id: string) {
  const [message, headers] = await Promise.all([
    fetch(`${MAILPIT}/message/${id}`).then((response) => response.json()),
    fetch(`${MAILPIT}/message/${id}/headers`).then((response) => response.json()),
  ]);
  return {
    ...(message as { Text: string; HTML: string; Subject: string }),
    headers: headers as Record<string, string[]>,
  };
}

/** A unique address in example.org, so parallel test runs don't see each other's mail. */
export function uniqueAddress(name = "contact"): string {
  return `${name}-${randomUUID().slice(0, 8)}@example.org`;
}

/** Queued jobs of a task with their payload and run time, oldest first. */
export async function jobsOf<N extends TaskName>(
  task: N,
): Promise<{ id: string; payload: TaskPayload<N>; runAt: Date }[]> {
  const result = await getDb().execute<{ id: string; payload: TaskPayload<N>; run_at: Date }>(sql`
    select j.id, j.payload, j.run_at from graphile_worker._private_jobs j
    join graphile_worker._private_tasks t on t.id = j.task_id
    where t.identifier = ${task} order by j.id`);
  return result.rows.map((row) => ({
    id: String(row.id),
    payload: row.payload,
    runAt: new Date(row.run_at),
  }));
}

/** Runs every queued job of the tasks (also ones scheduled later) until none is left, at most `rounds` passes. */
export async function runJobs(tasks: TaskName[], rounds = 5) {
  for (let round = 0; round < rounds; round++) {
    const result = await getDb().execute<{ id: string; identifier: TaskName; payload: unknown }>(sql`
      select j.id, t.identifier, j.payload from graphile_worker._private_jobs j
      join graphile_worker._private_tasks t on t.id = j.task_id
      where t.identifier = any(${`{${tasks.join(",")}}`}::text[]) order by j.id`);
    if (result.rows.length === 0) return;
    for (const job of result.rows) {
      await getDb().execute(sql`select graphile_worker.complete_jobs(array[${job.id}::bigint])`);
      await runTask(job.identifier, job.payload as never);
    }
  }
}
