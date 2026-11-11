import { and, asc, eq, isNotNull, isNull, sql, type SQL } from "drizzle-orm";
import type { CreateTeam, SetTeamMember, Team, TeamDetail, UpdateTeam } from "@crm/shared/api/teams";
import type { DbOrTx, Tx } from "../../db/client";
import { teamMembers, teams, users } from "../../db/schema";
import { audit, diff } from "../../core/audit";
import { requireAdmin, requireScope, type ServiceContext } from "../../core/context";
import { conflict, fieldError, notFound } from "../../http/errors";
import { auditMembership, iso } from "../users/service";

const memberCount = sql<number>`(select count(*)::int from team_members tm join users u on u.id = tm.user_id where tm.team_id = ${sql.raw(`"teams"."id"`)} and u.is_active)`;

const teamColumns = {
  id: teams.id,
  name: teams.name,
  description: teams.description,
  color: teams.color,
  archivedAt: teams.archivedAt,
  createdAt: teams.createdAt,
  updatedAt: teams.updatedAt,
  memberCount,
};

type TeamRow = {
  id: string;
  name: string;
  description: string | null;
  color: string | null;
  archivedAt: Date | null;
  memberCount: number;
};

function toTeam(row: TeamRow): Team {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    color: row.color,
    archived: row.archivedAt !== null,
    archivedAt: iso(row.archivedAt),
    memberCount: Number(row.memberCount),
  };
}

/** Teams can be read by every signed-in person and by API keys with `metadata:read`. */
function requireTeamReader(ctx: ServiceContext) {
  requireScope(ctx, "metadata:read");
}

export async function listTeams(
  ctx: ServiceContext,
  query: { archived?: "true" | "false" },
): Promise<Team[]> {
  requireTeamReader(ctx);
  const where: SQL | undefined =
    query.archived === "true"
      ? isNotNull(teams.archivedAt)
      : query.archived === "false"
        ? isNull(teams.archivedAt)
        : undefined;
  const rows = await ctx.db
    .select(teamColumns)
    .from(teams)
    .where(where)
    .orderBy(sql`${teams.archivedAt} is not null`, asc(sql`lower(${teams.name})`));
  return rows.map(toTeam);
}

async function loadTeam(db: DbOrTx, id: string): Promise<TeamDetail> {
  const [row] = await db.select(teamColumns).from(teams).where(eq(teams.id, id));
  if (!row) throw notFound();
  const members = await db
    .select({
      userId: users.id,
      name: users.name,
      email: users.email,
      role: teamMembers.role,
      userRole: users.role,
      isActive: users.isActive,
      joinedAt: teamMembers.joinedAt,
    })
    .from(teamMembers)
    .innerJoin(users, eq(users.id, teamMembers.userId))
    .where(eq(teamMembers.teamId, id))
    .orderBy(sql`${teamMembers.role} = 'lead' desc`, asc(sql`lower(${users.name})`));
  return {
    ...toTeam(row),
    createdAt: iso(row.createdAt)!,
    updatedAt: iso(row.updatedAt)!,
    members: members.map((member) => ({ ...member, joinedAt: iso(member.joinedAt)! })),
  };
}

export async function getTeam(ctx: ServiceContext, id: string): Promise<TeamDetail> {
  requireTeamReader(ctx);
  return loadTeam(ctx.db, id);
}

async function assertNameFree(tx: Tx, name: string, exceptId?: string) {
  const [clash] = await tx
    .select({ id: teams.id })
    .from(teams)
    .where(
      and(sql`lower(${teams.name}) = lower(${name})`, exceptId ? sql`${teams.id} <> ${exceptId}` : undefined),
    );
  if (clash) throw fieldError("name", "A team with this name already exists");
}

const teamAudit = (id: string) => ({ category: "security" as const, entityType: "team", entityId: id });

export async function createTeam(ctx: ServiceContext, input: CreateTeam): Promise<TeamDetail> {
  requireAdmin(ctx);
  const id = await ctx.db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('crm.teams'))`);
    await assertNameFree(tx, input.name);
    const [team] = await tx
      .insert(teams)
      .values({ name: input.name, description: input.description || null, color: input.color ?? null })
      .returning({ id: teams.id });
    await audit(tx, ctx, {
      ...teamAudit(team!.id),
      action: "team.created",
      changes: { name: input.name, description: input.description ?? null, color: input.color ?? null },
    });
    return team!.id;
  });
  return loadTeam(ctx.db, id);
}

export async function updateTeam(ctx: ServiceContext, id: string, input: UpdateTeam): Promise<TeamDetail> {
  requireAdmin(ctx);
  await ctx.db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('crm.teams'))`);
    const [team] = await tx.select().from(teams).where(eq(teams.id, id)).for("update");
    if (!team) throw notFound();
    if (input.name !== undefined && input.name.toLowerCase() !== team.name.toLowerCase()) {
      await assertNameFree(tx, input.name, id);
    }
    const next: Record<string, unknown> = {};
    if (input.name !== undefined) next.name = input.name;
    if (input.description !== undefined) next.description = input.description || null;
    if (input.color !== undefined) next.color = input.color;
    const changes = diff(team, next);
    if (Object.keys(changes).length === 0) return;
    await tx
      .update(teams)
      .set({ ...next, updatedAt: new Date() })
      .where(eq(teams.id, id));
    await audit(tx, ctx, { ...teamAudit(id), action: "team.updated", changes });
  });
  return loadTeam(ctx.db, id);
}

