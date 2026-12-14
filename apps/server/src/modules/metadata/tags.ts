import { eq, sql, type SQL } from "drizzle-orm";
import type { Tag, TagInput } from "@crm/shared/api/metadata";
import type { DbOrTx } from "../../db/client";
import { contacts, deals, organizations, tags } from "../../db/schema";
import { requireAdmin, type ServiceContext } from "../../core/context";
import { audit } from "../../core/audit";
import { AppError, notFound } from "../../http/errors";
import { cleanTagNames } from "../../records/tags";
import { param } from "../../records/sql";
import { requireAnyScope } from "../../records/scopes";

/**
 * Tags: records store tag names in a `tags` array; the tags table holds each
 * name once (case-insensitive) with a colour. Renaming or deleting a tag
 * rewrites the arrays of every record type that has tags.
 */
const TAGGED_TABLES = [contacts, organizations, deals] as const;

function usageSql(): SQL {
  const parts = TAGGED_TABLES.map(
    (table) =>
      sql`select lower(unnest(${table.tags})) as name from ${table} where ${table.deletedAt} is null`,
  );
  return sql`select name, count(*)::int as count from (${sql.join(parts, sql` union all `)}) used group by name`;
}

type TagRow = { id: string; name: string; color: string; usage_count: number };

const toTag = (row: TagRow): Tag => ({
  id: row.id,
  name: row.name,
  color: row.color,
  usageCount: Number(row.usage_count),
});

async function selectTags(db: DbOrTx, where: SQL): Promise<Tag[]> {
  const result = await db.execute<TagRow>(sql`
    with usage as (${usageSql()})
    select t.id, t.name, t.color, coalesce(u.count, 0) as usage_count
    from ${tags} t left join usage u on u.name = lower(t.name)
    where ${where}
    order by lower(t.name)
    limit 500`);
  return result.rows.map(toTag);
}

/** `GET /tags?q=`: tags whose name contains `q` (accents and case ignored). */
export async function listTags(ctx: ServiceContext, q?: string): Promise<Tag[]> {
  requireAnyScope(ctx, ["metadata:read", "contacts:read", "organizations:read", "deals:read"]);
  const term = q?.trim();
  if (!term) return selectTags(ctx.db, sql`true`);
  const escaped = term.replace(/[\\%_]/g, (match) => `\\${match}`);
  return selectTags(ctx.db, sql`crm_fold(t.name) like '%' || crm_fold(${param.text(escaped)}) || '%'`);
}

async function loadTag(db: DbOrTx, id: string): Promise<Tag> {
  const [tag] = await selectTags(db, sql`t.id = ${param.uuid(id)}`);
  if (!tag) throw notFound("This tag no longer exists");
  return tag;
}

async function nameTaken(db: DbOrTx, name: string, exceptId?: string): Promise<boolean> {
  const rows = await db
    .select({ id: tags.id })
    .from(tags)
    .where(sql`lower(${tags.name}) = lower(${param.text(name)})`);
  return rows.some((row) => row.id !== exceptId);
}

const nameConflict = () => {
  const message = "A tag with this name exists";
  return new AppError(409, "conflict", message, { name: [message] });
};

function cleanName(name: string): string {
  return cleanTagNames([name])[0] ?? name.trim();
}

export async function createTag(ctx: ServiceContext, input: TagInput): Promise<Tag> {
  requireAdmin(ctx);
  const name = cleanName(input.name);
  return ctx.db.transaction(async (tx) => {
    if (await nameTaken(tx, name)) throw nameConflict();
    const [row] = await tx
      .insert(tags)
      .values({ name, color: input.color ?? "gray" })
      .returning({ id: tags.id });
    await audit(tx, ctx, { action: "create", entityType: "tag", entityId: row!.id, changes: { name } });
    return loadTag(tx, row!.id);
  });
}

/** Replaces `from` (any case) with `to` in every record's tags, keeping order and dropping repeats. */
async function renameInRecords(db: DbOrTx, from: string, to: string) {
  for (const table of TAGGED_TABLES) {
    await db.execute(sql`
      update ${table} set tags = array(
        select v from (
          select case when lower(item.v) = lower(${param.text(from)}) then ${param.text(to)} else item.v end as v,
            min(item.ord) as ord
          from unnest(${table.tags}) with ordinality as item(v, ord)
          group by 1
        ) renamed order by ord)
      where exists (select 1 from unnest(${table.tags}) as item(v) where lower(item.v) = lower(${param.text(from)}))`);
  }
}

async function removeFromRecords(db: DbOrTx, name: string) {
  for (const table of TAGGED_TABLES) {
    await db.execute(sql`
      update ${table} set tags = array(
        select item.v from unnest(${table.tags}) with ordinality as item(v, ord)
        where lower(item.v) <> lower(${param.text(name)}) order by item.ord)
      where exists (select 1 from unnest(${table.tags}) as item(v) where lower(item.v) = lower(${param.text(name)}))`);
  }
}

/** `PATCH /tags/{id}`: renaming rewrites the tag on every record. */
export async function updateTag(ctx: ServiceContext, id: string, patch: Partial<TagInput>): Promise<Tag> {
  requireAdmin(ctx);
  return ctx.db.transaction(async (tx) => {
    const [row] = await tx.select().from(tags).where(eq(tags.id, id)).for("update");
    if (!row) throw notFound("This tag no longer exists");
    const name = patch.name === undefined ? row.name : cleanName(patch.name);
    if (name !== row.name) {
      if (await nameTaken(tx, name, id)) throw nameConflict();
      await renameInRecords(tx, row.name, name);
    }
    const color = patch.color ?? row.color;
    await tx.update(tags).set({ name, color }).where(eq(tags.id, id));
    const changes: Record<string, unknown> = {};
    if (name !== row.name) changes.name = [row.name, name];
    if (color !== row.color) changes.color = [row.color, color];
    if (Object.keys(changes).length > 0) {
      await audit(tx, ctx, { action: "update", entityType: "tag", entityId: id, changes });
    }
    return loadTag(tx, id);
  });
}

/** `DELETE /tags/{id}`: removes the tag from every record. */
export async function deleteTag(ctx: ServiceContext, id: string): Promise<void> {
  requireAdmin(ctx);
  await ctx.db.transaction(async (tx) => {
    const [row] = await tx.select().from(tags).where(eq(tags.id, id)).for("update");
    if (!row) throw notFound("This tag no longer exists");
    await removeFromRecords(tx, row.name);
    await tx.delete(tags).where(eq(tags.id, id));
    await audit(tx, ctx, { action: "delete", entityType: "tag", entityId: id, changes: { name: row.name } });
  });
}
