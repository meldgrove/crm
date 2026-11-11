import { and, eq, sql } from "drizzle-orm";
import {
  RESERVED_FIELD_KEYS,
  REGISTRATION_FIELD_KEY,
  type EventSession,
  type EventSessionInput,
  type EventSessionPatch,
  type RegistrationField,
  type RegistrationFieldInput,
  type RegistrationFieldPatch,
} from "@crm/shared/api/events";
import type { DbOrTx } from "../../db/client";
import { eventRegistrationFields, eventSessions } from "../../db/schema";
import type { ServiceContext } from "../../core/context";
import { diff } from "../../core/audit";
import { conflict, fieldError, notFound, validationError } from "../../http/errors";
import {
  eventForRead,
  eventForWrite,
  loadQuestions,
  loadSessions,
  presentQuestion,
  presentSession,
  touchEvent,
} from "./service";

/**
 * Sessions (the programme) and registration questions of an event. Changes
 * count as changes of the event: they are audited on it and fire
 * `event.updated`.
 */

const cleanText = (value: string | null | undefined) =>
  value === undefined ? undefined : value === null || value.trim() === "" ? null : value.trim();

function checkSessionDates(startAt: Date, endAt: Date | null) {
  if (endAt && endAt.getTime() < startAt.getTime()) throw fieldError("endAt", "The end is before the start");
}

/** Every id of the event exactly once. */
function checkOrder(existing: string[], ids: string[]) {
  const unique = new Set(ids);
  if (
    unique.size !== ids.length ||
    unique.size !== existing.length ||
    existing.some((id) => !unique.has(id))
  ) {
    throw fieldError("ids", "List every item of the event exactly once");
  }
}

// ── Sessions ─────────────────────────────────────────────────────────────

export async function listSessions(ctx: ServiceContext, eventId: string): Promise<EventSession[]> {
  await eventForRead(ctx, eventId);
  return (await loadSessions(ctx.db, eventId)).map(presentSession);
}

export async function createSession(
  ctx: ServiceContext,
  eventId: string,
  input: EventSessionInput,
): Promise<EventSession> {
  return ctx.db.transaction(async (tx) => {
    await eventForWrite(ctx, tx, eventId);
    const startAt = new Date(input.startAt);
    const endAt = input.endAt ? new Date(input.endAt) : null;
    checkSessionDates(startAt, endAt);
    const [last] = await tx
      .select({ max: sql<number>`coalesce(max(${eventSessions.displayOrder}), -1)::int` })
      .from(eventSessions)
      .where(eq(eventSessions.eventId, eventId));
    const [row] = await tx
      .insert(eventSessions)
      .values({
        eventId,
        title: input.title.trim(),
        description: cleanText(input.description) ?? null,
        startAt,
        endAt,
        location: cleanText(input.location) ?? null,
        speakers: cleanText(input.speakers) ?? null,
        displayOrder: Number(last?.max ?? -1) + 1,
      })
      .returning();
    await touchEvent(tx, ctx, eventId, { sessions: [null, { added: row!.id, title: row!.title }] });
    return presentSession(row!);
  });
}

async function loadSession(tx: DbOrTx, eventId: string, sessionId: string) {
  const [row] = await tx
    .select()
    .from(eventSessions)
    .where(and(eq(eventSessions.id, sessionId), eq(eventSessions.eventId, eventId)))
    .for("update");
  if (!row) throw notFound("This session no longer exists");
  return row;
}

