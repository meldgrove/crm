import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import type {
  ConfirmedMeeting,
  MeetingEntry,
  MeetingPreview,
  MeetingReceipt,
} from "@crm/shared/api/appointments";
import { contactName } from "@crm/shared/format";
import { requireAccess } from "../../access/records";
import { actorOf } from "../../auth/principal";
import { loadUserPrincipal } from "../../auth/resolve";
import { config } from "../../config";
import { addActivity } from "../../core/activities";
import { audit } from "../../core/audit";
import { requireRole, requireUser, type ServiceContext } from "../../core/context";
import type { Tx } from "../../db/client";
import { activities, contacts, meetingActivityReceipts as receipts, objectGrants } from "../../db/schema";
import { conflict, fieldError, forbidden, notFound } from "../../http/errors";

// A short-lived, single-change permission, signed for a particular person,
// installation, contact, audience and exact content. No API key, delegated
// contact lookup token or meeting invitation can be used to post an entry.
const PERMISSION = "meeting-activities:write";
const windowMs = 10 * 60 * 1000;
const digest = (entry: MeetingEntry) => createHash("sha256").update(JSON.stringify(entry)).digest("hex");

function validate(entry: MeetingEntry) {
  if (Date.parse(entry.occurredAt) > Date.now()) throw fieldError("occurredAt", "Choose a past meeting");
  const ref = entry.sourceRef;
  if (entry.source === "manual" && ref === null) return;
  if (entry.source === "calendar" && ref && /^[\w.+@=-]{1,512}$/.test(ref)) return;
  if (ref && URL.canParse(ref)) {
    const url = new URL(ref);
    if (url.protocol === "https:" && !url.username && !url.password && !url.hash) {
      if (
        entry.source === "hub" &&
        url.origin === config().HUB_ORIGIN &&
        !url.search &&
        /^\/meetings\/[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/.test(url.pathname)
      )
        return;
      if (
        entry.source === "calendar" &&
        ((url.hostname === "calendar.google.com" &&
          (/^\/calendar\/(?:u\/\d+\/)?r\/eventedit\/[\w-]+$/.test(url.pathname) ||
            (url.pathname === "/calendar/event" && !!url.searchParams.get("eid")))) ||
          (["outlook.office.com", "outlook.live.com", "outlook.office365.com"].includes(url.hostname) &&
            /^\/calendar\/(?:\d+\/)?(?:item|deeplink\/read)\/[^/]+$/.test(url.pathname)))
      )
        return;
    }
  }
  throw fieldError("sourceRef", "Choose one Hub log, calendar event link or calendar event UID");
}

async function writer(ctx: ServiceContext, tx: Tx) {
  const user = requireUser(ctx);
  if (user.via || !user.sessionId) throw forbidden();
  // Session or team access can be revoked while a retry waits on the operation lock.
  const current = await tx.execute<{ staff_revision: string | null }>(sql`
    SELECT s.staff_revision FROM users u JOIN sessions s ON s.user_id = u.id
    WHERE u.id = ${user.id} AND u.is_active AND s.id = ${user.sessionId}
      AND s.expires_at > clock_timestamp() FOR SHARE`);
  if (!current.rowCount) throw forbidden();
  await tx.execute(sql`SELECT FROM team_members tm JOIN teams t ON t.id=tm.team_id
    WHERE tm.user_id=${user.id} AND t.archived_at IS NULL FOR SHARE`);
  const live = await loadUserPrincipal(tx, user.id, user.sessionId, current.rows[0]!.staff_revision);
  if (!live) throw forbidden();
  const person = { ...ctx, principal: live };
  requireRole(person, "member");
  return person;
}

// Read access alone is insufficient. Lock the target before recomputing
// permission, including on retries. Bind changes in explicit grants too.
async function destination(ctx: ServiceContext, tx: Tx, id: string) {
  const [row] = await tx
    .select({
      id: contacts.id,
      firstName: contacts.firstName,
      lastName: contacts.lastName,
      email: contacts.email,
      version: contacts.version,
      ownerId: contacts.ownerId,
      teamId: contacts.teamId,
    })
    .from(contacts)
    .where(and(eq(contacts.id, id), isNull(contacts.deletedAt)))
    .for("share");
  if (!row) throw notFound();
  const grants = await tx
    .select({
      id: objectGrants.id,
      type: objectGrants.principalType,
      principal: objectGrants.principalId,
      level: objectGrants.level,
    })
    .from(objectGrants)
    .where(and(eq(objectGrants.entityType, "contact"), eq(objectGrants.entityId, id)))
    .orderBy(asc(objectGrants.id))
    .for("share");
  await requireAccess(ctx, "contact", id, "write", tx);
  return {
    contact: { id, name: contactName(row) || row.email || id },
    organizationWide: grants.some((g) => g.type === "team" && g.principal === null),
    policy: { version: row.version, ownerId: row.ownerId, teamId: row.teamId, grants },
  };
}

const installation = () => new URL(config().APP_URL).origin;
function sign(
  userId: string,
  entry: MeetingEntry,
  target: Awaited<ReturnType<typeof destination>>,
  expiresAt: string,
) {
  return createHmac("sha256", config().AUTH_SECRET)
    .update(JSON.stringify([PERMISSION, installation(), userId, entry, target, expiresAt]))
    .digest("base64url");
}

export async function preview(ctx: ServiceContext, entry: MeetingEntry): Promise<MeetingPreview> {
  return ctx.db.transaction(async (tx) => {
    const person = await writer(ctx, tx);
    validate(entry);
    const target = await destination(person, tx, entry.contactId);
    const expiresAt = new Date(Date.now() + windowMs).toISOString();
    return {
      entry,
      contact: target.contact,
      organizationWide: target.organizationWide,
      expiresAt,
      confirmation: sign(person.principal.id, entry, target, expiresAt),
    };
  });
}

export async function confirm(ctx: ServiceContext, input: ConfirmedMeeting): Promise<MeetingReceipt> {
  return ctx.db.transaction(async (tx) => {
    const { entry, expiresAt, confirmation } = input;
    const { operationId, contactId } = entry;
    const userId = requireUser(ctx).id;
    const origin = installation();
    // Serialise concurrent deliveries of this operation in PostgreSQL. The
    // composite primary key is the second guard against duplicate writes.
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${[origin, userId, operationId].join(":")},0))`,
    );
    const person = await writer(ctx, tx);
    const target = await destination(person, tx, contactId);
    const [receipt] = await tx
      .select()
      .from(receipts)
      .where(
        and(
          eq(receipts.operationId, operationId),
          eq(receipts.userId, userId),
          eq(receipts.installation, origin),
        ),
      );
    const hash = digest(entry);
    if (receipt) {
      if (receipt.digest !== hash) throw conflict("This operation was used for a different entry");
      const [original] = await tx
        .select({ id: activities.id })
        .from(activities)
        .where(
          and(
            eq(activities.id, receipt.activityId),
            eq(activities.entityType, "contact"),
            eq(activities.entityId, contactId),
            isNull(activities.deletedAt),
          ),
        );
      if (!original) throw notFound();
      await audit(tx, person, {
        action: "meeting_activity.replayed",
        entityType: "activity",
        entityId: receipt.activityId,
        changes: { client: "crm", source: entry.source },
      });
      return { activityId: receipt.activityId, replayed: true };
    }
    validate(entry);
    if (
      !input.confirmed ||
      Date.parse(expiresAt) <= Date.now() ||
      !timingSafeEqual(Buffer.from(confirmation), Buffer.from(sign(userId, entry, target, expiresAt)))
    )
      throw conflict("Review this meeting and its current audience again");
    const activityId = await addActivity(tx, {
      entityType: "contact",
      entityId: contactId,
      type: "meeting",
      title: entry.title,
      body: entry.text || null,
      occurredAt: new Date(entry.occurredAt),
      metadata: { source: entry.source },
      actor: actorOf(person.principal),
    });
    await tx.insert(receipts).values({ installation: origin, userId, operationId, digest: hash, activityId });
    await audit(tx, person, {
      action: "meeting_activity.created",
      entityType: "activity",
      entityId: activityId,
      changes: { client: "crm", source: entry.source },
    });
    return { activityId, replayed: false };
  });
}

// Correct an entry by retracting it and confirming a replacement. Keep the
// receipt so a delayed retry cannot bring a deleted activity back.
export async function retract(ctx: ServiceContext, id: string) {
  return ctx.db.transaction(async (tx) => {
    const person = await writer(ctx, tx);
    const [entry] = await tx
      .select()
      .from(activities)
      .where(
        and(
          eq(activities.id, id),
          eq(activities.type, "meeting"),
          eq(activities.entityType, "contact"),
          isNull(activities.deletedAt),
          sql`${activities.metadata}->>'source' IN ('manual','calendar','hub')`,
        ),
      )
      .for("update");
    if (!entry) throw notFound();
    const level = await requireAccess(person, "contact", entry.entityId, "write", tx);
    if (level !== "manage" && (entry.actorKind !== "user" || entry.actorId !== person.principal.id))
      throw forbidden();
    await tx
      .update(activities)
      .set({ deletedAt: new Date(), updatedAt: new Date() })
      .where(eq(activities.id, id));
    await audit(tx, person, {
      action: "meeting_activity.retracted",
      entityType: "activity",
      entityId: id,
      changes: { client: "crm" },
    });
    return { ok: true as const };
  });
}
