import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { ACTIVITY_TYPES, MANUAL_ACTIVITY_TYPES } from "@crm/shared/api/activities";
import { EVENT_STATUSES, REGISTRATION_STATUSES } from "@crm/shared/api/events";
import type { FieldCatalog } from "@crm/shared/api/records";
import { SEARCH_TYPES } from "@crm/shared/api/search";
import { RECORD_PATHS, RECORD_TYPES, type RecordType } from "@crm/shared/entities";
import { FILTER_OPERATORS_BY_KIND, filterStateSchema, type FilterRule } from "@crm/shared/filters";
import { ApiCallError, type ApiClient } from "./client";
import { requestSchemas } from "./openapi";

/**
 * The tools of the MCP server. Every tool is a thin translation to one or
 * two REST API calls made as the caller (client.ts), so the API's rules
 * apply unchanged. Results are the API's JSON, as text and as
 * `structuredContent`; API errors become tool errors with the API's message.
 */

const recordType = z
  .enum(RECORD_TYPES)
  .describe("Record type: contact, organization, deal, event or meeting");
const uuid = z.uuid();
const idempotencyKey = z
  .string()
  .min(1)
  .max(200)
  .optional()
  .describe(
    "Optional. Send the same key when you retry the same call so it is carried out only once (24 hours).",
  );

const FILTER_HELP =
  'A FilterState: {"connector":"and","groups":[{"connector":"and","rules":[{"field":"email","operator":"contains","value":"example.org"}]}]}. ' +
  "Rules within a group use the group's connector; groups use the top connector. Field keys and the operators each field accepts come from describe_record_type. " +
  "Values: text → string; number → number; date → YYYY-MM-DD; datetime → YYYY-MM-DD (a day in the organization's time zone) or an ISO timestamp; " +
  "between → [from, to]; in/not_in → array; select/user/team/relation → an option value or record id (in/not_in: an array); " +
  "in_last_days/in_next_days → number of days; is_empty, is_not_empty, is_true, is_false → no value.";

type ToolResult = CallToolResult;

function ok(data: unknown): ToolResult {
  const structured =
    data && typeof data === "object" && !Array.isArray(data)
      ? (data as Record<string, unknown>)
      : { result: data ?? null };
  return { content: [{ type: "text", text: JSON.stringify(structured) }], structuredContent: structured };
}

function failure(error: ApiCallError): ToolResult {
  const fields = Object.entries(error.fields ?? {})
    .map(([key, messages]) => `${key}: ${messages.join(" ")}`)
    .join("; ");
  const text = `${error.message}${fields && fields !== error.message ? ` (${fields})` : ""} [${error.status} ${error.code}]`;
  return { isError: true, content: [{ type: "text", text }] };
}

/** Runs a tool body; API errors become tool errors, anything else stays a protocol error. */
async function run(body: () => Promise<unknown>): Promise<ToolResult> {
  try {
    return ok(await body());
  } catch (error) {
    if (error instanceof ApiCallError) return failure(error);
    throw error;
  }
}

const pathOf = (type: RecordType) => `/${RECORD_PATHS[type]}`;

/** Write bodies use the API's keys; `custom.<key>` entries are moved into `customFields`. */
export function writeBody(data: Record<string, unknown>): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  const custom: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(data)) {
    if (key.startsWith("custom.")) custom[key.slice("custom.".length)] = value;
    else body[key] = value;
  }
  if (Object.keys(custom).length > 0) {
    const given = body.customFields;
    body.customFields = {
      ...(given && typeof given === "object" && !Array.isArray(given) ? given : {}),
      ...custom,
    };
  }
  return body;
}

const READ = { readOnlyHint: true, openWorldHint: false } as const;
const WRITE = { readOnlyHint: false, destructiveHint: false, openWorldHint: false } as const;

