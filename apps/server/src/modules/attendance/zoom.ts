import { createHmac } from "node:crypto";
import { and, eq, inArray, isNotNull, lte, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { decryptSecret, safeEqual } from "../../core/crypto";
import type { Db, Tx } from "../../db/client";
import {
  attendanceSources as sources,
  attendanceOccurrences as occurrences,
  attendanceEvidence as evidence,
} from "../../db/schema";
import { badRequest, unauthorized } from "../../http/errors";
import { observe, type Occurrence } from "./evidence";
import { readJson, retained, failure, ImportFailure, type Installation, type ReadJson } from "./sources";

const instance = z.object({
  // Numeric IDs resolve to the *latest* meeting and are never occurrence IDs.
  uuid: z
    .string()
    .min(1)
    .max(128)
    .regex(/^[A-Za-z0-9_+/-]+=*$/)
    .refine((v) => !/^\d+$/.test(v)),
  start_time: z.iso.datetime({ offset: true }),
});
const notification = z.object({
  event: z.literal("meeting.ended"),
  payload: z.object({
    account_id: z.string(),
    object: instance.extend({ id: z.union([z.number().int(), z.string()]).transform(String) }),
  }),
});

async function record(tx: Tx, source: Installation, meetingId: string, row: z.infer<typeof instance>) {
  const occurredAt = new Date(row.start_time);
  if (!source.meetingIds.includes(meetingId) || !retained(occurredAt)) return;
  await tx
    .insert(occurrences)
    .values({
      sourceId: source.id,
      ref: row.uuid,
      meetingId,
      occurredAt,
      sourceUrl: "https://zoom.us/account/report",
      issue: "report",
      retryAt: new Date(),
    })
    .onConflictDoNothing();
}

export async function webhook(db: Db, body: string, timestamp: string, signature: string) {
  const [source] = await db.select().from(sources).where(eq(sources.provider, "zoom"));
  if (!source?.webhookSecret) throw unauthorized();
  const sign = (text: string) =>
    createHmac("sha256", decryptSecret(source.webhookSecret!)).update(text).digest("hex");
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    throw badRequest("Invalid notification");
  }
  const challenge = z
    .object({
      event: z.literal("endpoint.url_validation"),
      payload: z.object({
        plainToken: z
          .string()
          .min(1)
          .max(512)
          // A challenge must never sign a notification string (v0:timestamp:body).
          .regex(/^[a-zA-Z0-9_+/=-]+$/),
      }),
    })
    .safeParse(value);
  // Zoom's challenge proves possession of the endpoint secret. It never writes data.
  if (challenge.success) {
    const { plainToken } = challenge.data.payload;
    return { plainToken, encryptedToken: sign(plainToken) };
  }
  if (
    !/^\d{10}$/.test(timestamp) ||
    Math.abs(Date.now() / 1000 - Number(timestamp)) > 300 ||
    !safeEqual("v0=" + sign("v0:" + timestamp + ":" + body), signature)
  )
    throw unauthorized();
  const message = notification.safeParse(value);
  if (!message.success) throw badRequest("Invalid meeting-ended notification");
  if (message.data.payload.account_id !== source.account) throw unauthorized();
  const row = message.data.payload.object;
  await db.transaction(async (tx) => {
    const [current] = await tx.select().from(sources).where(eq(sources.id, source.id)).for("update");
    if (!current || current.version !== source.version) throw unauthorized();
    await record(tx, current, row.id, row);
  });
  return { ok: true };
}

async function authorize(source: Installation, read: ReadJson) {
  const url = new URL("https://zoom.us/oauth/token");
  url.searchParams.set("grant_type", "account_credentials");
  url.searchParams.set("account_id", source.account);
  const auth = Buffer.from(source.clientId + ":" + decryptSecret(source.secret)).toString("base64");
  const response = await read(url, "Basic " + auth, true);
  return "Bearer " + z.object({ access_token: z.string().min(1) }).parse(response).access_token;
}

export async function discover(db: Db, sourceId: string, meetingId: string, read: ReadJson = readJson) {
  const [source] = await db.select().from(sources).where(eq(sources.id, sourceId));
  if (!source || source.provider !== "zoom" || !source.meetingIds.includes(meetingId)) return;
  const current = and(eq(sources.id, source.id), eq(sources.version, source.version));
  try {
    const url = new URL("https://api.zoom.us/v2/past_meetings/" + meetingId + "/instances");
    const result = z
      .object({ meetings: z.array(instance) })
      .parse(await read(url, await authorize(source, read)));
    await db.transaction(async (tx) => {
      if (!(await tx.select().from(sources).where(current).for("update"))[0]) return;
      for (const row of result.meetings) await record(tx, source, meetingId, row);
      await tx.update(sources).set({ checkedAt: new Date(), issue: null }).where(current);
    });
  } catch (error) {
    await db
      .update(sources)
      .set({ issue: failure(error) })
      .where(current);
  }
}