export async function updateSession(
  ctx: ServiceContext,
  eventId: string,
  sessionId: string,
  patch: EventSessionPatch,
): Promise<EventSession> {
  return ctx.db.transaction(async (tx) => {
    await eventForWrite(ctx, tx, eventId);
    const current = await loadSession(tx, eventId, sessionId);
    const values: Partial<typeof eventSessions.$inferInsert> = {};
    if (patch.title !== undefined) values.title = patch.title.trim();
    for (const key of ["description", "location", "speakers"] as const) {
      const value = cleanText(patch[key]);
      if (value !== undefined) values[key] = value;
    }
    if (patch.startAt !== undefined) values.startAt = new Date(patch.startAt);
    if (patch.endAt !== undefined) values.endAt = patch.endAt ? new Date(patch.endAt) : null;
    checkSessionDates(
      values.startAt ?? current.startAt,
      values.endAt !== undefined ? values.endAt : current.endAt,
    );
    const changes = diff(current as unknown as Record<string, unknown>, values as Record<string, unknown>);
    if (Object.keys(changes).length === 0) return presentSession(current);
    const [row] = await tx
      .update(eventSessions)
      .set(values)
      .where(eq(eventSessions.id, sessionId))
      .returning();
    await touchEvent(tx, ctx, eventId, { [`sessions.${sessionId}`]: changes });
    return presentSession(row!);
  });
}

export async function deleteSession(ctx: ServiceContext, eventId: string, sessionId: string): Promise<void> {
  await ctx.db.transaction(async (tx) => {
    await eventForWrite(ctx, tx, eventId);
    const current = await loadSession(tx, eventId, sessionId);
    await tx.delete(eventSessions).where(eq(eventSessions.id, sessionId));
    await touchEvent(tx, ctx, eventId, { sessions: [{ removed: sessionId, title: current.title }, null] });
  });
}

export async function orderSessions(
  ctx: ServiceContext,
  eventId: string,
  ids: string[],
): Promise<EventSession[]> {
  return ctx.db.transaction(async (tx) => {
    await eventForWrite(ctx, tx, eventId);
    const existing = await loadSessions(tx, eventId);
    checkOrder(
      existing.map((row) => row.id),
      ids,
    );
    for (const [index, id] of ids.entries()) {
      await tx.update(eventSessions).set({ displayOrder: index }).where(eq(eventSessions.id, id));
    }
    await touchEvent(tx, ctx, eventId, { sessionOrder: [existing.map((row) => row.id), ids] });
    return (await loadSessions(tx, eventId)).map(presentSession);
  });
}

// ── Registration questions ───────────────────────────────────────────────

/** A key from a label: lowercase ASCII with underscores ("Dietary needs?" → "dietary_needs"). */
export function keyFromLabel(label: string): string {
  const key = label
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/ß/g, "ss")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 50)
    .replace(/_+$/g, "");
  return /^[a-z]/.test(key) ? key : `q_${key || "question"}`.slice(0, 50);
}

function checkOptions(type: RegistrationFieldInput["type"], options: { value: string; label: string }[]) {
  if (type !== "select" && type !== "multi_select") return [];
  if (options.length === 0) throw fieldError("options", "Add at least one option");
  const values = options.map((option) => option.value.trim());
  if (new Set(values).size !== values.length) throw fieldError("options", "Options need different values");
  return options.map((option) => ({ value: option.value.trim(), label: option.label.trim() }));
}

export async function listQuestions(ctx: ServiceContext, eventId: string): Promise<RegistrationField[]> {
  await eventForRead(ctx, eventId);
  return (await loadQuestions(ctx.db, eventId)).map(presentQuestion);
}

