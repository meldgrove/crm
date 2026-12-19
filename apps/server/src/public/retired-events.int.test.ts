import { it, expect, beforeEach } from "vitest";
import { API_SCOPES } from "@crm/shared/roles";
import { createUser, request, resetDatabase, signIn } from "../test/helpers";

beforeEach(resetDatabase);

it("keeps legacy registrations, API key scopes, filters and mailing audiences retired", async () => {
  const password = "long-enough-password";
  const admin = await createUser({ role: "admin", password });
  const cookie = await signIn(admin.email, password);
  const { body } = await request("GET", "/api/v1/openapi.json");
  expect(body.paths["/events"].get.security).toEqual([{ session: [] }]);
  expect(Object.keys(body.paths).filter((path) => /^\/registrations(\/|$)/.test(path))).toEqual([]);
  expect(API_SCOPES.some((scope) => scope.startsWith("events:"))).toBe(false);
  const id = "10000000-0000-4000-8000-000000000001";
  for (const path of ["/events/" + id, "/registrations", "/registrations/" + id]) {
    expect((await request("GET", "/api/v1" + path, { cookie })).status).toBe(404);
  }
  expect((await request("GET", "/api/v1/events", { cookie })).status).toBe(200);
  const mailing = await request("POST", "/api/v1/mailings", {
    cookie,
    body: { name: "Invalid", audience: { kind: "event", eventId: id, statuses: ["registered"] } },
  });
  expect(mailing.status).toBe(422);
  const search = await request("GET", "/api/v1/search?q=Test&types=event", { cookie });
  expect(search.status).toBe(422);
});