const reportPage = z.object({
  next_page_token: z.string().optional(),
  total_records: z.int().nonnegative().optional(),
  participants: z.array(
    z.object({
      status: z.enum(["in_meeting", "in_waiting_room"]),
      duration: z.int().nonnegative().optional(),
      id: z.string().max(128).nullish(),
      user_id: z.string().max(128).nullish(),
      user_email: z.string().max(320).nullish(),
    }),
  ),
});
/** Never publish partial results. A zero duration can indicate pending processing. */
export async function report(source: Installation, ref: string, read: ReadJson) {
  const auth = await authorize(source, read);
  const encoded = encodeURIComponent(ref);
  const url = new URL(
    "https://api.zoom.us/v2/past_meetings/" +
      (ref.includes("/") ? encodeURIComponent(encoded) : encoded) +
      "/participants",
  );
  url.searchParams.set("page_size", "300");
  const people = new Map<string, string | null>();
  const pages = new Set<string>();
  let total = 0,
    expected: number | undefined;
  for (;;) {
    const page = reportPage.parse(await read(url, auth));
    total += page.participants.length;
    expected ??= page.total_records;
    if (page.total_records !== undefined && expected !== page.total_records)
      throw new ImportFailure("report");
    for (const person of page.participants) {
      if (person.status !== "in_meeting") continue;
      if (!person.duration || (!person.id && !person.user_id)) throw new ImportFailure("report");
      const key = person.id ? "user:" + person.id : "join:" + person.user_id;
      const email = z.email().safeParse(person.user_email);
      const address = email.success ? email.data.toLowerCase() : null;
      // Conflicting email hints for one participant need review without a guessed identity.
      people.set(key, people.has(key) && people.get(key) !== address ? null : address);
    }
    const token = page.next_page_token;
    if (!token) break;
    if (pages.has(token) || pages.size >= 100) throw new ImportFailure("report");
    pages.add(token);
    url.searchParams.set("next_page_token", token);
  }
  if (!total || (expected !== undefined && expected !== total)) throw new ImportFailure("report");
  return people;
}

async function refresh(db: Db, source: Installation, o: Occurrence, read: ReadJson) {
  // Claim a lease before network I/O. Ignore a late response after a newer claim.
  const [claimed] = await db
    .update(occurrences)
    .set({ retryAt: sql`now()+interval '10 minutes'`, reportVersion: o.reportVersion + 1 })
    .where(
      and(
        eq(occurrences.id, o.id),
        eq(occurrences.reportVersion, o.reportVersion),
        lte(occurrences.retryAt, new Date()),
      ),
    )
    .returning();
  if (!claimed) return;
  const revision = claimed.reportVersion;
  const current = and(eq(occurrences.id, o.id), eq(occurrences.reportVersion, revision));
  try {
    const people = await report(source, o.ref, read);
    await db.transaction(async (tx) => {
      const [active] = await tx.select().from(sources).where(eq(sources.id, source.id)).for("update");
      if (
        active?.version !== source.version ||
        !(await tx.select().from(occurrences).where(current).for("update"))[0]
      )
        return;
      for (const [participantRef, email] of people)
        await observe(tx, o, { participantRef, email, confirmed: true, revision });
      await tx
        .update(evidence)
        .set({
          state: "withdrawn",
          email: null,
          emailHash: null,
          contactId: null,
          revision,
          updatedAt: new Date(),
          version: sql`${evidence.version}+1`,
        })
        .where(
          and(
            eq(evidence.occurrenceId, o.id),
            ne(evidence.revision, revision),
            inArray(evidence.state, ["linked", "pending"]),
          ),
        );
      await tx.update(occurrences).set({ issue: null, attempts: 0, retryAt: null }).where(current);
      await tx.update(sources).set({ checkedAt: new Date() }).where(eq(sources.id, source.id));
    });
  } catch (error) {
    const attempts = o.attempts + 1;
    const retryAt = attempts >= 10 ? null : new Date(Date.now() + Math.min(60, 2 ** attempts) * 60000);
    await db
      .update(occurrences)
      .set({ issue: failure(error), attempts, retryAt })
      .where(current);
  }
}

export async function syncZoom(db: Db, read: ReadJson = readJson) {
  const [source] = await db.select().from(sources).where(eq(sources.provider, "zoom"));
  if (!source) return;
  const due = await db
    .select()
    .from(occurrences)
    .where(
      and(
        eq(occurrences.sourceId, source.id),
        isNotNull(occurrences.meetingId),
        lte(occurrences.retryAt, new Date()),
      ),
    )
    .orderBy(occurrences.retryAt)
    .limit(10);
  for (const row of due) await refresh(db, source, row, read);
}
