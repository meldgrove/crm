import { beforeEach, describe, expect, it } from "vitest";
import type { ApiScope } from "@crm/shared/roles";
import { getDb } from "../db/client";
import { objectGrants } from "../db/schema";
import { createApiKey, createUser, request, resetDatabase, signIn } from "../test/helpers";
import { createEvent, insertContact } from "../modules/events/test-support";
import { pipelineFixture } from "../modules/deals/test-support";

/**
 * Contacts inside other records (event registrations, deal contacts, meeting
 * participants) show a contact's name and email. API keys see them only with
 * `contacts:read`, and need it for every request that names a contact.
 */

const PASSWORD = "long-enough-password";
const NAME = "Ada Lovelace-Example";
const EMAIL = "ada.lovelace@example.org";

const OTHER_SCOPES: ApiScope[] = [
  "events:read",
  "events:write",
  "deals:read",
  "deals:write",
  "meetings:read",
  "meetings:write",
];

/** Shares the record with the whole organization. */
async function shareWithEveryone(entityType: string, entityId: string, level: "read" | "write" = "write") {
  await getDb()
    .insert(objectGrants)
    .values({ entityType, entityId, principalType: "team", principalId: null, level });
}

async function fixture() {
  const admin = await createUser({ role: "admin", password: PASSWORD });
  const cookie = await signIn(admin.email, PASSWORD);
  const [first, last] = NAME.split(" ");
  const contact = await insertContact({ firstName: first, lastName: last, email: EMAIL });
  const other = await insertContact({ firstName: "Grace", lastName: "Example", email: "grace@example.org" });
  await shareWithEveryone("contact", contact.id, "read");
  await shareWithEveryone("contact", other.id, "read");

  const event = await createEvent(cookie);
  const registration = await request("POST", `/api/v1/events/${event.id}/registrations`, {
    cookie,
    body: { contactId: contact.id },
  });
  expect(registration.status).toBe(200);
  await shareWithEveryone("event", event.id);

  const pipeline = await pipelineFixture("Major gifts", undefined, admin);
  const deal = await request("POST", "/api/v1/deals", {
    cookie,
    body: {
      title: "Gift",
      pipelineId: pipeline.id,
      stageId: pipeline.stage("Research"),
      contacts: [{ contactId: contact.id, role: "Donor" }],
    },
  });
  expect(deal.status).toBe(200);
  await shareWithEveryone("deal", deal.body.id);

  const meeting = await request("POST", "/api/v1/meetings", {
    cookie,
    body: { title: "Visit", startAt: "2026-05-04T09:00:00.000Z", contactIds: [contact.id] },
  });
  expect(meeting.status).toBe(200);
  await shareWithEveryone("meeting", meeting.body.id);

  return {
    contact,
    other,
    event,
    registrationId: registration.body.id as string,
    dealId: deal.body.id as string,
    dealVersion: deal.body.version as number,
    pipelineId: pipeline.id,
    stageId: pipeline.stage("Research"),
    meetingId: meeting.body.id as string,
    meetingVersion: meeting.body.version as number,
  };
}

const text = (body: unknown) => (typeof body === "string" ? body : JSON.stringify(body));

