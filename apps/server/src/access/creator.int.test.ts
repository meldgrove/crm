import { beforeEach, describe, expect, it } from "vitest";
import { createApiKey, request, resetDatabase } from "../test/helpers";

/** A member-role API key can read and change the records it creates. */
describe("records created by API keys", () => {
  beforeEach(resetDatabase);

  it("stay readable and writable for the creating key only", async () => {
    const creator = await createApiKey({ role: "member" });
    const other = await createApiKey({ role: "member" });
    const created = await request("POST", "/api/v1/contacts", {
      token: creator.token,
      body: { firstName: "Grace", lastName: "Example", email: "grace@example.org" },
    });
    expect(created.status).toBe(200);
    const id = created.body.id as string;

    expect((await request("GET", `/api/v1/contacts/${id}`, { token: creator.token })).status).toBe(200);
    const patched = await request("PATCH", `/api/v1/contacts/${id}`, {
      token: creator.token,
      body: { jobTitle: "Editor" },
    });
    expect(patched.status).toBe(200);
    expect((await request("GET", `/api/v1/contacts/${id}`, { token: other.token })).status).toBe(404);

    const organization = await request("POST", "/api/v1/organizations", {
      token: creator.token,
      body: { name: "Example Trust" },
    });
    expect(organization.status).toBe(200);
    expect(
      (await request("GET", `/api/v1/organizations/${organization.body.id}`, { token: creator.token }))
        .status,
    ).toBe(200);
  });
});
