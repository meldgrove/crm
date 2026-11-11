import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { getDb } from "../../db/client";
import { contacts, outboundMessages, webhookDeliveries, webhookSubscriptions } from "../../db/schema";
import { encryptSecret } from "../../core/crypto";
import { refreshSearchText } from "../../core/search-text";
import { createUser, request, signIn } from "../../test/helpers";

/** Helpers of the events integration tests. */

export const PASSWORD = "long-enough-password";

export async function session(options: Parameters<typeof createUser>[0] = {}) {
  const user = await createUser({ ...options, password: PASSWORD });
  return { user, cookie: await signIn(user.email, PASSWORD) };
}

export async function subscribeAll() {
  await getDb()
    .insert(webhookSubscriptions)
    .values({
      name: "All",
      url: "https://hooks.example.org/in",
      secretEncrypted: encryptSecret("s"),
      topics: ["*"],
    });
}

export async function webhookTopics(): Promise<string[]> {
  const rows = await getDb().select({ topic: webhookDeliveries.topic }).from(webhookDeliveries);
  return rows.map((row) => row.topic);
}

export async function webhookPayloads(topic: string) {
  const rows = await getDb()
    .select({ payload: webhookDeliveries.payload })
    .from(webhookDeliveries)
    .where(eq(webhookDeliveries.topic, topic));
  return rows.map((row) => (row.payload as { data: Record<string, unknown> }).data);
}

export async function insertContact(values: Partial<typeof contacts.$inferInsert> = {}) {
  const [row] = await getDb()
    .insert(contacts)
    .values({ firstName: "Ada", lastName: "Example", ...values })
    .returning();
  await refreshSearchText(getDb(), "contact", [row!.id]);
  return row!;
}

/** Queued transactional messages, oldest first. */
export async function outbox(to?: string) {
  const rows = await getDb().select().from(outboundMessages).orderBy(outboundMessages.createdAt);
  return to ? rows.filter((row) => row.toEmail === to) : rows;
}

/** The first link in a message's text that starts with `prefix`. */
export function linkIn(text: string, prefix: string): string {
  const match = new RegExp(`${prefix.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}[^\\s\\]]+`).exec(text);
  if (!match) throw new Error(`No link ${prefix} in:\n${text}`);
  return match[0];
}

export const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();

/** Creates an event through the API and returns its representation. */
export async function createEvent(cookie: string, body: Record<string, unknown> = {}) {
  const response = await request("POST", "/api/v1/events", {
    cookie,
    body: { title: "Summer fair", startAt: inDays(10), timeZone: "Europe/Vienna", ...body },
  });
  if (response.status !== 200)
    throw new Error(`create event: ${response.status} ${JSON.stringify(response.body)}`);
  return response.body as { id: string; slug: string; version: number } & Record<string, unknown>;
}

/** Finds the number for a captcha token, as the browser script does. */
export function solveCaptcha(token: string): string {
  const [salt, challenge, max] = token.split(".");
  for (let number = 0; number <= Number(max); number++) {
    if (createHash("sha256").update(`${salt}${number}`).digest("hex") === challenge)
      return `${token}.${number}`;
  }
  throw new Error("no solution");
}