export async function createQuestion(
  ctx: ServiceContext,
  eventId: string,
  input: RegistrationFieldInput,
): Promise<RegistrationField> {
  return ctx.db.transaction(async (tx) => {
    await eventForWrite(ctx, tx, eventId);
    const existing = await loadQuestions(tx, eventId);
    const taken = new Set(existing.map((row) => row.key));
    let key: string;
    if (input.key) {
      if ((RESERVED_FIELD_KEYS as readonly string[]).includes(input.key))
        throw fieldError("key", "This key is reserved");
      if (taken.has(input.key)) throw conflict("Another question of this event uses this key");
      key = input.key;
    } else {
      const base = keyFromLabel(input.label);
      key = base;
      for (let n = 2; taken.has(key) || (RESERVED_FIELD_KEYS as readonly string[]).includes(key); n++) {
        key = `${base}_${n}`;
      }
    }
    if (!REGISTRATION_FIELD_KEY.test(key))
      throw validationError({ key: ["Use lowercase letters, digits and _"] });
    const [row] = await tx
      .insert(eventRegistrationFields)
      .values({
        eventId,
        key,
        label: input.label.trim(),
        type: input.type,
        options: checkOptions(input.type, input.options ?? []),
        isRequired: input.isRequired ?? false,
        displayOrder: existing.reduce((max, question) => Math.max(max, question.displayOrder), -1) + 1,
      })
      .returning();
    await touchEvent(tx, ctx, eventId, { registrationFields: [null, { added: key, label: row!.label }] });
    return presentQuestion(row!);
  });
}

async function loadQuestion(tx: DbOrTx, eventId: string, questionId: string) {
  const [row] = await tx
    .select()
    .from(eventRegistrationFields)
    .where(and(eq(eventRegistrationFields.id, questionId), eq(eventRegistrationFields.eventId, eventId)))
    .for("update");
  if (!row) throw notFound("This question no longer exists");
  return row;
}

/** The key never changes: stored answers stay attached to the question. */
export async function updateQuestion(
  ctx: ServiceContext,
  eventId: string,
  questionId: string,
  patch: RegistrationFieldPatch,
): Promise<RegistrationField> {
  return ctx.db.transaction(async (tx) => {
    await eventForWrite(ctx, tx, eventId);
    const current = await loadQuestion(tx, eventId, questionId);
    const type = patch.type ?? current.type;
    const values: Partial<typeof eventRegistrationFields.$inferInsert> = {};
    if (patch.label !== undefined) values.label = patch.label.trim();
    if (patch.type !== undefined) values.type = patch.type;
    if (patch.isRequired !== undefined) values.isRequired = patch.isRequired;
    if (patch.options !== undefined || patch.type !== undefined) {
      values.options = checkOptions(type, patch.options ?? current.options);
    }
    const changes = diff(current as unknown as Record<string, unknown>, values as Record<string, unknown>);
    if (Object.keys(changes).length === 0) return presentQuestion(current);
    const [row] = await tx
      .update(eventRegistrationFields)
      .set(values)
      .where(eq(eventRegistrationFields.id, questionId))
      .returning();
    await touchEvent(tx, ctx, eventId, { [`registrationFields.${current.key}`]: changes });
    return presentQuestion(row!);
  });
}

/** Removes a question; answers already given stay on the registrations. */
export async function deleteQuestion(
  ctx: ServiceContext,
  eventId: string,
  questionId: string,
): Promise<void> {
  await ctx.db.transaction(async (tx) => {
    await eventForWrite(ctx, tx, eventId);
    const current = await loadQuestion(tx, eventId, questionId);
    await tx.delete(eventRegistrationFields).where(eq(eventRegistrationFields.id, questionId));
    await touchEvent(tx, ctx, eventId, {
      registrationFields: [{ removed: current.key, label: current.label }, null],
    });
  });
}

export async function orderQuestions(
  ctx: ServiceContext,
  eventId: string,
  ids: string[],
): Promise<RegistrationField[]> {
  return ctx.db.transaction(async (tx) => {
    await eventForWrite(ctx, tx, eventId);
    const existing = await loadQuestions(tx, eventId);
    checkOrder(
      existing.map((row) => row.id),
      ids,
    );
    for (const [index, id] of ids.entries()) {
      await tx
        .update(eventRegistrationFields)
        .set({ displayOrder: index })
        .where(eq(eventRegistrationFields.id, id));
    }
    await touchEvent(tx, ctx, eventId, { registrationFieldOrder: [existing.map((row) => row.key), null] });
    return (await loadQuestions(tx, eventId)).map(presentQuestion);
  });
}
