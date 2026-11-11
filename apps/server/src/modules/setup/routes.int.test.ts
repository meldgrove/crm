import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resetConfigForTests } from "../../config";
import { createUser, request, resetDatabase } from "../../test/helpers";

describe("first-run setup", () => {
  beforeEach(resetDatabase);

  it("creates the first administrator once and signs them in", async () => {
    const before = await request("GET", "/api/v1/auth-config");
    expect(before.body.needsSetup).toBe(true);

    const input = {
      organizationName: "Example",
      name: "Ada",
      email: "Ada@example.org",
      password: "long-enough-password",
    };
    const created = await request("POST", "/api/v1/setup", {
      body: input,
      headers: { origin: "http://localhost:3000" },
    });
    expect(created.status).toBe(200);
    const cookie = created.headers
      .getSetCookie()
      .map((value) => value.split(";")[0])
      .join("; ");

    const me = await request("GET", "/api/v1/me", { cookie });
    expect(me.status).toBe(200);
    expect(me.body.user).toMatchObject({ email: "ada@example.org", role: "admin" });
    expect(me.body.organization.name).toBe("Example");

    const again = await request("POST", "/api/v1/setup", { body: input });
    expect(again.status).toBe(409);
  });

  it("refuses setup when users exist and rejects cross-site cookie requests", async () => {
    await createUser({ role: "admin" });
    const response = await request("POST", "/api/v1/setup", {
      body: { organizationName: "X", name: "Y", email: "y@example.org", password: "long-enough-password" },
    });
    expect(response.status).toBe(409);
    const crossSite = await request("PATCH", "/api/v1/me", {
      cookie: "crm.session_token=x",
      headers: { origin: "https://evil.example" },
      body: { name: "Z" },
    });
    expect(crossSite.status).toBe(403);
  });
});

describe("first-run setup with a setup token", () => {
  beforeEach(resetDatabase);
  afterEach(() => {
    delete process.env.SETUP_TOKEN;
    resetConfigForTests();
  });

  it("requires the configured token", async () => {
    process.env.SETUP_TOKEN = "a-long-setup-token-1234";
    resetConfigForTests();
    expect((await request("GET", "/api/v1/auth-config")).body.setupTokenRequired).toBe(true);
    const input = {
      organizationName: "Example",
      name: "Ada",
      email: "ada@example.org",
      password: "long-enough-password",
    };
    const wrong = await request("POST", "/api/v1/setup", { body: { ...input, setupToken: "nope" } });
    expect(wrong.status).toBe(422);
    expect(wrong.body.error.fields.setupToken).toBeDefined();
    const right = await request("POST", "/api/v1/setup", {
      body: { ...input, setupToken: "a-long-setup-token-1234" },
    });
    expect(right.status).toBe(200);
  });
});