describe("contacts inside other records, for API keys", () => {
  beforeEach(resetDatabase);

  it("hides registrations, deal contacts and meeting participants without contacts:read", async () => {
    const f = await fixture();
    const { token } = await createApiKey({ scopes: OTHER_SCOPES });
    const get = (path: string) => request("GET", path, { token });
    const reads = [
      await get(`/api/v1/events/${f.event.id}`),
      await get(`/api/v1/events/${f.event.id}/registrations`),
      await get(`/api/v1/events/${f.event.id}/report`),
      await get(`/api/v1/deals/${f.dealId}`),
      await get(`/api/v1/deals?columns=title,contactIds`),
      await get(`/api/v1/meetings/${f.meetingId}`),
      await get(`/api/v1/meetings?columns=title,participants`),
      await request("POST", `/api/v1/events/${f.event.id}/registrations/export`, { token, body: {} }),
      await request("POST", "/api/v1/deals/export", { token, body: { columns: ["title", "contactIds"] } }),
      await request("POST", "/api/v1/meetings/export", {
        token,
        body: { columns: ["title", "participants"] },
      }),
    ];
    for (const response of reads) {
      expect(response.status).toBe(200);
      expect(text(response.body)).not.toContain("Lovelace");
      expect(text(response.body)).not.toContain(EMAIL);
    }
    const [event, registrations, report, deal, , meeting] = reads;
    expect(registrations!.body).toMatchObject({ items: [], total: 0, placesTaken: 1 });
    expect(event!.body).toMatchObject({ placesTaken: 1, counts: { registered: 0 } });
    expect(report!.body).toMatchObject({ placesTaken: 1, counts: { registered: 0 } });
    expect(deal!.body.contacts).toEqual([]);
    expect(meeting!.body.participants).toEqual([]);
    // Filters on contacts match nothing, so they can't probe names either.
    const filter = (field: string) =>
      encodeURIComponent(
        JSON.stringify({
          connector: "and",
          groups: [{ connector: "and", rules: [{ field, operator: "contains", value: "Lovelace" }] }],
        }),
      );
    const byContact = await get(`/api/v1/deals?filter=${filter("contactIds")}`);
    expect(byContact.status).toBe(200);
    expect(byContact.body.total).toBe(0);
    const byParticipant = await get(`/api/v1/meetings?filter=${filter("participants")}`);
    expect(byParticipant.status).toBe(200);
    expect(byParticipant.body.total).toBe(0);
    // A registration of a contact the key can't see doesn't exist for it.
    expect((await get(`/api/v1/registrations/${f.registrationId}`)).status).toBe(404);
    const checkIn = await request("POST", `/api/v1/registrations/${f.registrationId}/check-in`, { token });
    expect(checkIn.status).toBe(404);
  });

  it("refuses requests that name a contact without contacts:read", async () => {
    const f = await fixture();
    const { token } = await createApiKey({ scopes: OTHER_SCOPES });
    const send = (method: string, path: string, body?: unknown) => request(method, path, { token, body });
    const refused = [
      await send("POST", `/api/v1/events/${f.event.id}/registrations`, { contactId: f.other.id }),
      await send("GET", `/api/v1/registrations?contactId=${f.contact.id}`),
      await send("POST", "/api/v1/deals", {
        title: "Second gift",
        pipelineId: f.pipelineId,
        stageId: f.stageId,
        contacts: [{ contactId: f.other.id }],
      }),
      await send("POST", `/api/v1/deals/${f.dealId}/contacts`, { contactId: f.other.id }),
      await send("GET", `/api/v1/deals/related?contactId=${f.contact.id}`),
      await send("POST", "/api/v1/meetings", {
        title: "Call",
        startAt: "2026-05-05T09:00:00.000Z",
        contactIds: [f.other.id],
      }),
      await send("PUT", `/api/v1/meetings/${f.meetingId}/participants`, {
        contactIds: [f.other.id],
        version: f.meetingVersion,
      }),
      await send("GET", `/api/v1/meetings/related?contactId=${f.contact.id}`),
    ];
    for (const response of refused) {
      expect(response.status).toBe(403);
      expect(response.body.error.message).toContain("contacts:read");
    }
    // Requests that don't name a contact still work.
    const plain = await send("POST", "/api/v1/deals", {
      title: "Third gift",
      pipelineId: f.pipelineId,
      stageId: f.stageId,
    });
    expect(plain.status).toBe(200);
  });

  it("shows them with contacts:read", async () => {
    const f = await fixture();
    const { token } = await createApiKey({ scopes: [...OTHER_SCOPES, "contacts:read"] });
    const get = (path: string) => request("GET", path, { token });
    const registrations = await get(`/api/v1/events/${f.event.id}/registrations`);
    expect(registrations.body.items).toMatchObject([{ contact: { id: f.contact.id, label: NAME } }]);
    expect((await get(`/api/v1/events/${f.event.id}/report`)).body.counts.registered).toBe(1);
    expect((await get(`/api/v1/registrations/${f.registrationId}`)).status).toBe(200);
    expect((await get(`/api/v1/deals/${f.dealId}`)).body.contacts).toMatchObject([
      { contact: { id: f.contact.id, label: NAME }, role: "Donor" },
    ]);
    expect((await get(`/api/v1/meetings/${f.meetingId}`)).body.participants).toMatchObject([
      { id: f.contact.id, label: NAME, email: EMAIL },
    ]);
    const linked = await request("POST", `/api/v1/deals/${f.dealId}/contacts`, {
      token,
      body: { contactId: f.other.id },
    });
    expect(linked.status).toBe(200);
    expect((await get(`/api/v1/deals/related?contactId=${f.contact.id}`)).status).toBe(200);
  });

  it("applies to MCP tools, which call the REST API", async () => {
    const f = await fixture();
    const call = async (token: string) => {
      const response = await request("POST", "/mcp", {
        token,
        headers: { accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" },
        body: {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "list_registrations", arguments: { eventId: f.event.id } },
        },
      });
      expect(response.status).toBe(200);
      return response.body.result.content[0].text as string;
    };
    const without = await createApiKey({ scopes: OTHER_SCOPES });
    expect(await call(without.token)).not.toContain(EMAIL);
    const withScope = await createApiKey({ scopes: [...OTHER_SCOPES, "contacts:read"] });
    expect(await call(withScope.token)).toContain(EMAIL);
  });
});
