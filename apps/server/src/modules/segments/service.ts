import { moduleEnabled } from "../../core/modules";
import { roleAtLeast } from "@crm/shared/roles";
import { and, asc, count, eq, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
import type {
  ContactSegments,
  Segment,
  SegmentCreate,
  SegmentDetail,
  SegmentListQuery,
  SegmentMember,
  SegmentMembersChange,
  SegmentMembersQuery,
  SegmentMembersResult,
  SegmentPatch,
  SegmentPreview,
  SegmentPreviewInput,
  SegmentSnapshotInput,
  SegmentUsage,
} from "@crm/shared/api/segments";
import type { ListResponse } from "@crm/shared/api/common";
import { contactName } from "@crm/shared/format";
import type { DbOrTx } from "../../db/client";
import { contacts, mailings, objectGrants, segmentMembers, segments, teams, users } from "../../db/schema";
import { hasScope, requireRole, requireScope, type ServiceContext } from "../../core/context";
import { filterAccessible, grantCreatorAccess, requireAccess, visibleWhere } from "../../access/records";
import { seesEveryContact } from "../../access/contacts";
import { levelFor, type Grant } from "../../access/rule";
import { audit, diff } from "../../core/audit";
import { searchCondition } from "../../core/search-text";
import { systemPrincipal } from "../../auth/principal";
import { AppError, conflict, fieldError } from "../../http/errors";
import {
  contactFilterCondition,
  countAllMembers,
  countReadableMembers,
  evaluating,
  loadSegmentRow,
  matchingDynamicSegments,
  segmentCondition,
  type SegmentRow,
} from "./evaluate";

/**
 * Segments: static (explicit members) or dynamic (a saved contact filter).
 * Access follows the sharing rule for `segment`: members of the CRM create
 * segments; write access changes members and filters; manage access deletes.
 * Members and numbers shown to a principal are always limited to contacts it
 * can read; the stored count of all members is for those who can read them all.
 */

// ---------------------------------------------------------------- DTOs

async function grantsFor(db: DbOrTx, ids: string[]): Promise<Map<string, Grant[]>> {
  const result = new Map<string, Grant[]>();
  if (ids.length === 0) return result;
  const rows = await db
    .select({
      entityId: objectGrants.entityId,
      principalType: objectGrants.principalType,
      principalId: objectGrants.principalId,
      level: objectGrants.level,
    })
    .from(objectGrants)
    .where(and(eq(objectGrants.entityType, "segment"), inArray(objectGrants.entityId, ids)));
  for (const row of rows) result.set(row.entityId, [...(result.get(row.entityId) ?? []), row]);
  return result;
}

function segmentSummary(
  ctx: ServiceContext,
  row: Pick<SegmentRow, "id" | "name" | "type" | "ownerId" | "teamId">,
  grants: Map<string, Grant[]>,
) {
  return {
    id: row.id,
    name: row.name,
    type: row.type,
    access:
      levelFor(ctx.principal, {
        ownerId: row.ownerId,
        teamId: row.teamId,
        grants: grants.get(row.id) ?? [],
      }) ?? "read",
  };
}

async function toDtos(ctx: ServiceContext, rows: SegmentRow[]): Promise<Segment[]> {
  const ownerIds = [...new Set(rows.map((row) => row.ownerId).filter((id): id is string => id !== null))];
  const teamIds = [...new Set(rows.map((row) => row.teamId).filter((id): id is string => id !== null))];
  const [owners, teamRows, grants] = await Promise.all([
    ownerIds.length
      ? ctx.db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, ownerIds))
      : [],
    teamIds.length
      ? ctx.db.select({ id: teams.id, name: teams.name }).from(teams).where(inArray(teams.id, teamIds))
      : [],
    grantsFor(
      ctx.db,
      rows.map((row) => row.id),
    ),
  ]);
  const ownerNames = new Map(owners.map((row) => [row.id, row.name]));
  const teamNames = new Map(teamRows.map((row) => [row.id, row.name]));
  const own = seesEveryContact(ctx.principal) ? null : await countReadableMembers(ctx, rows);
  const now = new Date().toISOString();
  return rows.map((row) => ({
    ...segmentSummary(ctx, row, grants),
    description: row.description,
    filters: row.type === "dynamic" ? (row.filters ?? { connector: "and", groups: [] }) : null,
    memberCount: own ? (own.get(row.id) ?? 0) : row.memberCount,
    countedAt: own ? (own.has(row.id) ? now : null) : (row.countedAt?.toISOString() ?? null),
    owner: row.ownerId ? { id: row.ownerId, label: ownerNames.get(row.ownerId) ?? "" } : null,
    team: row.teamId ? { id: row.teamId, label: teamNames.get(row.teamId) ?? "" } : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }));
}

