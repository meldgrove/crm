import { beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import type { ApiScope, Role } from "@crm/shared/roles";
import { getDb } from "../db/client";
import {
  activities,
  auditLog,
  contacts,
  deals,
  objectGrants,
  pipelineStages,
  pipelines,
  rateLimitBuckets,
} from "../db/schema";
import { createApiKey, createUser, request, resetDatabase, signIn } from "../test/helpers";

const MCP_HEADERS = { accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" };

let sequence = 0;

/** One JSON-RPC request to /mcp. */
async function rpc(token: string | undefined, method: string, params: Record<string, unknown> = {}) {
  return request("POST", "/mcp", {
    token,
    body: { jsonrpc: "2.0", id: ++sequence, method, params },
    headers: MCP_HEADERS,
  });
}

type ToolResult = {
  isError?: boolean;
  content: { type: string; text: string }[];
  structuredContent?: Record<string, unknown>;
};

async function callTool(
  token: string,
  name: string,
  args: Record<string, unknown> = {},
): Promise<ToolResult> {
  const response = await rpc(token, "tools/call", { name, arguments: args });
  expect(response.status).toBe(200);
  expect(response.body.error).toBeUndefined();
  return response.body.result as ToolResult;
}

/** The structured result of a successful call, checked against its text. */
async function data(token: string, name: string, args: Record<string, unknown> = {}) {
  const result = await callTool(token, name, args);
  expect(result.isError, result.content[0]?.text).toBeFalsy();
  expect(JSON.parse(result.content[0]!.text)).toEqual(result.structuredContent);
  // Tests assert on results freely.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return result.structuredContent as any;
}

async function key(role: Role, scopes?: ApiScope[]) {
  return (await createApiKey({ role, scopes, name: "Assistant" })).token;
}

describe("MCP endpoint", () => {
  beforeEach(resetDatabase);

  it("rejects authenticated MCP bodies above 4 MiB with a JSON-RPC error", async () => {
    const response = await rpc(await key("member"), "initialize", {
      padding: "x".repeat(4 * 1024 * 1024),
    });
    expect(response.status).toBe(413);
    expect(response.body).toMatchObject({ jsonrpc: "2.0", id: null, error: { code: -32000 } });
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("checks browser origins against the app URL and accepts clients without Origin", async () => {
    const token = await key("member");
    const list = (origin: string) =>
      request("POST", "/mcp", {
        token,
        body: { jsonrpc: "2.0", id: ++sequence, method: "tools/list" },
        headers: { ...MCP_HEADERS, origin },
      });
    const denied = await list("https://elsewhere.example.org");
    expect(denied.status).toBe(403);
    expect(denied.body).toMatchObject({ jsonrpc: "2.0", id: null, error: { code: -32003 } });
    expect((await list("http://localhost:3000")).status).toBe(200);
    expect((await rpc(token, "tools/list")).status).toBe(200);
  });

  it("accepts API keys only and answers JSON-RPC errors", async () => {
    const missing = await rpc(undefined, "initialize");
    expect(missing.status).toBe(401);
    expect(missing.headers.get("cache-control")).toBe("no-store");
    expect(missing.headers.get("www-authenticate")).toContain("Bearer");
    expect(missing.body).toMatchObject({ jsonrpc: "2.0", id: null, error: { code: -32001 } });

    const unknown = await rpc("crm_not-a-real-key", "initialize");
    expect(unknown.status).toBe(401);

    const user = await createUser({ password: "long-enough-password" });
    const cookie = await signIn(user.email, "long-enough-password");
    const session = await request("POST", "/mcp", {
      cookie,
      body: { jsonrpc: "2.0", id: 1, method: "tools/list" },
      headers: MCP_HEADERS,
    });
    expect(session.status).toBe(401);

    const token = await key("member");
    for (const method of ["GET", "DELETE"]) {
      const response = await request(method, "/mcp", { token, headers: MCP_HEADERS });
      expect(response.status).toBe(405);
      expect(response.headers.get("allow")).toBe("POST");
      expect(response.body.error.code).toBe(-32000);
    }
  });

  it("counts each tool call once against the API rate limit and limits MCP messages separately", async () => {
    const { principal, token } = await createApiKey({ role: "member", scopes: ["contacts:read"] });
    await data(token, "search", { q: "nobody" });
    const buckets = await getDb().select().from(rateLimitBuckets);
    const count = (key: string) => buckets.find((bucket) => bucket.key === key)?.count;
    expect(count(`api-key:${principal.id}`)).toBe(1);
    expect(count(`mcp:${principal.id}`)).toBe(1);

    await getDb()
      .update(rateLimitBuckets)
      .set({ count: 600 })
      .where(eq(rateLimitBuckets.key, `mcp:${principal.id}`));
    const limited = await rpc(token, "tools/list");
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBeTruthy();
    expect(limited.body.error.message).toContain("Too many requests");

    await getDb()
      .delete(rateLimitBuckets)
      .where(eq(rateLimitBuckets.key, `mcp:${principal.id}`));
    await getDb()
      .update(rateLimitBuckets)
      .set({ count: 600 })
      .where(eq(rateLimitBuckets.key, `api-key:${principal.id}`));
    const apiLimited = await callTool(token, "search", { q: "nobody" });
    expect(apiLimited.isError).toBe(true);
    expect(apiLimited.content[0]!.text).toContain("429 rate_limited");
  });

  it("initializes statelessly and lists the tools", async () => {
    const token = await key("member");
    const init = await rpc(token, "initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "test-client", version: "1.0.0" },
    });
    expect(init.status).toBe(200);
    expect(init.headers.get("cache-control")).toBe("no-store");
    expect(init.headers.get("mcp-session-id")).toBeNull();
    expect(init.body.result).toMatchObject({
      protocolVersion: "2025-06-18",
      serverInfo: { name: "meldgrove-crm", title: "Meldgrove CRM" },
      capabilities: { tools: {} },
    });
    expect(init.body.result.instructions).toContain("describe_record_type");

    const list = await rpc(token, "tools/list");
    expect(list.status).toBe(200);
    const tools = list.body.result.tools as { name: string; description: string; inputSchema: unknown }[];
    expect(tools.map((tool) => tool.name)).toEqual(
      expect.arrayContaining([
        "search",
        "describe_record_type",
        "list_records",
        "get_record",
        "create_record",
        "update_record",
        "list_activities",
        "add_note",
        "list_pipelines",
        "move_deal",
        "list_events",
        "list_registrations",
      ]),
    );
    const create = tools.find((tool) => tool.name === "create_record")!;
    expect(create.inputSchema).toMatchObject({
      type: "object",
      properties: { type: { enum: ["contact", "organization", "deal", "event", "meeting"] } },
    });
  });

  it("creates, finds, reads, lists and changes contacts through the REST API", async () => {
    const token = await key("admin");
    const created = await data(token, "create_record", {
      type: "contact",
      data: { firstName: "Ada", lastName: "Moreno", email: "Ada@Example.org", jobTitle: "Analyst" },
    });
    expect(created).toMatchObject({
      name: "Ada Moreno",
      email: "ada@example.org",
      version: 1,
      createdBy: { kind: "api_key", label: "Assistant" },
    });
    const id = created.id as string;

    const [entry] = await getDb()
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.entityId, id), eq(auditLog.action, "create")));
    expect(entry).toMatchObject({ actorKind: "api_key", actorLabel: "Assistant" });
    expect(entry?.userAgent).toContain("MCP");

    const found = await data(token, "search", { q: "moreno", types: ["contact"] });
    expect(found.results).toEqual([expect.objectContaining({ type: "contact", id, title: "Ada Moreno" })]);

    const listed = await data(token, "list_records", {
      type: "contact",
      filter: {
        connector: "and",
        groups: [
          { connector: "and", rules: [{ field: "email", operator: "contains", value: "example.org" }] },
        ],
      },
      columns: ["email", "jobTitle"],
    });
    expect(listed).toMatchObject({ total: 1, page: 1, pageSize: 25 });
    expect(listed.items[0]).toMatchObject({ id, values: { name: "Ada Moreno", jobTitle: "Analyst" } });

    const read = await data(token, "get_record", { type: "contact", id });
    expect(read).toMatchObject({ id, jobTitle: "Analyst", version: 1 });

    const changed = await data(token, "update_record", {
      type: "contact",
      id,
      version: 1,
      data: { jobTitle: "Mathematician" },
    });
    expect(changed).toMatchObject({ jobTitle: "Mathematician", version: 2 });

    const stale = await callTool(token, "update_record", {
      type: "contact",
      id,
      version: 1,
      data: { jobTitle: "Poet" },
    });
    expect(stale.isError).toBe(true);
    expect(stale.content[0]!.text).toContain("changed by someone else");
    expect(stale.content[0]!.text).toContain("409 conflict");

    const invalid = await callTool(token, "create_record", {
      type: "contact",
      data: { email: "not-an-email" },
    });
    expect(invalid.isError).toBe(true);
    expect(invalid.content[0]!.text).toContain("email");

    const [row] = await getDb().select().from(contacts).where(eq(contacts.id, id));
    expect(row?.jobTitle).toBe("Mathematician");
  });

  it("describes record types with operators and request schemas", async () => {
    const token = await key("member", ["metadata:read", "contacts:read", "contacts:write", "meetings:read"]);
    const described = await data(token, "describe_record_type", { type: "contact" });
    const email = described.fields.find((field: { key: string }) => field.key === "email");
    expect(email).toMatchObject({ kind: "email", filterable: true, writable: true });
    expect(email.operators).toContain("contains");
    expect(described.input.create).toMatchObject({ type: "object" });
    expect(Object.keys(described.input.create.properties)).toContain("firstName");
    expect(described.input.update.properties).toHaveProperty("version");

    const meeting = await data(token, "describe_record_type", { type: "meeting" });
    const participants = meeting.fields.find((field: { key: string }) => field.key === "participants");
    expect(participants).toMatchObject({ kind: "relation", relation: "contact" });
    expect(meeting.input.create.properties).toHaveProperty("contactIds");
  });

  it("adds notes and reads timelines", async () => {
    const token = await key("admin");
    const contact = await data(token, "create_record", { type: "contact", data: { firstName: "Ben" } });
    const note = await data(token, "add_note", {
      entityType: "contact",
      entityId: contact.id,
      title: "Phone call",
      body: "Talked about the spring fair.",
      kind: "call",
      idempotencyKey: "note-1",
    });
    expect(note).toMatchObject({ type: "call", title: "Phone call", body: "Talked about the spring fair." });
    // A retry with the same key does not add a second entry.
    const again = await data(token, "add_note", {
      entityType: "contact",
      entityId: contact.id,
      title: "Phone call",
      body: "Talked about the spring fair.",
      kind: "call",
      idempotencyKey: "note-1",
    });
    expect(again.id).toBe(note.id);
    const rows = await getDb().select().from(activities).where(eq(activities.entityId, contact.id));
    expect(rows.filter((row) => row.type === "call")).toHaveLength(1);

    const timeline = await data(token, "list_activities", {
      entityType: "contact",
      entityId: contact.id,
      types: ["call"],
    });
    expect(timeline.items).toEqual([expect.objectContaining({ id: note.id, type: "call" })]);
  });

  it("lists pipelines and moves deals", async () => {
    const db = getDb();
    const [pipeline] = await db.insert(pipelines).values({ name: "Grants" }).returning();
    const [first, second] = await db
      .insert(pipelineStages)
      .values([
        { pipelineId: pipeline!.id, name: "Idea", displayOrder: 1 },
        { pipelineId: pipeline!.id, name: "Proposal", displayOrder: 2 },
      ])
      .returning();
    const [deal] = await db
      .insert(deals)
      .values({ title: "Library roof", currency: "EUR", pipelineId: pipeline!.id, stageId: first!.id })
      .returning();
    const { principal, token } = await createApiKey({
      role: "member",
      scopes: ["deals:read", "deals:write"],
    });
    await db.insert(objectGrants).values({
      entityType: "deal",
      entityId: deal!.id,
      principalType: "api_key",
      principalId: principal.id,
      level: "write",
    });

    const listed = await data(token, "list_pipelines");
    expect(JSON.stringify(listed)).toContain("Proposal");

    const moved = await callTool(token, "move_deal", { dealId: deal!.id, stageId: second!.id });
    expect(moved.isError, moved.content[0]?.text).toBeFalsy();
    const [row] = await db.select().from(deals).where(eq(deals.id, deal!.id));
    expect(row?.stageId).toBe(second!.id);
  });

  it("lists events and their registrations", async () => {
    const token = await key("admin");
    const event = await data(token, "create_record", {
      type: "event",
      data: { title: "Spring fair", startAt: new Date(Date.now() + 7 * 86_400_000).toISOString() },
    });
    const contact = await data(token, "create_record", {
      type: "contact",
      data: { firstName: "Cleo", lastName: "Example", email: "cleo@example.org" },
    });
    const registered = await request("POST", `/api/v1/events/${event.id}/registrations`, {
      token,
      body: { contactId: contact.id },
    });
    expect(registered.status).toBe(200);

    const upcoming = await data(token, "list_events", { upcoming: true, status: ["draft"] });
    expect(upcoming.items).toEqual([expect.objectContaining({ id: event.id })]);
    expect(upcoming.items[0].values).toMatchObject({ title: "Spring fair", status: "draft" });

    const registrations = await data(token, "list_registrations", { eventId: event.id });
    expect(JSON.stringify(registrations)).toContain("cleo@example.org");
  });

  it("returns the API's access errors as tool errors", async () => {
    const owner = await createUser({ name: "Olga Owner" });
    const [privateContact] = await getDb()
      .insert(contacts)
      .values({ firstName: "Private", lastName: "Person", ownerId: owner.id })
      .returning();
    const [sharedContact] = await getDb()
      .insert(contacts)
      .values({ firstName: "Shared", lastName: "Person", ownerId: owner.id })
      .returning();
    const reader = await createApiKey({ role: "member", scopes: ["contacts:read"] });
    await getDb().insert(objectGrants).values({
      entityType: "contact",
      entityId: sharedContact!.id,
      principalType: "api_key",
      principalId: reader.principal.id,
      level: "write",
    });

    const hidden = await callTool(reader.token, "get_record", { type: "contact", id: privateContact!.id });
    expect(hidden.isError).toBe(true);
    expect(hidden.content[0]!.text).toContain("404 not_found");

    const visible = await data(reader.token, "get_record", { type: "contact", id: sharedContact!.id });
    expect(visible).toMatchObject({ name: "Shared Person", access: "write" });

    const listed = await data(reader.token, "list_records", { type: "contact" });
    expect(listed.items.map((item: { id: string }) => item.id)).toEqual([sharedContact!.id]);

    const write = await callTool(reader.token, "update_record", {
      type: "contact",
      id: sharedContact!.id,
      data: { jobTitle: "Changed" },
    });
    expect(write.isError).toBe(true);
    expect(write.content[0]!.text).toContain("This API key lacks the contacts:write scope");

    const deals = await callTool(reader.token, "list_records", { type: "deal" });
    expect(deals.isError).toBe(true);
    expect(deals.content[0]!.text).toContain("deals:read");

    const badInput = await callTool(reader.token, "get_record", { type: "contact", id: "nope" });
    expect(badInput.isError).toBe(true);
  });
});
