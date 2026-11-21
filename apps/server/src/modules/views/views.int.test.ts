import { beforeEach, describe, expect, it } from "vitest";
import { createApiKey, createUser, request, resetDatabase, signIn } from "../../test/helpers";

const PASSWORD = "long-enough-password";

async function session(options: Parameters<typeof createUser>[0] = {}) {
  const user = await createUser({ ...options, password: PASSWORD });
  return { user, cookie: await signIn(user.email, PASSWORD) };
}

const view = (overrides: Record<string, unknown> = {}) => ({
  entityType: "contact",
  name: "Donors in Lisbon",
  filters: {
    connector: "and",
    groups: [{ connector: "and", rules: [{ field: "addressCity", operator: "equals", value: "Lisbon" }] }],
  },
  columns: [{ key: "email", width: 240 }, { key: "tags" }],
  sort: { field: "name", direction: "asc" },
  ...overrides,
});

describe("saved views", () => {
  beforeEach(resetDatabase);

  it("keeps personal views private and shares shared ones", async () => {
    const alice = await session({ name: "Alice" });
    const bob = await session({ name: "Bob" });
    const personal = await request("POST", "/api/v1/views", {
      cookie: alice.cookie,
      body: view({ name: "Mine" }),
    });
    expect(personal.status).toBe(200);
    expect(personal.body).toMatchObject({
      name: "Mine",
      isShared: false,
      owner: { id: alice.user.id, label: "Alice" },
      canEdit: true,
      isDefault: false,
      columns: [{ key: "email", width: 240 }, { key: "tags" }],
    });
    const shared = await request("POST", "/api/v1/views", {
      cookie: alice.cookie,
      body: view({ name: "Team view", isShared: true }),
    });
    const bobsList = await request("GET", "/api/v1/views?entityType=contact", { cookie: bob.cookie });
    expect(bobsList.body.map((entry: { name: string }) => entry.name)).toEqual(["Team view"]);
    expect(bobsList.body[0].canEdit).toBe(false);
    expect(
      (await request("PATCH", `/api/v1/views/${shared.body.id}`, { cookie: bob.cookie, body: { name: "X" } }))
        .status,
    ).toBe(403);
    expect(
      (
        await request("PATCH", `/api/v1/views/${personal.body.id}`, {
          cookie: bob.cookie,
          body: { name: "X" },
        })
      ).status,
    ).toBe(404);
    expect((await request("DELETE", `/api/v1/views/${shared.body.id}`, { cookie: bob.cookie })).status).toBe(
      403,
    );

    const admin = await session({ role: "admin" });
    const renamed = await request("PATCH", `/api/v1/views/${shared.body.id}`, {
      cookie: admin.cookie,
      body: { name: "Shared donors" },
    });
    expect(renamed.body.name).toBe("Shared donors");

    const keyList = await request("GET", "/api/v1/views?entityType=contact", {
      token: (await createApiKey({ scopes: ["contacts:read"] })).token,
    });
    expect(keyList.body.map((entry: { name: string }) => entry.name)).toEqual(["Shared donors"]);

    // An administrator can stop sharing someone else's view.
    const unshared = await request("PATCH", `/api/v1/views/${shared.body.id}`, {
      cookie: admin.cookie,
      body: { isShared: false },
    });
    expect(unshared.status).toBe(200);
    expect(unshared.body).toMatchObject({ name: "Shared donors", isShared: false, canEdit: true });
  });

  it("validates filters, columns and sort against the fields", async () => {
    const { cookie } = await session();
    const badFilter = await request("POST", "/api/v1/views", {
      cookie,
      body: view({
        filters: {
          connector: "and",
          groups: [{ connector: "and", rules: [{ field: "email", operator: "gt", value: "a" }] }],
        },
      }),
    });
    expect(badFilter.status).toBe(422);
    expect(badFilter.body.error.message).toBe(`Email can't be filtered with "gt"`);
    const badColumn = await request("POST", "/api/v1/views", {
      cookie,
      body: view({ columns: [{ key: "nope" }] }),
    });
    expect(badColumn.status).toBe(422);
    const badSort = await request("POST", "/api/v1/views", {
      cookie,
      body: view({ sort: { field: "tags", direction: "asc" } }),
    });
    expect(badSort.status).toBe(422);
    const viewer = await session({ role: "viewer" });
    expect(
      (await request("POST", "/api/v1/views", { cookie: viewer.cookie, body: view({ isShared: true }) }))
        .status,
    ).toBe(403);
    expect((await request("POST", "/api/v1/views", { cookie: viewer.cookie, body: view() })).status).toBe(
      200,
    );
  });

  it("sets and clears a personal default; unsharing or deleting removes others' defaults", async () => {
    const alice = await session();
    const bob = await session();
    const shared = await request("POST", "/api/v1/views", {
      cookie: alice.cookie,
      body: view({ isShared: true }),
    });
    const made = await request("PUT", `/api/v1/views/${shared.body.id}/default`, { cookie: bob.cookie });
    expect(made.body.isDefault).toBe(true);
    const list = await request("GET", "/api/v1/views?entityType=contact", { cookie: bob.cookie });
    expect(list.body[0].isDefault).toBe(true);
    expect(
      (await request("GET", "/api/v1/views?entityType=contact", { cookie: alice.cookie })).body[0].isDefault,
    ).toBe(false);

    await request("PATCH", `/api/v1/views/${shared.body.id}`, {
      cookie: alice.cookie,
      body: { isShared: false },
    });
    expect((await request("GET", "/api/v1/views?entityType=contact", { cookie: bob.cookie })).body).toEqual(
      [],
    );
    await request("PATCH", `/api/v1/views/${shared.body.id}`, {
      cookie: alice.cookie,
      body: { isShared: true },
    });
    expect(
      (await request("GET", "/api/v1/views?entityType=contact", { cookie: bob.cookie })).body[0].isDefault,
    ).toBe(false);

    await request("PUT", `/api/v1/views/${shared.body.id}/default`, { cookie: bob.cookie });
    const cleared = await request("DELETE", "/api/v1/views/default/contact", { cookie: bob.cookie });
    expect(cleared.status).toBe(200);
    expect(
      (await request("GET", "/api/v1/views?entityType=contact", { cookie: bob.cookie })).body[0].isDefault,
    ).toBe(false);

    await request("PUT", `/api/v1/views/${shared.body.id}/default`, { cookie: bob.cookie });
    expect(
      (await request("DELETE", `/api/v1/views/${shared.body.id}`, { cookie: alice.cookie })).status,
    ).toBe(200);
    expect((await request("GET", "/api/v1/views?entityType=contact", { cookie: bob.cookie })).body).toEqual(
      [],
    );
  });
});

describe("OpenAPI document", () => {
  it("describes the records platform endpoints", async () => {
    const response = await request("GET", "/api/v1/openapi.json");
    expect(response.status).toBe(200);
    const paths = Object.keys(response.body.paths);
    for (const path of [
      "/metadata/{entityType}/fields",
      "/metadata/custom-fields/{id}/usage",
      "/metadata/{entityType}/field-permissions/{fieldKey}",
      "/tags/{id}",
      "/views/{id}/default",
      "/search",
      "/sharing/{entityType}/bulk",
      "/contacts/export",
      "/contacts/{id}/organizations/{linkId}",
    ]) {
      expect(paths, path).toContain(path);
    }
  });
});
