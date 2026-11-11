import { asc, getTableColumns, sql, type SQL } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import type { AnyPgColumn, PgTable } from "drizzle-orm/pg-core";
import { getPool, schema } from "../../db/client";
import {
  activities,
  contactOrganizations,
  contacts,
  customFieldDefinitions,
  dealContacts,
  deals,
  dealStageHistory,
  emailTemplates,
  eventRegistrationFields,
  eventRegistrations,
  events,
  eventSessions,
  formSubmissions,
  forms,
  meetingOrganizations,
  meetingParticipants,
  meetings,
  organizations,
  pipelineStages,
  pipelines,
  propertyGroups,
  segmentMembers,
  segments,
  tags,
  teamMembers,
  teams,
  users,
} from "../../db/schema";
import { requireAdmin, type ServiceContext } from "../../core/context";
import { audit } from "../../core/audit";
import { logger } from "../../logger";

/**
 * The full export (`POST /exports/full`): every record and the definitions
 * they depend on as one JSON document, streamed page by page from one
 * consistent snapshot (a read-only repeatable-read transaction). Secrets and
 * internal columns stay out: password hashes, sessions, API keys, email
 * account and webhook credentials, token hashes and search text are never
 * exported. Deleted records are included with their `deletedAt`.
 */

export const FULL_EXPORT_FORMAT = "crm-full-export";
export const FULL_EXPORT_VERSION = 1;

const PAGE = 1000;

type Section = {
  /** Key in `data`. */
  name: string;
  table: PgTable;
  /** Properties that order the rows and page through them (unique together). */
  keys: string[];
  /** Properties to leave out (secrets and internal columns). */
  omit?: string[];
  /** Only these properties (when the table holds more than an export should). */
  pick?: string[];
};

/** Sections in an order that a restore can follow (referenced rows first). */
export const SECTIONS: Section[] = [
  {
    name: "users",
    table: users,
    keys: ["id"],
    pick: ["id", "name", "email", "role", "isActive", "createdAt", "updatedAt", "lastLoginAt"],
  },
  { name: "teams", table: teams, keys: ["id"] },
  { name: "teamMembers", table: teamMembers, keys: ["teamId", "userId"] },
  { name: "propertyGroups", table: propertyGroups, keys: ["id"] },
  { name: "customFieldDefinitions", table: customFieldDefinitions, keys: ["id"] },
  { name: "tags", table: tags, keys: ["id"] },
  { name: "pipelines", table: pipelines, keys: ["id"] },
  { name: "pipelineStages", table: pipelineStages, keys: ["id"] },
  { name: "organizations", table: organizations, keys: ["id"], omit: ["searchText"] },
  { name: "contacts", table: contacts, keys: ["id"], omit: ["searchText"] },
  { name: "contactOrganizations", table: contactOrganizations, keys: ["id"] },
  { name: "deals", table: deals, keys: ["id"], omit: ["searchText"] },
  { name: "dealContacts", table: dealContacts, keys: ["id"] },
  { name: "dealStageHistory", table: dealStageHistory, keys: ["id"] },
  { name: "meetings", table: meetings, keys: ["id"], omit: ["searchText"] },
  { name: "meetingParticipants", table: meetingParticipants, keys: ["meetingId", "contactId"] },
  { name: "meetingOrganizations", table: meetingOrganizations, keys: ["meetingId", "organizationId"] },
  { name: "events", table: events, keys: ["id"], omit: ["searchText"] },
  { name: "eventSessions", table: eventSessions, keys: ["id"] },
  { name: "eventRegistrationFields", table: eventRegistrationFields, keys: ["id"] },
  {
    name: "eventRegistrations",
    table: eventRegistrations,
    keys: ["id"],
    omit: ["confirmationTokenHash", "confirmationExpiresAt", "manageTokenHash"],
  },
  { name: "forms", table: forms, keys: ["id"] },
  { name: "formSubmissions", table: formSubmissions, keys: ["id"] },
  { name: "segments", table: segments, keys: ["id"] },
  { name: "segmentMembers", table: segmentMembers, keys: ["segmentId", "contactId"] },
  { name: "activities", table: activities, keys: ["id"] },
  { name: "emailTemplates", table: emailTemplates, keys: ["id"] },
];

