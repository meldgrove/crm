import { and, asc, eq, gt, gte, inArray, isNull, or, sql } from "drizzle-orm";
import type { RegistrationState, RegistrationStatus } from "@crm/shared/api/events";
import type { Locale } from "@crm/shared/locales";
import type { Db, DbOrTx } from "../../db/client";
import { eventRegistrations, events } from "../../db/schema";
import { systemPrincipal } from "../../auth/principal";
import type { ServiceContext } from "../../core/context";
import { audit } from "../../core/audit";
import { addressHash } from "../../core/crypto";
import { consumeRateLimit } from "../../http/rate-limit";
import { intakeContact } from "../contacts/intake";
import { decidePlace, promoteWaitlisted } from "./capacity";
import { CONFIRMATION_LIFETIME_MS, confirmationToken, tokenHash } from "./links";
import { sendRegistrantMail, type RegistrantMailKind } from "./mail";
import {
  PUBLIC_ACTOR,
  emitRegistrationChange,
  isPast,
  lockEvent,
  placesTaken,
  registrationActivity,
  registrationState,
  type EventRow,
  type RegistrationRow,
} from "./model";
import { mergeAnswers, type Answers } from "./questions";
import { newRegistrationColumns, newRegistrationId, statusColumns } from "./registrations";
import { loadQuestions } from "./service";

/**
 * Public registration, double opt-in and the registrant's own page. Nothing
 * here tells a visitor whether an address is known or registered: such
 * answers go by email to the address. Every step locks the event row first.
 */

/** Emails per address and hour from the public form, so nobody can flood someone's mailbox. */
const MAIL_PER_ADDRESS = 5;

/** Audit entries of public actions name the public form as the actor. */
const publicContext = (db: Db): ServiceContext => ({
  db,
  principal: systemPrincipal("Public registration"),
});

/** A published, cancelled or completed event by slug (drafts and deleted ones are not public). */
export async function findPublicEvent(db: DbOrTx, slug: string): Promise<EventRow | null> {
  if (!slug || slug.length > 200) return null;
  const [row] = await db
    .select()
    .from(events)
    .where(
      and(
        eq(events.slug, slug),
        isNull(events.deletedAt),
        inArray(events.status, ["published", "cancelled", "completed"]),
      ),
    )
    .limit(1);
  return row ?? null;
}

/** Published, listed events that have not ended, soonest first. */
export async function listPublicEvents(db: DbOrTx, now = new Date()): Promise<EventRow[]> {
  return db
    .select()
    .from(events)
    .where(
      and(
        isNull(events.deletedAt),
        eq(events.status, "published"),
        eq(events.isListed, true),
        or(gte(events.endAt, now), and(isNull(events.endAt), gte(events.startAt, now))),
      ),
    )
    .orderBy(asc(events.startAt), asc(events.id))
    .limit(200);
}

export async function publicState(db: DbOrTx, event: EventRow) {
  const taken = await placesTaken(db, event.id);
  return { taken, state: registrationState(event, taken) };
}

async function mailAllowed(db: DbOrTx, email: string): Promise<boolean> {
  const limit = await consumeRateLimit(
    db,
    `public:event-mail:${addressHash(email).slice(0, 32)}`,
    MAIL_PER_ADDRESS,
    3600,
  );
  return limit.allowed;
}

const ACTIVITY_TITLES: Partial<Record<RegistrationStatus, string>> = {
  pending: "Awaiting confirmation",
  registered: "Registered",
  waitlisted: "Waitlisted",
};

export type PublicRegistrationInput = {
  firstName: string;
  lastName: string;
  email: string;
  answers: Answers;
  locale: Locale;
};

/**
 * `POST /public/events/:slug/register`. A new address becomes a contact
 * owned by the event's owner and team; a known address is linked without
 * changing the contact (unverified match). With `requireConfirmation` the
 * registration waits, without a place, for the emailed link. An address
 * that already has a registration gets an email with its link instead;
 * registering again before confirming re-sends the confirmation link and
 * keeps the first answers.
 */
export async function registerPublic(
  db: Db,
  eventId: string,
  input: PublicRegistrationInput,
): Promise<
  { kind: "accepted"; requireConfirmation: boolean } | { kind: "unavailable"; state: RegistrationState }
