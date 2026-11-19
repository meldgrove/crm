# MCP server for AI agents

The CRM includes a [Model Context Protocol](https://modelcontextprotocol.io)
(MCP) server. An AI assistant or agent that speaks MCP can search the CRM,
read and change records, read timelines and add notes, with the rights of an
API key you give it.

- **Endpoint:** `POST https://crm.example.org/mcp` (your `APP_URL` + `/mcp`).
- **Transport:** Streamable HTTP, stateless. Every request stands alone, so
  there are no sessions and no server-sent event streams: `GET` and `DELETE`
  answer `405`. Responses are JSON.
- **Authentication:** an [API key](api.md#authentication) as a bearer token,
  and nothing else. A missing, unknown, expired or revoked key, or a browser
  session, answers `401` with a JSON-RPC error.
- **Browser origin:** a request with an `Origin` header must match `APP_URL`'s
  origin. Other origins receive `403`. Clients can omit the header.
- **Request size:** authenticated requests above 4 MiB receive `413` with
  a JSON-RPC error.

Every tool calls the [REST API](api.md) of the CRM internally, as the key.
Everything that applies to the API applies to the tools: scopes, roles,
record access, sharing, field permissions, validation, the audit log,
webhooks and the rate limit.

## Setting it up

1. An administrator creates an API key in **Administration → API keys**
   (see [API keys](api.md#authentication)). Give it a name that says what uses
   it, such as "Assistant (Ada)": records the agent creates or changes show
   this name as the author.
2. Choose the **role** and **scopes** for what the agent should do, and no
   more (see [Least privilege](#least-privilege) below). An agent that only
   answers questions needs read scopes; `metadata:read` lets it look up
   fields.
3. Share the records the agent should work with with the key, or with the
   whole organization. A key belongs to no team and sees only what is shared
   with it, plus the records it creates.
4. Configure the MCP client with the URL and the key.

Most MCP clients take a configuration like this (the exact format depends on
the client; look for "remote", "HTTP" or "Streamable HTTP" servers):

```json
{
  "mcpServers": {
    "crm": {
      "type": "http",
      "url": "https://crm.example.org/mcp",
      "headers": { "Authorization": "Bearer crm_your_api_key" }
    }
  }
}
```

Keep the key out of shared configuration files and repositories; use the
client's secret store or an environment variable where it supports one.

To try the endpoint by hand, send this request with any HTTP client:

```http
POST /mcp HTTP/1.1
Host: crm.example.org
Authorization: Bearer crm_…
Content-Type: application/json
Accept: application/json, text/event-stream

{"jsonrpc":"2.0","id":1,"method":"tools/list"}
```

## Tools

Results are the API's JSON, as text and as structured content. When the API
refuses something (no access, missing scope, invalid input, a conflict), the
tool returns an error with the API's message, for example
`This API key lacks the contacts:write scope [403 forbidden]`.

Record types are `contact`, `organization`, `deal`, `event` and `meeting`.

| Tool                   | Does                                                                                                                                                                                           | API and scope                                   |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| `search`               | Finds records by name, title, email address or other searchable text (`q`, optional `types`, `limit`).                                                                                         | `GET /search`; the read scope of each type      |
| `describe_record_type` | The fields of a type, custom fields included: kind, options, related type, whether they can be filtered, sorted and changed, the filter operators per field, and the create and update bodies. | `GET /metadata/{type}/fields`; `metadata:read`  |
| `list_records`         | A list with search, a filter (`FilterState`), sort, columns and pages, like the list views of the app.                                                                                         | `GET /{records}`; `<type>:read`                 |
| `get_record`           | One record with its links, owner, team, version and your access level.                                                                                                                         | `GET /{records}/{id}`; `<type>:read`            |
| `create_record`        | Creates a record from `data` (the create body of the type).                                                                                                                                    | `POST /{records}`; `<type>:write`               |
| `update_record`        | Changes the fields in `data`; send `version` to detect concurrent changes.                                                                                                                     | `PATCH /{records}/{id}`; `<type>:write`         |
| `list_activities`      | A record's timeline, newest first, with a `cursor` for older entries and optional `types`.                                                                                                     | `GET /activities`; `activities:read`            |
| `add_note`             | Adds a note or a call (`kind`) with a plain-text `body` to a record's timeline.                                                                                                                | `POST /activities`; `activities:write`          |
| `list_pipelines`       | Deal pipelines with their stages.                                                                                                                                                              | `GET /pipelines`                                |
| `move_deal`            | Moves a deal to another stage (`dealId`, `stageId`, optional `pipelineId` and `version`).                                                                                                      | `POST /deals/{id}/move`; `deals:write`          |
| `list_events`          | Events you may read, with status, dates, place and registration numbers (`q`, `status`, `upcoming`, pages).                                                                                    | `GET /events`; `events:read`                    |
| `list_registrations`   | The registrations of an event (`eventId`, optional `status` and `q`).                                                                                                                          | `GET /events/{id}/registrations`; `events:read` |

`create_record`, `update_record`, `add_note` and `move_deal` take an optional
`idempotencyKey`: an agent that retries a call with the same key gets the
first result back instead of a second record (see
[Safe retries](api.md#safe-retries-with-idempotency-key)). In `data`, custom fields go
under `customFields` by key; keys written as `custom.<key>` are moved there.

The server's instructions tell the agent to call `describe_record_type`
before filtering or writing, and to send the version it read with changes.

For anything the tools do not cover (for example registering a contact for
an event), use the REST API directly with the same key.

## Rate limits

Each tool call makes one API request (`describe_record_type` makes one, plus a
read of the public OpenAPI document that is not counted), so it counts once
against the key's `API_RATE_LIMIT_PER_MINUTE`, exactly like the same call made
directly. MCP messages themselves (`initialize`, `tools/list`, `tools/call`)
are counted in a separate allowance of the same size per key, so protocol
traffic does not use up the API allowance. Over the limit, the endpoint
answers `429` with `Retry-After`; a tool whose API call is over the limit
returns an error saying so.

## Safety

- <a id="least-privilege"></a>**Least privilege.** Give an agent its own key
  with only the scopes and the role it needs. A **viewer** key never changes
  anything, whatever its scopes. Prefer sharing selected records with the key
  over sharing everything with the whole organization.
- **Separate keys per agent and purpose**, so you can tell their changes
  apart in the history and revoke one without stopping the others.
- **Everything is recorded.** Records the agent creates or changes name the
  key as the author; the audit log lists every change with the key's name
  (the user agent of these requests ends in `(MCP)`).
- **Revoke** the key in **Administration → API keys** to stop an agent at
  once. Keys expire after a year unless you choose otherwise.
- Agents act on text they read. Treat content from outside (emails, form
  submissions, notes written by others) as data an agent may misread, and
  review what an agent with write access does, especially before giving it
  keys that can delete records (manager role).