/** What the person sees of a contact in member lists and previews. */
const memberColumns = {
  id: contacts.id,
  firstName: contacts.firstName,
  lastName: contacts.lastName,
  email: contacts.email,
  emailStatus: contacts.emailStatus,
};

type MemberRow = {
  id: string;
  firstName: string | null;
  lastName: string | null;
  email: string | null;
  emailStatus: string;
  addedAt?: Date | null;
};

function toMember(row: MemberRow): SegmentMember {
  return {
    id: row.id,
    name: contactName(row) || row.email || "",
    email: row.email,
    emailStatus: row.emailStatus,
    addedAt: row.addedAt?.toISOString() ?? null,
  };
}

const memberOrder = [
  sql`lower(coalesce(${contacts.lastName}, ''))`,
  sql`lower(coalesce(${contacts.firstName}, ''))`,
  asc(contacts.id),
];

// ---------------------------------------------------------------- helpers

/** Recounts the stored member count of a segment (every active contact, not only readable ones). */
export async function refreshMemberCount(
  db: DbOrTx,
  segment: Pick<SegmentRow, "id" | "type" | "filters">,
): Promise<number | null> {
  let total: number;
  try {
    // Nested, so that a filter the database refuses doesn't end the caller's transaction.
    total = await db.transaction((inner) =>
      countAllMembers({ db: inner, principal: systemPrincipal("Segments") }, segment),
    );
  } catch (error) {
    // A filter that no longer evaluates keeps its last count.
    if (error instanceof AppError && error.status === 422) return null;
    throw error;
  }
  await db
    .update(segments)
    .set({ memberCount: total, countedAt: new Date() })
    .where(eq(segments.id, segment.id));
  return total;
}

/** Whether the principal may file a segment under the team. */
async function teamAllowed(ctx: ServiceContext, teamId: string): Promise<boolean> {
  const [team] = await ctx.db.select({ id: teams.id }).from(teams).where(eq(teams.id, teamId));
  const principal = ctx.principal;
  return (
    !!team &&
    (principal.kind === "system" ||
      roleAtLeast(principal.role, "admin") ||
      principal.role === "manager" ||
      (principal.kind === "user" && principal.teamIds.includes(teamId)))
  );
}

async function checkTeam(ctx: ServiceContext, teamId: string | null | undefined) {
  if (teamId && !(await teamAllowed(ctx, teamId))) throw fieldError("teamId", "Choose one of your teams");
}

/** Checks a submitted filter (422 on the `filters` field when a rule doesn't fit its field). */
async function checkFilters(ctx: ServiceContext, filters: SegmentCreate["filters"]) {
  await contactFilterCondition(ctx, filters);
}

/** Adds readable contacts to a static segment. Returns the number added and the skipped ids. */
async function addMembers(
  tx: DbOrTx,
  ctx: ServiceContext,
  segmentId: string,
  contactIds: string[],
): Promise<{ changed: number; skipped: string[] }> {
  const unique = [...new Set(contactIds)];
  const readable = await filterAccessible(ctx, "contact", unique, "read", tx);
  const skipped = unique.filter((id) => !readable.has(id));
  if (readable.size === 0) return { changed: 0, skipped };
  const addedBy = ctx.principal.kind === "user" ? ctx.principal.id : null;
  const inserted = await tx
    .insert(segmentMembers)
    .values([...readable].map((contactId) => ({ segmentId, contactId, addedBy })))
    .onConflictDoNothing()
    .returning({ contactId: segmentMembers.contactId });
  return { changed: inserted.length, skipped };
}