/** The columns a section exports, by property name. */
export function sectionColumns(section: Section): Record<string, AnyPgColumn> {
  const all = getTableColumns(section.table) as Record<string, AnyPgColumn>;
  const names = section.pick ?? Object.keys(all).filter((name) => !section.omit?.includes(name));
  return Object.fromEntries(names.map((name) => [name, all[name]!]));
}

type ExportDb = NodePgDatabase<typeof schema>;

/** One page of a section after `after` (the previous page's last key values). */
async function page(db: ExportDb, section: Section, after: unknown[] | null) {
  const all = getTableColumns(section.table) as Record<string, AnyPgColumn>;
  const keyColumns = section.keys.map((key) => all[key]!);
  let condition: SQL | undefined;
  if (after) {
    const columns = sql.join(
      keyColumns.map((column) => sql`${column}`),
      sql`, `,
    );
    const values = sql.join(
      after.map((value, index) => sql`${value}::${sql.raw(keyColumns[index]!.getSQLType())}`),
      sql`, `,
    );
    condition = sql`(${columns}) > (${values})`;
  }
  // Key values under `__<key>` page through the rows (also when a key is not exported).
  const columns = {
    ...sectionColumns(section),
    ...Object.fromEntries(section.keys.map((key) => [`__${key}`, all[key]!])),
  };
  const rows = (await db
    .select(columns)
    .from(section.table)
    .where(condition)
    .orderBy(...keyColumns.map((column) => asc(column)))
    .limit(PAGE)) as Record<string, unknown>[];
  return rows;
}

/** The export's JSON text in chunks: header, one chunk per page of rows, counts. */
export async function* fullExportChunks(
  exportedBy: { id: string; name: string },
  now = new Date(),
): AsyncGenerator<string> {
  const client = await getPool().connect();
  let open = false;
  try {
    await client.query("begin isolation level repeatable read read only");
    open = true;
    const db = drizzle(client, { schema });
    const header = {
      format: FULL_EXPORT_FORMAT,
      version: FULL_EXPORT_VERSION,
      exportedAt: now.toISOString(),
      exportedBy,
    };
    yield `${JSON.stringify(header).slice(0, -1)},"data":{`;
    const counts: Record<string, number> = {};
    for (const [index, section] of SECTIONS.entries()) {
      yield `${index > 0 ? "," : ""}${JSON.stringify(section.name)}:[`;
      let after: unknown[] | null = null;
      let count = 0;
      for (;;) {
        const rows = await page(db, section, after);
        if (rows.length === 0) break;
        const items = rows.map((row) => {
          const item: Record<string, unknown> = {};
          for (const [key, value] of Object.entries(row)) if (!key.startsWith("__")) item[key] = value;
          return JSON.stringify(item);
        });
        yield `${count > 0 ? "," : ""}${items.join(",")}`;
        count += rows.length;
        const last = rows[rows.length - 1]!;
        after = section.keys.map((key) => last[`__${key}`]);
        if (rows.length < PAGE) break;
      }
      counts[section.name] = count;
      yield "]";
    }
    await client.query("commit");
    open = false;
    yield `},"counts":${JSON.stringify(counts)}}`;
  } finally {
    if (open) await client.query("rollback").catch(() => undefined);
    client.release();
  }
}

/** A byte stream of the chunks that reads the next page only when the client takes more. */
function toStream(chunks: AsyncGenerator<string>): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const next = await chunks.next();
        if (next.done) controller.close();
        else controller.enqueue(encoder.encode(next.value));
      } catch (error) {
        // Database errors can quote values; log only their code.
        const code = typeof error === "object" && error && "code" in error ? String(error.code) : undefined;
        logger.error({ code }, "full export failed");
        controller.error(error);
      }
    },
    async cancel() {
      await chunks.return(undefined);
    },
  });
}

/** `POST /exports/full`: audits the export, then streams it. Administrators only. */
export async function fullExport(
  ctx: ServiceContext,
): Promise<{ stream: ReadableStream<Uint8Array>; filename: string }> {
  const user = requireAdmin(ctx);
  const now = new Date();
  await audit(ctx.db, ctx, {
    category: "security",
    action: "export.full",
    entityType: "system",
    changes: { sections: SECTIONS.map((section) => section.name) },
  });
  return {
    stream: toStream(fullExportChunks({ id: user.id, name: user.name }, now)),
    filename: `crm-export-${now.toISOString().slice(0, 10)}.json`,
  };
}