/** Registers the tools on a server for one MCP request. */
export function registerTools(server: McpServer, api: ApiClient) {
  server.registerTool(
    "search",
    {
      title: "Search the CRM",
      description:
        "Finds contacts, organizations, deals, events, meetings and segments by name, title, email address or other searchable text. " +
        "Every word must appear (case and accents are ignored). Returns type, id, title and a subtitle per result, best matches first. " +
        "Use it to find the id of a record before reading or changing it.",
      inputSchema: {
        q: z.string().trim().min(1).max(200).describe("Search words, e.g. a name or an email address"),
        types: z.array(z.enum(SEARCH_TYPES)).optional().describe("Only these types (default: all)"),
        limit: z.number().int().min(1).max(50).optional().describe("Most results (default 30)"),
      },
      annotations: READ,
    },
    ({ q, types, limit }) => run(() => api.get("/search", { q, types: types?.join(","), limit })),
  );

  server.registerTool(
    "describe_record_type",
    {
      title: "Describe a record type",
      description:
        "Lists the fields of a record type, custom fields included: key, label, kind, options of select fields, the related record type of relation fields, " +
        "whether the field can be filtered and sorted, whether you may change it (writable), and the filter operators it accepts. " +
        "Also returns the JSON schemas of the create and update bodies (`input.create`, `input.update`). " +
        "Read this before list_records with a filter, create_record or update_record.",
      inputSchema: { type: recordType },
      annotations: READ,
    },
    ({ type }) =>
      run(async () => {
        const catalog = await api.get<FieldCatalog>(`/metadata/${type}/fields`);
        const input = await requestSchemas(api, pathOf(type)).catch(() => null);
        return {
          type,
          fields: catalog.fields
            .filter((field) => !field.archived)
            .map((field) => ({
              key: field.key,
              label: field.label,
              kind: field.kind,
              source: field.source,
              ...(field.description ? { description: field.description } : {}),
              ...(field.options
                ? {
                    options: field.options
                      .filter((option) => !option.archived)
                      .map((option) => ({ value: option.value, label: option.label })),
                  }
                : {}),
              ...(field.relation ? { relation: field.relation } : {}),
              ...(field.primary ? { primary: true } : {}),
              required: field.required,
              writable: field.writable,
              sortable: field.sortable,
              filterable: field.filterable,
              operators: field.filterable ? FILTER_OPERATORS_BY_KIND[field.kind] : [],
            })),
          ...(input ? { input } : {}),
          notes:
            "Write bodies use the API keys from input.create/input.update. Custom fields go into customFields by key without the custom. prefix " +
            "(custom.<key> keys in data are moved there for you). Dates and times are ISO 8601.",
        };
      }),
  );

  server.registerTool(
    "list_records",
    {
      title: "List records",
      description:
        "Lists records of one type with search, filters, sort, columns and pages, as the CRM's list views do. " +
        "Each row has id, version, access (read, write or manage) and `values` keyed by field key; relation, user and team values are {id, label}. " +
        "Only records you may read are listed. " +
        FILTER_HELP,
      inputSchema: {
        type: recordType,
        q: z.string().trim().max(200).optional().describe("Search words"),
        filter: z
          .union([filterStateSchema, z.string().max(20_000)])
          .optional()
          .describe("A FilterState object (or the same as a JSON string)"),
        sort: z.string().max(200).optional().describe("A sortable field key"),
        direction: z.enum(["asc", "desc"]).optional(),
        columns: z
          .array(z.string().max(200))
          .max(100)
          .optional()
          .describe(
            "Field keys to return (default: the list's default columns; the name is always included)",
          ),
        page: z.number().int().min(1).optional().describe("Page, from 1"),
        pageSize: z
          .number()
          .int()
          .min(1)
          .max(200)
          .optional()
          .describe("Rows per page (default 25, at most 200)"),
      },
      annotations: READ,
    },
    ({ type, q, filter, sort, direction, columns, page, pageSize }) =>
      run(() =>
        api.get(pathOf(type), {
          q,
          filter:
            filter === undefined ? undefined : typeof filter === "string" ? filter : JSON.stringify(filter),
          sort,
          direction,
          columns: columns?.join(","),
          page,
          pageSize: pageSize ?? 25,
        }),
      ),
  );

  server.registerTool(
    "get_record",
    {
      title: "Read a record",
      description:
        "Reads one record with all its fields, its links (e.g. a contact's organizations, a meeting's participants; linked contacts need contacts:read), owner, team, version and your access level. " +
        "Use the version with update_record.",
      inputSchema: { type: recordType, id: uuid.describe("The record's id") },
      annotations: READ,
    },
    ({ type, id }) => run(() => api.get(`${pathOf(type)}/${id}`)),
  );

  server.registerTool(
    "create_record",
    {
      title: "Create a record",
      description:
        "Creates a contact, organization, deal, event or meeting. `data` is the create body of the type (see input.create from describe_record_type), " +
        'e.g. a contact {"firstName":"Ada","lastName":"Moreno","email":"ada@example.org"} or a meeting {"title":"Kickoff","startAt":"2030-05-04T09:30:00Z","contactIds":["…"]}. ' +
        "Returns the new record. Validation errors name the fields.",
      inputSchema: {
        type: recordType,
        data: z.record(z.string(), z.unknown()).describe("The fields of the new record"),
        idempotencyKey,
      },
      annotations: WRITE,
    },
    ({ type, data, idempotencyKey: key }) =>
      run(() => api.post(pathOf(type), writeBody(data), { idempotencyKey: key })),
  );

  server.registerTool(
    "update_record",
    {
      title: "Change a record",
      description:
        "Changes the given fields of a record and leaves the others as they are (see input.update from describe_record_type). " +
        "Send the `version` you read to make sure nobody changed the record meanwhile (a conflict error means: read it again). Returns the changed record.",
      inputSchema: {
        type: recordType,
        id: uuid.describe("The record's id"),
        data: z.record(z.string(), z.unknown()).describe("Only the fields to change; null clears a field"),
        version: z.number().int().optional().describe("The version you started from"),
        idempotencyKey,
      },
      annotations: { ...WRITE, idempotentHint: true },
    },
    ({ type, id, data, version, idempotencyKey: key }) =>
      run(() =>
        api.patch(
          `${pathOf(type)}/${id}`,
          { ...writeBody(data), ...(version !== undefined ? { version } : {}) },
          { idempotencyKey: key },
        ),
      ),
  );

  server.registerTool(
    "list_activities",
    {
      title: "Read a timeline",
      description:
        "The timeline of a record, newest first, 30 entries per page: notes, calls, meetings, emails, stage changes, registrations, form submissions and system entries. " +
        "Pass `nextCursor` of the previous page as `cursor` for older entries.",
      inputSchema: {
        entityType: recordType,
        entityId: uuid.describe("The record's id"),
        cursor: z.string().max(200).optional(),
        types: z.array(z.enum(ACTIVITY_TYPES)).optional().describe("Only these entry types"),
      },
      annotations: READ,
    },
    ({ entityType, entityId, cursor, types }) =>
      run(() => api.get("/activities", { entityType, entityId, cursor, types: types?.join(",") })),
  );

  server.registerTool(
    "add_note",
    {
      title: "Add a note or call",
      description:
        "Adds a note (default) or a call log to a record's timeline. The body is plain text. Returns the new timeline entry.",
      inputSchema: {
        entityType: recordType,
        entityId: uuid.describe("The record's id"),
        title: z.string().trim().max(500).optional(),
        body: z.string().trim().min(1).max(50_000).describe("The text of the note"),
        kind: z.enum(MANUAL_ACTIVITY_TYPES).optional().describe("note (default) or call"),
        occurredAt: z.iso.datetime({ offset: true }).optional().describe("When it happened (default: now)"),
        idempotencyKey,
      },
      annotations: WRITE,
    },
    ({ entityType, entityId, title, body, kind, occurredAt, idempotencyKey: key }) =>
      run(() =>
        api.post(
          "/activities",
          { entityType, entityId, type: kind ?? "note", title, body, occurredAt },
          { idempotencyKey: key },
        ),
      ),
  );

  server.registerTool(
    "list_pipelines",
    {
      title: "List deal pipelines",
      description:
        "The deal pipelines with their stages in order (id, name, kind open/won/lost, probability). Use a stage id with move_deal.",
      inputSchema: {},
      annotations: READ,
    },
    () => run(() => api.get("/pipelines")),
  );

  server.registerTool(
    "move_deal",
    {
      title: "Move a deal to another stage",
      description:
        "Moves a deal to a stage of its pipeline (or, with pipelineId, of another pipeline). Records the stage change on the deal's timeline; " +
        "won and lost stages close the deal. Stage ids come from list_pipelines.",
      inputSchema: {
        dealId: uuid,
        stageId: uuid,
        pipelineId: uuid.optional().describe("Only when the stage belongs to another pipeline"),
        version: z.number().int().optional().describe("The deal's version you started from"),
        idempotencyKey,
      },
      annotations: { ...WRITE, idempotentHint: true },
    },
    ({ dealId, stageId, pipelineId, version, idempotencyKey: key }) =>
      run(() => api.post(`/deals/${dealId}/move`, { stageId, pipelineId, version }, { idempotencyKey: key })),
  );

  registerEventTools(server, api);
}