// ---------------------------------------------------------------- reads

/** Static links and live filter matches, limited to the caller's visible segments. */
export async function contactSegments(ctx: ServiceContext, contactId: string): Promise<ContactSegments> {
  requireScope(ctx, "segments:read");
  requireScope(ctx, "contacts:read");
  await requireAccess(ctx, "contact", contactId, "read");
  const linked = ctx.db
    .select({ id: segmentMembers.segmentId })
    .from(segmentMembers)
    .where(eq(segmentMembers.contactId, contactId));
  const candidates = await ctx.db
    .select({
      id: segments.id,
      name: segments.name,
      type: segments.type,
      filters: segments.filters,
      ownerId: segments.ownerId,
      teamId: segments.teamId,
    })
    .from(segments)
    .where(
      and(
        visibleWhere(ctx, "segment", "read"),
        or(eq(segments.type, "dynamic"), inArray(segments.id, linked)),
      ),
    )
    .orderBy(sql`lower(${segments.name})`, asc(segments.id));
  const { matches, incomplete } = await matchingDynamicSegments(
    ctx,
    contactId,
    candidates.filter((row) => row.type === "dynamic"),
  );
  const memberships = candidates.filter((row) => row.type === "static" || matches.has(row.id));
  const grants = await grantsFor(
    ctx.db,
    memberships.map((row) => row.id),
  );
  return { items: memberships.map((row) => segmentSummary(ctx, row, grants)), incomplete };
}

export async function listSegments(
  ctx: ServiceContext,
  query: SegmentListQuery,
): Promise<ListResponse<Segment>> {
  requireScope(ctx, "segments:read");
  const conditions: (SQL | undefined)[] = [visibleWhere(ctx, "segment", query.minAccess ?? "read")];
  if (query.type) conditions.push(eq(segments.type, query.type));
  if (query.q) {
    conditions.push(
      searchCondition(
        sql`coalesce(crm_fold(concat_ws(' ', ${segments.name}, ${segments.description})), '')`,
        query.q,
      ),
    );
  }
  const where = and(...conditions);
  const [total] = await ctx.db.select({ count: count() }).from(segments).where(where);
  const rows = await ctx.db
    .select()
    .from(segments)
    .where(where)
    .orderBy(sql`lower(${segments.name})`, asc(segments.id))
    .limit(query.pageSize)
    .offset((query.page - 1) * query.pageSize);
  return {
    items: await toDtos(ctx, rows),
    total: total?.count ?? 0,
    page: query.page,
    pageSize: query.pageSize,
  };
}

/** Why a dynamic segment's filter can't be evaluated now, or null. */
async function filterProblem(ctx: ServiceContext, row: SegmentRow): Promise<string | null> {
  if (row.type !== "dynamic") return null;
  try {
    await segmentCondition(ctx, row);
    return null;
  } catch (error) {
    if (error instanceof AppError && error.status === 422) return error.message;
    throw error;
  }
}

export async function getSegment(ctx: ServiceContext, id: string): Promise<SegmentDetail> {
  requireScope(ctx, "segments:read");
  await requireAccess(ctx, "segment", id, "read");
  const row = await loadSegmentRow(ctx.db, id);
  const [dto] = await toDtos(ctx, [row]);
  return { ...dto!, filterProblem: await filterProblem(ctx, row) };
}