> {
  return db.transaction(async (tx) => {
    const event = await lockEvent(tx, eventId);
    const { state } = await publicState(tx, event);
    if (state !== "open") return { kind: "unavailable", state };
    const email = input.email.trim().toLowerCase();
    const intake = await intakeContact(
      tx,
      {
        email,
        firstName: input.firstName,
        lastName: input.lastName,
        ownerId: event.ownerId,
        teamId: event.teamId,
        source: "Event registration",
      },
      PUBLIC_ACTOR,
    );
    const [existing] = await tx
      .select()
      .from(eventRegistrations)
      .where(and(eq(eventRegistrations.eventId, eventId), eq(eventRegistrations.contactId, intake.contactId)))
      .for("update");
    const now = new Date();
    const send = async (kind: RegistrantMailKind, registration: RegistrationRow) => {
      if (await mailAllowed(tx, email))
        await sendRegistrantMail(tx, kind, event, registration, { to: email });
    };

    if (existing) {
      if (existing.status === "pending" && !existing.invitedAt) {
        const [refreshed] = await tx
          .update(eventRegistrations)
          .set({
            confirmationTokenHash: tokenHash(confirmationToken(existing.id)),
            confirmationExpiresAt: new Date(now.getTime() + CONFIRMATION_LIFETIME_MS),
            updatedAt: now,
          })
          .where(eq(eventRegistrations.id, existing.id))
          .returning();
        await send("confirm-link", refreshed!);
      } else {
        await send(existing.status === "pending" ? "invitation-link" : "existing", existing);
      }
      return { kind: "accepted", requireConfirmation: event.requireConfirmation };
    }

    let status: RegistrationStatus = "pending";
    if (!event.requireConfirmation) {
      const decision = await decidePlace(tx, event);
      if (decision === "full") return { kind: "unavailable", state: "full" };
      status = decision;
    }
    const questions = await loadQuestions(tx, eventId);
    const ids = newRegistrationId();
    const [row] = await tx
      .insert(eventRegistrations)
      .values({
        ...ids,
        eventId,
        contactId: intake.contactId,
        ...newRegistrationColumns(status, now),
        rsvp: null,
        answers: mergeAnswers(questions, {}, input.answers),
        source: "public",
        locale: input.locale,
        unverifiedMatch: intake.outcome === "matched",
        ...(status === "pending"
          ? {
              confirmationTokenHash: tokenHash(confirmationToken(ids.id)),
              confirmationExpiresAt: new Date(now.getTime() + CONFIRMATION_LIFETIME_MS),
            }
          : {}),
      })
      .returning();
    await registrationActivity(tx, {
      registration: row!,
      event,
      title: ACTIVITY_TITLES[status]!,
      actor: PUBLIC_ACTOR,
    });
    await audit(tx, publicContext(db), {
      action: "create",
      entityType: "event_registration",
      entityId: row!.id,
      changes: {
        eventId,
        contactId: intake.contactId,
        status,
        source: "public",
        unverifiedMatch: row!.unverifiedMatch,
      },
    });
    if (status === "pending") {
      await send("confirm-link", row!);
    } else {
      await emitRegistrationChange(tx, row!.id, null, status);
      await send(status === "registered" ? "registered" : "waitlisted", row!);
    }
    return { kind: "accepted", requireConfirmation: event.requireConfirmation };
  });
}

// ── Confirmation ─────────────────────────────────────────────────────────

/** The pending registration of a valid, unexpired confirmation link, with its (active) event. */
export async function findByConfirmationToken(db: DbOrTx, token: string) {
  if (!token || token.length > 200) return null;
  const [row] = await db
    .select({ registration: eventRegistrations, event: events })
    .from(eventRegistrations)
    .innerJoin(events, eq(events.id, eventRegistrations.eventId))
    .where(
      and(
        eq(eventRegistrations.confirmationTokenHash, tokenHash(token)),
        eq(eventRegistrations.status, "pending"),
        gt(eventRegistrations.confirmationExpiresAt, sql`now()`),
        isNull(events.deletedAt),
      ),
    );
  return row ?? null;
}

const CONFIRMABLE: RegistrationState[] = ["open", "full"];

export type ConfirmOutcome =
  | { kind: "invalid" }
  | { kind: "closed"; event: EventRow }
  | { kind: "full"; event: EventRow }
  | { kind: "confirmed"; event: EventRow; status: "registered" | "waitlisted" };