/** Columns of list_events: what an agent needs to pick an event. */
const EVENT_COLUMNS = [
  "status",
  "startAt",
  "endAt",
  "timeZone",
  "locationName",
  "isOnline",
  "capacity",
  "registrationCount",
  "placesLeft",
  "registrationOpen",
];

function registerEventTools(server: McpServer, api: ApiClient) {
  server.registerTool(
    "list_events",
    {
      title: "List events",
      description:
        "Lists events (with public registration) you may read: title, status, start and end, place, capacity and registration numbers. " +
        "Upcoming events come soonest first, otherwise the latest first. For other filters use list_records with type event.",
      inputSchema: {
        q: z.string().trim().max(200).optional().describe("Search words"),
        status: z.array(z.enum(EVENT_STATUSES)).optional().describe("Only these statuses"),
        upcoming: z.boolean().optional().describe("Only events starting today or later"),
        page: z.number().int().min(1).optional(),
        pageSize: z.number().int().min(1).max(200).optional().describe("Rows per page (default 25)"),
      },
      annotations: READ,
    },
    ({ q, status, upcoming, page, pageSize }) => {
      const rules: FilterRule[] = [];
      if (status?.length) rules.push({ field: "status", operator: "in", value: status });
      if (upcoming) rules.push({ field: "startAt", operator: "in_next_days", value: 3650 });
      const filter = rules.length ? { connector: "and", groups: [{ connector: "and", rules }] } : undefined;
      return run(() =>
        api.get("/events", {
          q,
          filter: filter ? JSON.stringify(filter) : undefined,
          sort: "startAt",
          direction: upcoming ? "asc" : "desc",
          columns: EVENT_COLUMNS.join(","),
          page,
          pageSize: pageSize ?? 25,
        }),
      );
    },
  );

  server.registerTool(
    "list_registrations",
    {
      title: "List registrations of an event",
      description:
        "The registrations of an event (contacts you may read; the key needs contacts:read): name, email, status (pending, registered, waitlisted, cancelled, attended, no_show) and when they registered. " +
        "Search by name or email address with q.",
      inputSchema: {
        eventId: uuid,
        status: z.enum(REGISTRATION_STATUSES).optional(),
        q: z.string().trim().max(200).optional().describe("Name or email address"),
        page: z.number().int().min(1).optional(),
        pageSize: z.number().int().min(1).max(200).optional().describe("Rows per page (default 50)"),
      },
      annotations: READ,
    },
    ({ eventId, status, q, page, pageSize }) =>
      run(() => api.get(`/events/${eventId}/registrations`, { status, q, page, pageSize })),
  );
}