/** Contacts of a segment the principal can read: paged, searchable, sorted by name. */
export async function listMembers(
  ctx: ServiceContext,
  id: string,
  query: SegmentMembersQuery,
): Promise<ListResponse<SegmentMember>> {
  requireScope(ctx, "segments:read");
  requireScope(ctx, "contacts:read");
  await requireAccess(ctx, "segment", id, "read");
  const row = await loadSegmentRow(ctx.db, id);
  const conditions: (SQL | undefined)[] = [visibleWhere(ctx, "contact", "read")];
  if (query.q) conditions.push(searchCondition(contacts.searchText, query.q));
  const where = and(...conditions, row.type === "dynamic" ? await segmentCondition(ctx, row) : undefined);
  const offset = (query.page - 1) * query.pageSize;
  if (row.type === "static") {
    const join = and(eq(segmentMembers.segmentId, id), eq(segmentMembers.contactId, contacts.id));
    const [total] = await ctx.db
      .select({ count: count() })
      .from(contacts)
      .innerJoin(segmentMembers, join)
      .where(where);
    const rows = await ctx.db
      .select({ ...memberColumns, addedAt: segmentMembers.addedAt })
      .from(contacts)
      .innerJoin(segmentMembers, join)
      .where(where)
      .orderBy(...memberOrder)
      .limit(query.pageSize)
      .offset(offset);
    return {
      items: rows.map(toMember),
      total: total?.count ?? 0,
      page: query.page,
      pageSize: query.pageSize,
    };
  }
  const [total, rows] = await evaluating(() =>
    Promise.all([
      ctx.db.select({ count: count() }).from(contacts).where(where),
      ctx.db
        .select(memberColumns)
        .from(contacts)
        .where(where)
        .orderBy(...memberOrder)
        .limit(query.pageSize)
        .offset(offset),
    ]),
  );
  return {
    items: rows.map(toMember),
    total: total[0]?.count ?? 0,
    page: query.page,
    pageSize: query.pageSize,
  };
}

/** Count and first matches of a filter, for the dynamic segment editor. */
export async function previewSegment(
  ctx: ServiceContext,
  input: SegmentPreviewInput,
): Promise<SegmentPreview> {
  requireScope(ctx, "segments:read");
  requireScope(ctx, "contacts:read");
  const condition = await contactFilterCondition(ctx, input.filters);
  const where = and(visibleWhere(ctx, "contact", "read"), condition);
  const [total, sample] = await evaluating(
    () =>
      Promise.all([
        ctx.db.select({ count: count() }).from(contacts).where(where),
        ctx.db
          .select(memberColumns)
          .from(contacts)
          .where(where)
          .orderBy(...memberOrder)
          .limit(10),
      ]),
    (reason) => fieldError("filters", `This filter can't be used: ${reason}`),
  );
  return { count: total[0]?.count ?? 0, sample: sample.map(toMember) };
}

/** Mailings that use a segment. An API key sees which ones only with `mailings:read`. */
export async function segmentUsage(ctx: ServiceContext, id: string): Promise<SegmentUsage> {
  requireScope(ctx, "segments:read");
  await requireAccess(ctx, "segment", id, "read");
  if (!(await moduleEnabled("mailings", ctx.db))) return { mailings: [], hidden: 0 };
  const usedBy = sql`${mailings.audience} ->> 'kind' = 'segment' and ${mailings.audience} ->> 'segmentId' = ${id}`;
  const [allMailings, readableMailings] = await Promise.all([
    ctx.db
      .select({ count: count() })
      .from(mailings)
      .where(and(isNull(mailings.deletedAt), usedBy)),
    ctx.db
      .select({ id: mailings.id, name: mailings.name, status: mailings.status })
      .from(mailings)
      .where(and(hasScope(ctx, "mailings:read") ? visibleWhere(ctx, "mailing", "read") : sql`false`, usedBy))
      .orderBy(sql`${mailings.createdAt} desc`)
      .limit(100),
  ]);
  const total = allMailings[0]?.count ?? 0;
  return {
    mailings: readableMailings,
    hidden: Math.max(0, total - readableMailings.length),
  };
}

// ---------------------------------------------------------------- writes

