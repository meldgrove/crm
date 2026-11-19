import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { auth } from "../../auth/auth";
import { resetConfigForTests } from "../../config";
import { logger } from "../../logger";
import { createUser, request, resetDatabase } from "../../test/helpers";

describe("first-run setup", () => {
  beforeEach(resetDatabase);

  it("rejects authentication bodies above 1 MiB", async () => {
    const response = await request("POST", "/api/auth/sign-in/email", {
      body: { email: "diagnostics@example.org", password: "x".repeat(1024 * 1024) },
      headers: { origin: "http://localhost:3000" },
    });
    expect(response.status).toBe(413);
    expect(response.body.error.code).toBe("payload_too_large");
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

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

    const session = await request("GET", "/api/auth/get-session", { cookie });
    expect(session.status).toBe(200);
    expect(session.body.user.email).toBe("ada@example.org");
    expect(session.headers.get("cache-control")).toBe("no-store");
    const unknownAuthRoute = await request("GET", "/api/auth/unknown");
    expect(unknownAuthRoute.status).toBe(404);
    expect(unknownAuthRoute.headers.get("cache-control")).toBe("no-store");

    const again = await request("POST", "/api/v1/setup", { body: input });
    expect(again.status).toBe(409);
  });

  it("refuses setup when users exist and rejects cross-site cookie requests", async () => {
    await createUser({ role: "admin" });
    const response = await request("POST", "/api/v1/setup", {
      body: { organizationName: "X", name: "Y", email: "y@example.org", password: "long-enough-password" },
    });
    expect(response.status).toBe(409);
    for (const authorization of [undefined, "Basic dGVzdDp0ZXN0"]) {
      const crossSite = await request("PATCH", "/api/v1/me", {
        cookie: "crm.session_token=x",
        headers: {
          origin: "https://other.example.org",
          ...(authorization ? { authorization } : {}),
        },
        body: { name: "Z" },
      });
      expect(crossSite.status).toBe(403);
      expect(crossSite.headers.get("cache-control")).toBe("no-store");
    }
  });

  it("handles unexpected auth route errors through the application logger", async () => {
    const email = "diagnostics@example.org";
    const body = { email, password: "long-enough-password" };
    const headers = { origin: "http://localhost:3000" };
    const context = await auth().$context;
    using lookup = vi
      .spyOn(context.internalAdapter, "findUserByEmail")
      .mockRejectedValueOnce(new Error(`Query failed\nparams: ${email}`));
    using log = vi.spyOn(logger, "error");
    using stderr = vi.spyOn(console, "error").mockImplementation(() => {});

    const failed = await request("POST", "/api/auth/sign-in/email", { body, headers });
    expect(lookup).toHaveBeenCalledOnce();
    expect(failed.status).toBe(500);
    expect(failed.body.error.code).toBe("internal_error");
    expect(failed.headers.get("cache-control")).toBe("no-store");
    expect(stderr).not.toHaveBeenCalled();
    expect(log.mock.lastCall?.[0]).toMatchObject({
      err: { message: "Error details omitted", stack: expect.not.stringContaining(email) },
      route: "POST /api/auth/*",
    });

    const denied = await request("POST", "/api/auth/sign-in/email", { body, headers });
    expect(denied.status).toBe(401);
    expect(denied.body.code).toBe("INVALID_EMAIL_OR_PASSWORD");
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