export async function setArchived(ctx: ServiceContext, id: string, archived: boolean): Promise<TeamDetail> {
  requireAdmin(ctx);
  await ctx.db.transaction(async (tx) => {
    const [team] = await tx.select().from(teams).where(eq(teams.id, id)).for("update");
    if (!team) throw notFound();
    if ((team.archivedAt !== null) === archived) return;
    await tx
      .update(teams)
      .set({ archivedAt: archived ? new Date() : null, updatedAt: new Date() })
      .where(eq(teams.id, id));
    await audit(tx, ctx, {
      ...teamAudit(id),
      action: archived ? "team.archived" : "team.unarchived",
      changes: { name: team.name },
    });
  });
  return loadTeam(ctx.db, id);
}

/**
 * Rows that still point at the team: every foreign key to `teams` (except
 * memberships), plus sharing grants and field permissions that name it.
 */
export async function countTeamReferences(db: DbOrTx, id: string): Promise<number> {
  const keys = await db.execute<{ schema: string; table: string; column: string }>(sql`
    select n.nspname as schema, cl.relname as table, a.attname as column
    from pg_constraint c
    join pg_class cl on cl.oid = c.conrelid
    join pg_namespace n on n.oid = cl.relnamespace
    join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
    where c.contype = 'f' and c.confrelid = 'public.teams'::regclass and array_length(c.conkey, 1) = 1
      and cl.relname <> 'team_members'`);
  let total = 0;
  for (const key of keys.rows) {
    const result = await db.execute<{ count: number }>(
      sql`select count(*)::int as count from ${sql.identifier(key.schema)}.${sql.identifier(key.table)} where ${sql.identifier(key.column)} = ${id}`,
    );
    total += Number(result.rows[0]?.count ?? 0);
  }
  const grants = await db.execute<{ count: number }>(sql`
    select (select count(*)::int from object_grants where principal_type = 'team' and principal_id = ${id})
         + (select count(*)::int from field_permissions where principal_type = 'team' and principal_id = ${id}) as count`);
  return total + Number(grants.rows[0]?.count ?? 0);
}

export async function deleteTeam(ctx: ServiceContext, id: string): Promise<void> {
  requireAdmin(ctx);
  await ctx.db.transaction(async (tx) => {
    const [team] = await tx.select().from(teams).where(eq(teams.id, id)).for("update");
    if (!team) throw notFound();
    const references = await countTeamReferences(tx, id);
    if (references > 0) {
      throw conflict(
        `This team is still used by ${references} ${references === 1 ? "record or setting" : "records or settings"}. Archive it instead.`,
      );
    }
    const members = await tx
      .select({ id: users.id, name: users.name, role: teamMembers.role })
      .from(teamMembers)
      .innerJoin(users, eq(users.id, teamMembers.userId))
      .where(eq(teamMembers.teamId, id));
    await tx.delete(teams).where(eq(teams.id, id));
    await audit(tx, ctx, {
      ...teamAudit(id),
      action: "team.deleted",
      changes: { name: team.name, members: members.map((member) => member.name) },
    });
    for (const member of members) {
      await auditMembership(tx, ctx, "team.member_removed", { id, name: team.name }, member, {
        role: member.role,
      });
    }
  });
}

export async function setTeamMember(
  ctx: ServiceContext,
  teamId: string,
  userId: string,
  input: SetTeamMember,
): Promise<TeamDetail> {
  requireAdmin(ctx);
  const role = input.role ?? "member";
  await ctx.db.transaction(async (tx) => {
    const [team] = await tx.select().from(teams).where(eq(teams.id, teamId)).for("update");
    if (!team) throw notFound();
    if (team.archivedAt) throw conflict("Unarchive the team before changing its members");
    const [person] = await tx
      .select({ id: users.id, name: users.name })
      .from(users)
      .where(eq(users.id, userId));
    if (!person) throw notFound("This person doesn't exist");
    const [existing] = await tx
      .select({ role: teamMembers.role })
      .from(teamMembers)
      .where(and(eq(teamMembers.teamId, teamId), eq(teamMembers.userId, userId)));
    if (!existing) {
      await tx.insert(teamMembers).values({ teamId, userId, role });
      await auditMembership(tx, ctx, "team.member_added", team, person, { role });
    } else if (existing.role !== role) {
      await tx
        .update(teamMembers)
        .set({ role })
        .where(and(eq(teamMembers.teamId, teamId), eq(teamMembers.userId, userId)));
      await auditMembership(tx, ctx, "team.member_role_changed", team, person, {
        role: [existing.role, role],
      });
    }
  });
  return loadTeam(ctx.db, teamId);
}

export async function removeTeamMember(
  ctx: ServiceContext,
  teamId: string,
  userId: string,
): Promise<TeamDetail> {
  requireAdmin(ctx);
  await ctx.db.transaction(async (tx) => {
    const [team] = await tx.select().from(teams).where(eq(teams.id, teamId)).for("update");
    if (!team) throw notFound();
    const removed = await tx
      .delete(teamMembers)
      .where(and(eq(teamMembers.teamId, teamId), eq(teamMembers.userId, userId)))
      .returning({ role: teamMembers.role });
    if (removed.length === 0) throw notFound("This person isn't a member of the team");
    const [person] = await tx
      .select({ id: users.id, name: users.name })
      .from(users)
      .where(eq(users.id, userId));
    await auditMembership(tx, ctx, "team.member_removed", team, person ?? { id: userId, name: "" }, {
      role: removed[0]!.role,
    });
  });
  return loadTeam(ctx.db, teamId);
}
