import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { config } from "../config";
import type { ApiClient } from "./client";
import { registerTools } from "./tools";

function instructions(dealsEnabled: boolean) {
  const records = dealsEnabled
    ? "contacts (people), organizations and deals in pipelines"
    : "contacts (people) and organizations";
  return `This server is the CRM of an organization: ${records}, each with a timeline of notes, calls, emails and other activities.

- Find records with search; read one with get_record; list and filter with list_records.
- Call describe_record_type before filtering, creating or changing records: it lists the field keys, the filter operators per field and the exact create and update bodies.
- Record notes and calls with add_note.${dealsEnabled ? " Move deals between stages with list_pipelines and move_deal." : ""}
- You act as an API key: you see and change only what the key may, and every change is recorded with the key's name in the record's history. A tool error explains what was not allowed or what to fix.
- Records change while you work: send the version you read with update_record, and read the record again after a conflict.`;
}

/** A new MCP server with the CRM tools, acting through `api`. One per request (stateless). */
export function createMcpServer(api: ApiClient, dealsEnabled: boolean): McpServer {
  const server = new McpServer(
    { name: "meldgrove-crm", title: config().APP_NAME, version: "1.0.0" },
    { instructions: instructions(dealsEnabled), capabilities: { tools: {} }, maxToolInputElements: 10_000 },
  );
  registerTools(server, api, dealsEnabled);
  return server;
}