export async function createSegment(ctx: ServiceContext, input: SegmentCreate): Promise<SegmentDetail> {
  requireRole(ctx, "member");
  requireScope(ctx, "segments:write");
  if (input.type === "dynamic") {
    if (!input.filters) throw fieldError("filters", "Add the conditions of a dynamic segment");
    await checkFilters(ctx, input.filters);
  } else if (input.contactIds?.length) {
    requireScope(ctx, "contacts:read");
  }
  await checkTeam(ctx, input.teamId);
  const id = await ctx.db.transaction(async (tx) => {
    const [row] = await tx
      .insert(segments)
      .values({
        name: input.name,
        description: input.description || null,
        type: input.type,
        filters: input.type === "dynamic" ? input.filters! : null,
        ownerId: ctx.principal.kind === "user" ? ctx.principal.id : null,
        teamId: input.teamId ?? null,
      })
      .returning();
    await grantCreatorAccess(tx, ctx, "segment", row!.id);
    let added = 0;
    if (input.type === "static" && input.contactIds?.length) {
      added = (await addMembers(tx, ctx, row!.id, input.contactIds)).changed;
    }
    await refreshMemberCount(tx, row!);
    await audit(tx, ctx, {
      action: "create",
      entityType: "segment",
      entityId: row!.id,
      changes: {
        name: row!.name,
        type: row!.type,
        teamId: row!.teamId,
        ...(added ? { membersAdded: added } : {}),
      },
    });
    return row!.id;
  });
  return getSegment(ctx, id);
}

export async function updateSegment(
  ctx: ServiceContext,
  id: string,
  input: SegmentPatch,
): Promise<SegmentDetail> {
  requireScope(ctx, "segments:write");
  await requireAccess(ctx, "segment", id, input.teamId !== undefined ? "manage" : "write");
  const current = await loadSegmentRow(ctx.db, id);
  if (input.filters !== undefined) {
    if (current.type !== "dynamic") throw fieldError("filters", "Only dynamic segments have conditions");
    await checkFilters(ctx, input.filters);
  }
  if (input.teamId !== undefined) await checkTeam(ctx, input.teamId);
  await ctx.db.transaction(async (tx) => {
    const before = await loadSegmentRow(tx, id);
    const changes = {
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.description !== undefined ? { description: input.description || null } : {}),
      ...(input.filters !== undefined ? { filters: input.filters } : {}),
      ...(input.teamId !== undefined ? { teamId: input.teamId } : {}),
    };
    const [after] = await tx
      .update(segments)
      .set({ ...changes, updatedAt: new Date() })
      .where(eq(segments.id, id))
      .returning();
    if (input.filters !== undefined) await refreshMemberCount(tx, after!);
    await audit(tx, ctx, {
      action: "update",
      entityType: "segment",
      entityId: id,
      changes: diff(before, changes),
    });
  });
  return getSegment(ctx, id);
}

export async function deleteSegment(ctx: ServiceContext, id: string): Promise<void> {
  requireScope(ctx, "segments:write");
  await requireAccess(ctx, "segment", id, "manage");
  await ctx.db.transaction(async (tx) => {
    // Lock the segment so a mailing can't start with it while it is deleted.
    await tx.select({ id: segments.id }).from(segments).where(eq(segments.id, id)).for("update");
    const [mailing] = await tx
      .select({ id: mailings.id })
      .from(mailings)
      .where(
        and(
          isNull(mailings.deletedAt),
          inArray(mailings.status, ["scheduled"]),
          sql`${mailings.audience} ->> 'kind' = 'segment' and ${mailings.audience} ->> 'segmentId' = ${id}`,
        ),
      )
      .limit(1);
    if (mailing) {
      throw conflict("A scheduled mailing uses this segment. Change or cancel it first.");
    }
    await tx
      .update(segments)
      .set({ deletedAt: new Date(), updatedAt: new Date() })
      .where(eq(segments.id, id));
    await audit(tx, ctx, { action: "delete", entityType: "segment", entityId: id });
  });
}