/** Whether the link can confirm now (for the GET page); no state changes. */
export async function checkConfirmation(
  db: DbOrTx,
  token: string,
): Promise<ConfirmOutcome | { kind: "ready"; event: EventRow }> {
  const found = await findByConfirmationToken(db, token);
  if (!found) return { kind: "invalid" };
  const { state } = await publicState(db, found.event);
  if (!CONFIRMABLE.includes(state)) return { kind: "closed", event: found.event };
  return { kind: "ready", event: found.event };
}

/**
 * `POST /public/events/confirm`: the registrant proved the address. Takes a
 * free place or joins the waitlist, then emails the confirmation (with the
 * calendar file) and the manage link. A closed event confirms nothing.
 */
export async function confirmPublic(db: Db, token: string): Promise<ConfirmOutcome> {
  return db.transaction(async (tx) => {
    const found = await findByConfirmationToken(tx, token);
    if (!found) return { kind: "invalid" };
    const event = await lockEvent(tx, found.event.id);
    const [current] = await tx
      .select()
      .from(eventRegistrations)
      .where(eq(eventRegistrations.id, found.registration.id))
      .for("update");
    if (!current || current.status !== "pending" || current.confirmationTokenHash !== tokenHash(token)) {
      return { kind: "invalid" };
    }
    const { state } = await publicState(tx, event);
    if (!CONFIRMABLE.includes(state)) return { kind: "closed", event };
    const decision = await decidePlace(tx, event);
    if (decision === "full") return { kind: "full", event };
    const now = new Date();
    const [updated] = await tx
      .update(eventRegistrations)
      .set({ ...statusColumns(current, decision, now), updatedAt: now })
      .where(eq(eventRegistrations.id, current.id))
      .returning();
    await registrationActivity(tx, {
      registration: updated!,
      event,
      title: decision === "registered" ? "Registration confirmed" : "Waitlisted",
      actor: PUBLIC_ACTOR,
    });
    await audit(tx, publicContext(db), {
      action: "update",
      entityType: "event_registration",
      entityId: current.id,
      changes: { eventId: event.id, status: ["pending", decision], confirmed: true },
    });
    await emitRegistrationChange(tx, current.id, "pending", decision);
    await sendRegistrantMail(tx, decision, event, updated!);
    return { kind: "confirmed", event, status: decision };
  });
}

// ── The registrant's page ────────────────────────────────────────────────

export type ManageView = {
  registration: RegistrationRow;
  event: EventRow;
  /** Registered or waitlisted, never checked in, event not over: answers and cancel. */
  canEdit: boolean;
  /** An open invitation the registrant can answer. */
  canAnswer: boolean;
  /** Accepting is possible (registration open, or a waitlist). */
  canAccept: boolean;
};

export async function findByManageToken(db: DbOrTx, token: string): Promise<ManageView | null> {
  if (!token || token.length > 200) return null;
  const [row] = await db
    .select({ registration: eventRegistrations, event: events })
    .from(eventRegistrations)
    .innerJoin(events, eq(events.id, eventRegistrations.eventId))
    .where(and(eq(eventRegistrations.manageTokenHash, tokenHash(token)), isNull(events.deletedAt)));
  if (!row) return null;
  const { registration, event } = row;
  const over = event.status === "cancelled" || event.status === "completed" || isPast(event);
  const { state } = await publicState(db, event);
  return {
    registration,
    event,
    canEdit:
      !over &&
      (registration.status === "registered" || registration.status === "waitlisted") &&
      !registration.checkedInAt,
    canAnswer: !over && registration.status === "pending" && registration.invitedAt !== null,
    canAccept: state === "open",
  };
}

/** Answers carry every question of the form; null clears one (answers to removed questions stay). */
export type ManageAction =
  | { kind: "answers"; answers: Answers }
  | { kind: "cancel" }
  | { kind: "accept"; answers: Answers }
  | { kind: "decline" }
  | { kind: "maybe" };

export type ManageOutcome =
  | { kind: "invalid" }
  | { kind: "locked"; view: ManageView }
  | { kind: "saved"; view: ManageView }
  | { kind: "cancelled"; view: ManageView }
  | { kind: "accepted"; view: ManageView; status: "registered" | "waitlisted" }
  | { kind: "full"; view: ManageView }
  | { kind: "declined"; view: ManageView }
  | { kind: "maybe"; view: ManageView };