async function changeMembers(
  ctx: ServiceContext,
  id: string,
  input: SegmentMembersChange,
  change: "add" | "remove",
): Promise<SegmentMembersResult> {
  requireScope(ctx, "segments:write");
  requireScope(ctx, "contacts:read");
  await requireAccess(ctx, "segment", id, "write");
  const row = await loadSegmentRow(ctx.db, id);
  if (row.type !== "static") {
    throw conflict("Dynamic segments update themselves. Change the conditions instead.");
  }
  return ctx.db.transaction(async (tx) => {
    let result: { changed: number; skipped: string[] };
    if (change === "add") {
      result = await addMembers(tx, ctx, id, input.contactIds);
    } else {
      const unique = [...new Set(input.contactIds)];
      const readable = await filterAccessible(ctx, "contact", unique, "read", tx);
      const removed = readable.size
        ? await tx
            .delete(segmentMembers)
            .where(and(eq(segmentMembers.segmentId, id), inArray(segmentMembers.contactId, [...readable])))
            .returning({ contactId: segmentMembers.contactId })
        : [];
      result = { changed: removed.length, skipped: unique.filter((contactId) => !readable.has(contactId)) };
    }
    if (result.changed > 0) {
      await tx.update(segments).set({ updatedAt: new Date() }).where(eq(segments.id, id));
      await audit(tx, ctx, {
        action: "update",
        entityType: "segment",
        entityId: id,
        changes: { [change === "add" ? "membersAdded" : "membersRemoved"]: result.changed },
      });
    }
    const total = (await refreshMemberCount(tx, row)) ?? row.memberCount;
    if (seesEveryContact(ctx.principal)) return { ...result, memberCount: total };
    const own = await countReadableMembers({ db: tx, principal: ctx.principal }, [row]);
    return { ...result, memberCount: own.get(id) ?? 0 };
  });
}

export function addSegmentMembers(ctx: ServiceContext, id: string, input: SegmentMembersChange) {
  return changeMembers(ctx, id, input, "add");
}

export function removeSegmentMembers(ctx: ServiceContext, id: string, input: SegmentMembersChange) {
  return changeMembers(ctx, id, input, "remove");
}

/**
 * Copies the current members of a segment (the ones the principal can read)
 * into a new static segment owned by the principal.
 */
export async function snapshotSegment(
  ctx: ServiceContext,
  id: string,
  input: SegmentSnapshotInput,
): Promise<SegmentDetail> {
  requireRole(ctx, "member");
  requireScope(ctx, "segments:write");
  requireScope(ctx, "contacts:read");
  await requireAccess(ctx, "segment", id, "read");
  const source = await loadSegmentRow(ctx.db, id);
  const condition = await segmentCondition(ctx, source);
  const name = input.name ?? `${source.name} (${new Date().toISOString().slice(0, 10)})`.slice(0, 200);
  // The copy stays with the team only where the principal may file segments.
  const teamId = source.teamId && (await teamAllowed(ctx, source.teamId)) ? source.teamId : null;
  const newId = await ctx.db.transaction(async (tx) => {
    const [row] = await tx
      .insert(segments)
      .values({
        name,
        description: source.description,
        type: "static",
        filters: null,
        ownerId: ctx.principal.kind === "user" ? ctx.principal.id : null,
        teamId,
      })
      .returning();
    await grantCreatorAccess(tx, ctx, "segment", row!.id);
    const addedBy = ctx.principal.kind === "user" ? ctx.principal.id : null;
    const copied = await evaluating(() =>
      tx.execute(sql`
        insert into ${segmentMembers} (segment_id, contact_id, added_by)
        select ${row!.id}::uuid, ${contacts.id}, ${addedBy}::uuid from ${contacts}
        where ${and(visibleWhere(ctx, "contact", "read"), condition)!}
        on conflict do nothing`),
    );
    await refreshMemberCount(tx, row!);
    await audit(tx, ctx, {
      action: "create",
      entityType: "segment",
      entityId: row!.id,
      changes: { name, type: "static", snapshotOf: id, membersAdded: copied.rowCount ?? 0 },
    });
    return row!.id;
  });
  return getSegment(ctx, newId);
}

/** Hourly: recounts every active segment (filters that no longer work keep their count). */
export async function refreshAllMemberCounts(
  ctx: ServiceContext,
): Promise<{ refreshed: number; failed: number }> {
  const rows = await ctx.db
    .select({ id: segments.id, type: segments.type, filters: segments.filters })
    .from(segments)
    .where(isNull(segments.deletedAt))
    .orderBy(asc(segments.id));
  let refreshed = 0;
  let failed = 0;
  for (const row of rows) {
    const total = await refreshMemberCount(ctx.db, row);
    if (total === null) failed++;
    else refreshed++;
  }
  return { refreshed, failed };
}