/**
 * `POST /public/events/manage`: the registrant updates answers (keeping their
 * place or waitlist position), cancels (freeing the place), or answers an
 * invitation. Checked-in, cancelled and no-show registrations are locked.
 */
export async function manageRegistration(
  db: Db,
  token: string,
  action: ManageAction,
): Promise<ManageOutcome> {
  return db.transaction(async (tx) => {
    const found = await findByManageToken(tx, token);
    if (!found) return { kind: "invalid" };
    const event = await lockEvent(tx, found.event.id);
    const view = await findByManageToken(tx, token);
    if (!view) return { kind: "invalid" };
    const [current] = await tx
      .select()
      .from(eventRegistrations)
      .where(eq(eventRegistrations.id, view.registration.id))
      .for("update");
    if (!current) return { kind: "invalid" };
    const now = new Date();
    const ctx = publicContext(db);
    const questions = await loadQuestions(tx, event.id);

    if (action.kind === "answers" || action.kind === "cancel") {
      if (!view.canEdit) return { kind: "locked", view };
      if (action.kind === "answers") {
        const answers = mergeAnswers(questions, current.answers as Answers, action.answers);
        await tx
          .update(eventRegistrations)
          .set({ answers, updatedAt: now })
          .where(eq(eventRegistrations.id, current.id));
        await audit(tx, ctx, {
          action: "update",
          entityType: "event_registration",
          entityId: current.id,
          changes: { eventId: event.id, answers: [current.answers, answers] },
        });
        await emitRegistrationChange(tx, current.id, current.status, current.status);
        return { kind: "saved", view: { ...view, registration: { ...current, answers } } };
      }
      const [updated] = await tx
        .update(eventRegistrations)
        .set({ ...statusColumns(current, "cancelled", now), updatedAt: now })
        .where(eq(eventRegistrations.id, current.id))
        .returning();
      await registrationActivity(tx, {
        registration: updated!,
        event,
        title: "Registration cancelled",
        actor: PUBLIC_ACTOR,
      });
      await audit(tx, ctx, {
        action: "update",
        entityType: "event_registration",
        entityId: current.id,
        changes: { eventId: event.id, status: [current.status, "cancelled"], byRegistrant: true },
      });
      await emitRegistrationChange(tx, current.id, current.status, "cancelled");
      await sendRegistrantMail(tx, "cancelled", event, updated!);
      if (current.status === "registered")
        await promoteWaitlisted(tx, event, PUBLIC_ACTOR, { exclude: [current.id] });
      return { kind: "cancelled", view: { ...view, registration: updated! } };
    }

    if (!view.canAnswer) return { kind: "locked", view };
    if (action.kind === "maybe") {
      await tx
        .update(eventRegistrations)
        .set({ rsvp: "maybe", updatedAt: now })
        .where(eq(eventRegistrations.id, current.id));
      return { kind: "maybe", view };
    }
    let next: "registered" | "waitlisted" | "cancelled" = "cancelled";
    if (action.kind === "accept") {
      if (!view.canAccept) return { kind: "full", view };
      const decision = await decidePlace(tx, event);
      if (decision === "full") return { kind: "full", view };
      next = decision;
    }
    const values = {
      ...statusColumns(current, next, now),
      rsvp: next === "cancelled" ? ("declined" as const) : ("accepted" as const),
      ...(action.kind === "accept"
        ? { answers: mergeAnswers(questions, current.answers as Answers, action.answers) }
        : {}),
      updatedAt: now,
    };
    const [updated] = await tx
      .update(eventRegistrations)
      .set(values)
      .where(eq(eventRegistrations.id, current.id))
      .returning();
    await registrationActivity(tx, {
      registration: updated!,
      event,
      title:
        next === "cancelled"
          ? "Invitation declined"
          : next === "registered"
            ? "Invitation accepted"
            : "Waitlisted",
      actor: PUBLIC_ACTOR,
    });
    await audit(tx, ctx, {
      action: "update",
      entityType: "event_registration",
      entityId: current.id,
      changes: { eventId: event.id, status: [current.status, next], rsvp: [current.rsvp, values.rsvp] },
    });
    await emitRegistrationChange(tx, current.id, current.status, next);
    if (next !== "cancelled") {
      await sendRegistrantMail(tx, next, event, updated!);
      return { kind: "accepted", view: { ...view, registration: updated! }, status: next };
    }
    return { kind: "declined", view: { ...view, registration: updated! } };
  });
}
